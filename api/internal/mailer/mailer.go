// Package mailer delivers transactional email for Skeler Labs.
//
// Two transports exist because the API is hosted on Render's free plan, which
// blocks outbound SMTP ports 25/465/587. In production the API posts a template
// name and its parameters to a small Vercel function over HTTPS; that function
// owns the mailbox credentials, renders the message and talks SMTP to
// Hostinger. Local development and any host that allows submission can use the
// direct SMTP path instead.
//
// The relay never accepts rendered HTML or a subject. Every request carries an
// HMAC-SHA256 signature over the timestamp, template, recipient and canonical
// parameters, so a leaked secret alone cannot be replayed indefinitely or used
// to send arbitrary bodies from skelersecurity.com.
package mailer

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"mime"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ErrDisabled means no transport is configured. Callers treat it as a no-op so
// a missing mailbox never breaks sign-up or payment review.
var ErrDisabled = errors.New("email delivery is not configured")

const (
	timestampHeader = "X-Skeler-Timestamp"
	signatureHeader = "X-Skeler-Signature"
)

// Outbound is one transactional message. Template names are fixed; Data only
// carries display parameters, never markup.
type Outbound struct {
	Template string
	To       string
	Data     map[string]string
}

// Options configures the sender. RelayURL and RelaySecret must be set together;
// otherwise SMTPHost/SMTPUser/SMTPPass are used.
type Options struct {
	From        string
	RelayURL    string
	RelaySecret string
	SMTPHost    string
	SMTPPort    string
	SMTPUser    string
	SMTPPass    string
}

// Sender is safe for concurrent use.
type Sender struct {
	opts   Options
	client *http.Client
}

func New(opts Options) *Sender {
	return &Sender{
		opts:   opts,
		client: &http.Client{Timeout: 20 * time.Second},
	}
}

// Enabled reports whether a complete transport is configured.
func (s *Sender) Enabled() bool {
	if s == nil {
		return false
	}
	if s.opts.RelayURL != "" && s.opts.RelaySecret != "" {
		return true
	}
	return s.opts.SMTPHost != "" && s.opts.SMTPUser != "" && s.opts.SMTPPass != ""
}

// Send delivers one message through the relay when configured, else SMTP.
func (s *Sender) Send(ctx context.Context, out Outbound) error {
	if s == nil || !s.Enabled() {
		return ErrDisabled
	}
	out.Template = strings.TrimSpace(out.Template)
	if !validTemplate(out.Template) {
		return fmt.Errorf("mailer: invalid template %q", out.Template)
	}
	if out.Data == nil {
		out.Data = map[string]string{}
	}
	if s.opts.RelayURL != "" && s.opts.RelaySecret != "" {
		return s.sendRelay(ctx, out)
	}
	return s.sendSMTP(ctx, out)
}

func validTemplate(name string) bool {
	if len(name) < 3 || len(name) > 40 {
		return false
	}
	for i, c := range name {
		switch {
		case c >= 'a' && c <= 'z':
		case c == '_' && i > 0:
		default:
			return false
		}
	}
	return true
}

func (s *Sender) sendRelay(ctx context.Context, out Outbound) error {
	if _, err := mail.ParseAddress(out.To); err != nil {
		return fmt.Errorf("mailer: invalid recipient: %w", err)
	}
	payload, err := json.Marshal(map[string]any{
		"template": out.Template,
		"to":       out.To,
		"data":     out.Data,
	})
	if err != nil {
		return fmt.Errorf("mailer: encode relay payload: %w", err)
	}

	ts := strconv.FormatInt(time.Now().Unix(), 10)
	signature := signRequest(s.opts.RelaySecret, ts, out.Template, out.To, out.Data)

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.opts.RelayURL, bytes.NewReader(payload))
	if err != nil {
		return fmt.Errorf("mailer: build relay request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set(timestampHeader, ts)
	req.Header.Set(signatureHeader, signature)

	res, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("mailer: relay request: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode >= 200 && res.StatusCode < 300 {
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 4<<10))
		return nil
	}
	body, _ := io.ReadAll(io.LimitReader(res.Body, 2<<10))
	return fmt.Errorf("mailer: relay returned %d: %s", res.StatusCode, strings.TrimSpace(string(body)))
}

// signRequest is the canonical form both sides hash: the timestamp, template
// and recipient, then each parameter as key:length:value in sorted key order.
// Length prefixes keep a value containing newlines from shifting the boundary.
func signRequest(secret, ts, template, to string, data map[string]string) string {
	var b strings.Builder
	b.WriteString(ts)
	b.WriteByte('\n')
	b.WriteString(template)
	b.WriteByte('\n')
	b.WriteString(to)
	b.WriteByte('\n')

	keys := make([]string, 0, len(data))
	for key := range data {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		value := data[key]
		b.WriteString(key)
		b.WriteByte(':')
		b.WriteString(strconv.Itoa(len(value)))
		b.WriteByte(':')
		b.WriteString(value)
		b.WriteByte('\n')
	}

	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(b.String()))
	return hex.EncodeToString(mac.Sum(nil))
}

func (s *Sender) sendSMTP(ctx context.Context, out Outbound) error {
	doc := renderFallback(out)

	host := s.opts.SMTPHost
	port := s.opts.SMTPPort
	if port == "" {
		port = "465"
	}
	addr := net.JoinHostPort(host, port)

	dialer := &net.Dialer{Timeout: 15 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err != nil {
		return fmt.Errorf("mailer: smtp dial: %w", err)
	}
	deadline := time.Now().Add(30 * time.Second)
	_ = conn.SetDeadline(deadline)
	defer conn.Close()

	tlsConfig := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	if port == "465" {
		tlsConn := tls.Client(conn, tlsConfig)
		if err := tlsConn.HandshakeContext(ctx); err != nil {
			return fmt.Errorf("mailer: smtp tls handshake: %w", err)
		}
		conn = tlsConn
	}

	client, err := smtp.NewClient(conn, host)
	if err != nil {
		return fmt.Errorf("mailer: smtp handshake: %w", err)
	}
	defer client.Close()

	if port != "465" {
		if ok, _ := client.Extension("STARTTLS"); !ok {
			return errors.New("mailer: smtp server does not offer STARTTLS")
		}
		if err := client.StartTLS(tlsConfig); err != nil {
			return fmt.Errorf("mailer: smtp starttls: %w", err)
		}
	}

	if ok, _ := client.Extension("AUTH"); !ok {
		return errors.New("mailer: smtp server does not offer AUTH")
	}
	if err := client.Auth(smtp.PlainAuth("", s.opts.SMTPUser, s.opts.SMTPPass, host)); err != nil {
		return fmt.Errorf("mailer: smtp auth: %w", err)
	}

	from, err := mail.ParseAddress(s.opts.From)
	if err != nil {
		return fmt.Errorf("mailer: invalid sender: %w", err)
	}
	if err := client.Mail(from.Address); err != nil {
		return fmt.Errorf("mailer: smtp mail from: %w", err)
	}
	if err := client.Rcpt(out.To); err != nil {
		return fmt.Errorf("mailer: smtp rcpt to: %w", err)
	}
	writer, err := client.Data()
	if err != nil {
		return fmt.Errorf("mailer: smtp data: %w", err)
	}
	if _, err := writer.Write(buildMIME(s.opts.From, out.To, doc.subject, doc.text, doc.html)); err != nil {
		return fmt.Errorf("mailer: smtp write: %w", err)
	}
	if err := writer.Close(); err != nil {
		return fmt.Errorf("mailer: smtp close data: %w", err)
	}
	if err := client.Quit(); err != nil {
		return fmt.Errorf("mailer: smtp quit: %w", err)
	}
	return nil
}

// buildMIME renders an RFC 5322 message with a multipart/alternative body.
// Header values are stripped of line breaks so a subject cannot inject headers.
func buildMIME(from, to, subject, text, htmlBody string) []byte {
	boundary := randomToken(12)
	subject = mime.QEncoding.Encode("utf-8", sanitizeHeader(subject))

	var b bytes.Buffer
	fmt.Fprintf(&b, "Date: %s\r\n", time.Now().UTC().Format(time.RFC1123Z))
	fmt.Fprintf(&b, "From: %s\r\n", sanitizeHeader(from))
	fmt.Fprintf(&b, "To: %s\r\n", sanitizeHeader(to))
	fmt.Fprintf(&b, "Subject: %s\r\n", subject)
	fmt.Fprintf(&b, "Message-ID: <%s@skelerlabs.vercel.app>\r\n", randomToken(16))
	b.WriteString("MIME-Version: 1.0\r\n")
	fmt.Fprintf(&b, "Content-Type: multipart/alternative; boundary=\"%s\"\r\n", boundary)
	b.WriteString("Auto-Submitted: auto-generated\r\n")
	b.WriteString("X-Mailer: Skeler Labs\r\n")
	b.WriteString("\r\n")

	b.WriteString("--" + boundary + "\r\n")
	b.WriteString("Content-Type: text/plain; charset=\"utf-8\"\r\n")
	b.WriteString("Content-Transfer-Encoding: base64\r\n\r\n")
	writeBase64(&b, text)
	b.WriteString("\r\n")

	if strings.TrimSpace(htmlBody) != "" {
		b.WriteString("--" + boundary + "\r\n")
		b.WriteString("Content-Type: text/html; charset=\"utf-8\"\r\n")
		b.WriteString("Content-Transfer-Encoding: base64\r\n\r\n")
		writeBase64(&b, htmlBody)
		b.WriteString("\r\n")
	}

	b.WriteString("--" + boundary + "--\r\n")
	return b.Bytes()
}

func writeBase64(b *bytes.Buffer, value string) {
	encoded := base64.StdEncoding.EncodeToString([]byte(value))
	for len(encoded) > 76 {
		b.WriteString(encoded[:76])
		b.WriteString("\r\n")
		encoded = encoded[76:]
	}
	b.WriteString(encoded)
}

func sanitizeHeader(value string) string {
	return strings.NewReplacer("\r", " ", "\n", " ").Replace(strings.TrimSpace(value))
}

func randomToken(bytesLen int) string {
	buf := make([]byte, bytesLen)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}

// fallbackDoc renders the SMTP-only local path. Production rendering lives in
// the relay so there is a single customer-facing template set.
type fallbackDoc struct {
	subject string
	title   string
	intro   string
	facts   [][2]string
	outro   string
	link    string
	linkCap string
	text    string
	html    string
}

func renderFallback(out Outbound) fallbackDoc {
	data := out.Data
	get := func(key string) string { return strings.TrimSpace(data[key]) }
	facts := func(labels ...[2]string) [][2]string {
		items := make([][2]string, 0, len(labels))
		for _, f := range labels {
			if v := get(f[1]); v != "" {
				items = append(items, [2]string{f[0], v})
			}
		}
		return items
	}

	var doc fallbackDoc
	switch out.Template {
	case "verification":
		doc = fallbackDoc{
			subject: "Verify your Skeler Labs email",
			title:   "Confirm your email",
			intro:   "Welcome to the range, " + get("handle") + ". Confirm " + get("email") + " to finish setting up your operator account.",
			outro:   "The link expires in 24 hours and works once. If you did not create this account, ignore this email.",
			link:    get("link"),
			linkCap: "Verify email",
		}
	case "password_reset":
		doc = fallbackDoc{
			subject: "Reset your Skeler Labs password",
			title:   "Choose a new password",
			intro:   "A reset was requested for " + get("email") + ". Use the link below to set a new password.",
			outro:   "The link expires in 60 minutes and works once. If you did not request this, ignore this email — the password is unchanged.",
			link:    get("link"),
			linkCap: "Choose a new password",
		}
	case "payment_received":
		doc = fallbackDoc{
			subject: "Receipt received — " + get("plan") + " · " + get("months"),
			title:   "Receipt received",
			intro:   "Your payment is queued for manual verification.",
			facts: facts(
				[2]string{"Plan", "plan"},
				[2]string{"Term", "months"},
				[2]string{"Amount", "amount"},
				[2]string{"Method", "method"},
				[2]string{"Reference", "reference"},
				[2]string{"Submitted", "submitted"},
				[2]string{"Refund window", "refundUntil"},
				[2]string{"Screenshot deleted", "purgeOn"},
			),
			outro: "An administrator checks the screenshot and amount before access is granted.",
		}
	case "payment_alert":
		doc = fallbackDoc{
			subject: "New receipt — " + get("handle") + " · " + get("amount"),
			title:   "New receipt submitted",
			intro:   get("handle") + " paid " + get("amount") + " by " + get("method") + ".",
			facts: facts(
				[2]string{"Operator", "operator"},
				[2]string{"Plan", "plan"},
				[2]string{"Term", "months"},
				[2]string{"Amount", "amount"},
				[2]string{"Method", "method"},
				[2]string{"Reference", "reference"},
				[2]string{"Submitted", "submitted"},
				[2]string{"Refund until", "refundUntil"},
			),
			outro:   "Review it in the billing queue.",
			link:    get("queueUrl"),
			linkCap: "Open billing queue",
		}
	case "payment_approved":
		doc = fallbackDoc{
			subject: "Pro access activated — Skeler Labs",
			title:   "Pro access is active",
			intro:   "Your payment was verified. Pro access is active.",
			facts: facts(
				[2]string{"Plan", "plan"},
				[2]string{"Term", "months"},
				[2]string{"Amount", "amount"},
				[2]string{"Active until", "expiry"},
			),
			outro:   "Every lab, monthly drop and the retired premium archive are open on your account.",
			link:    get("accountUrl"),
			linkCap: "View membership",
		}
	case "payment_rejected":
		doc = fallbackDoc{
			subject: "Receipt could not be verified — Skeler Labs",
			title:   "Receipt could not be verified",
			intro:   "The receipt could not be verified, so no access was granted.",
			facts: facts(
				[2]string{"Plan", "plan"},
				[2]string{"Term", "months"},
				[2]string{"Amount", "amount"},
				[2]string{"Reference", "reference"},
				[2]string{"Reason", "reason"},
			),
			outro: "Send a clearer screenshot showing the amount, date and transaction reference, or submit a new receipt.",
		}
	case "delivery_failure":
		doc = fallbackDoc{
			subject: "Mail delivery failed — " + get("template"),
			title:   "Transactional mail did not go out",
			intro:   "A queued message exhausted its retries.",
			facts: facts(
				[2]string{"Template", "template"},
				[2]string{"Recipient", "recipient"},
				[2]string{"Attempts", "attempts"},
				[2]string{"Last error", "lastError"},
			),
			outro: "The account state is unaffected; only the notification is missing.",
		}
	default:
		doc = fallbackDoc{
			subject: "Skeler Labs notice",
			title:   "Skeler Labs notice",
			intro:   "A transactional message was generated for your account.",
		}
	}

	var text, body strings.Builder
	text.WriteString(doc.intro + "\n\n")
	for _, f := range doc.facts {
		text.WriteString(f[0] + ": " + f[1] + "\n")
	}
	if len(doc.facts) > 0 {
		text.WriteString("\n")
	}
	if doc.link != "" {
		text.WriteString(doc.link + "\n\n")
	}
	text.WriteString(doc.outro + "\n\n— Skeler Labs\nhttps://skelerlabs.vercel.app\n")

	body.WriteString(`<p style="margin:0 0 16px;">` + html.EscapeString(doc.intro) + `</p>`)
	if len(doc.facts) > 0 {
		body.WriteString(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ` +
			`style="border:1px solid #262626;border-radius:6px;background:#0b0b0b;">`)
		for i, f := range doc.facts {
			top := ""
			if i > 0 {
				top = "border-top:1px solid #1f1f1f;"
			}
			body.WriteString(`<tr><td style="padding:10px 14px;` + top + `font-size:12px;color:#7f7f7f;width:42%;">` +
				html.EscapeString(f[0]) + `</td><td style="padding:10px 14px;` + top +
				`font-size:13px;color:#ededed;">` + html.EscapeString(f[1]) + `</td></tr>`)
		}
		body.WriteString(`</table>`)
	}
	if doc.link != "" {
		body.WriteString(`<p style="margin:20px 0 0;"><a href="` + html.EscapeString(doc.link) +
			`" style="display:inline-block;background:#e11d2e;color:#ffffff;text-decoration:none;font-weight:700;` +
			`font-size:14px;padding:12px 22px;border-radius:6px;">` + html.EscapeString(doc.linkCap) + `</a></p>`)
	}
	body.WriteString(`<p style="margin:18px 0 0;font-size:13px;color:#8a8a8a;">` + html.EscapeString(doc.outro) + `</p>`)

	doc.text = text.String()
	doc.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head>` +
		`<body style="margin:0;padding:0;background:#080808;">` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#080808;padding:32px 12px;">` +
		`<tr><td align="center"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" ` +
		`style="max-width:560px;background:#101010;border:1px solid #262626;border-radius:8px;overflow:hidden;` +
		`font-family:Arial,Helvetica,sans-serif;">` +
		`<tr><td style="height:4px;background:#e11d2e;font-size:0;line-height:0;">&nbsp;</td></tr>` +
		`<tr><td style="padding:26px 32px 0;font-family:'Courier New',monospace;font-size:12px;letter-spacing:0.28em;">` +
		`<span style="color:#8a8a8a;">SKELER</span><span style="color:#e11d2e;">LABS</span></td></tr>` +
		`<tr><td style="padding:18px 32px 0;"><h1 style="margin:0;font-size:23px;line-height:1.3;color:#ffffff;font-weight:700;">` +
		html.EscapeString(doc.title) + `</h1></td></tr>` +
		`<tr><td style="padding:14px 32px 26px;font-size:15px;line-height:1.65;color:#c9c9c9;">` + body.String() + `</td></tr>` +
		`<tr><td style="padding:18px 32px 26px;border-top:1px solid #222;font-size:11px;line-height:1.7;color:#7a7a7a;">` +
		`Skeler Security · skelerlabs.vercel.app<br>This is a transactional message about your Skeler Labs account.</td></tr>` +
		`</table></td></tr></table></body></html>`
	doc.subject = sanitizeHeader(doc.subject)
	return doc
}
