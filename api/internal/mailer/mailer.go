// Package mailer delivers transactional email for Skeler Labs.
//
// Two transports exist because the API is hosted on Render's free plan, which
// blocks outbound SMTP ports 25/465/587. In production the API posts the
// rendered message to a small Vercel function over HTTPS; that function owns the
// mailbox credentials and talks SMTP to Hostinger. Local development and any
// host that allows submission can use the direct SMTP path instead.
package mailer

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"strings"
	"time"
)

// ErrDisabled means no transport is configured. Callers treat it as a no-op so
// a missing mailbox never breaks sign-up or payment review.
var ErrDisabled = errors.New("email delivery is not configured")

// Message is a single transactional email.
type Message struct {
	To      string
	Subject string
	Text    string
	HTML    string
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
func (s *Sender) Send(ctx context.Context, msg Message) error {
	if s == nil || !s.Enabled() {
		return ErrDisabled
	}
	if strings.TrimSpace(msg.Subject) == "" {
		return errors.New("mailer: subject is required")
	}
	if _, err := mail.ParseAddress(msg.To); err != nil {
		return fmt.Errorf("mailer: invalid recipient: %w", err)
	}
	if s.opts.RelayURL != "" && s.opts.RelaySecret != "" {
		return s.sendRelay(ctx, msg)
	}
	return s.sendSMTP(ctx, msg)
}

func (s *Sender) sendRelay(ctx context.Context, msg Message) error {
	payload, err := json.Marshal(map[string]string{
		"to":      msg.To,
		"subject": msg.Subject,
		"text":    msg.Text,
		"html":    msg.HTML,
	})
	if err != nil {
		return fmt.Errorf("mailer: encode relay payload: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.opts.RelayURL, bytes.NewReader(payload))
	if err != nil {
		return fmt.Errorf("mailer: build relay request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+s.opts.RelaySecret)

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

func (s *Sender) sendSMTP(ctx context.Context, msg Message) error {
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
	} else {
		// The plain connection is upgraded below with STARTTLS.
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
	if err := client.Rcpt(msg.To); err != nil {
		return fmt.Errorf("mailer: smtp rcpt to: %w", err)
	}
	writer, err := client.Data()
	if err != nil {
		return fmt.Errorf("mailer: smtp data: %w", err)
	}
	if _, err := writer.Write(buildMIME(s.opts.From, msg)); err != nil {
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
func buildMIME(from string, msg Message) []byte {
	boundary := randomToken(12)
	to := sanitizeHeader(msg.To)
	subject := mime.QEncoding.Encode("utf-8", sanitizeHeader(msg.Subject))

	var b bytes.Buffer
	fmt.Fprintf(&b, "Date: %s\r\n", time.Now().UTC().Format(time.RFC1123Z))
	fmt.Fprintf(&b, "From: %s\r\n", sanitizeHeader(from))
	fmt.Fprintf(&b, "To: %s\r\n", to)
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
	writeBase64(&b, msg.Text)
	b.WriteString("\r\n")

	if strings.TrimSpace(msg.HTML) != "" {
		b.WriteString("--" + boundary + "\r\n")
		b.WriteString("Content-Type: text/html; charset=\"utf-8\"\r\n")
		b.WriteString("Content-Transfer-Encoding: base64\r\n\r\n")
		writeBase64(&b, msg.HTML)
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
