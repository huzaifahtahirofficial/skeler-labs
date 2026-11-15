package httpapi

import (
	"context"
	"fmt"
	"html"
	"log/slog"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/mailer"
	"github.com/skelersecurity/skeler-labs/internal/store"
)

const (
	supportWhatsApp = "+92 329 2244004"
	supportWaURL    = "https://wa.me/923292244004"
)

var pkt = time.FixedZone("PKT", 5*60*60)

func formatPKT(t time.Time) string {
	return t.In(pkt).Format("02 Jan 2006, 15:04 PKT")
}

func formatDatePKT(t time.Time) string {
	return t.In(pkt).Format("02 Jan 2006")
}

func formatPKR(amount int) string {
	digits := strconv.Itoa(amount)
	var out []byte
	for i, c := range []byte(digits) {
		if i > 0 && (len(digits)-i)%3 == 0 {
			out = append(out, ',')
		}
		out = append(out, c)
	}
	return "Rs " + string(out)
}

func planLabel(slug string) string {
	if slug == "pro" {
		return "Skeler Pro"
	}
	if slug == "" {
		return "Membership"
	}
	return strings.ToUpper(slug[:1]) + slug[1:]
}

func methodLabel(method string) string {
	switch method {
	case "qr":
		return "QR transfer"
	case "till":
		return "Till / POS"
	case "transfer":
		return "Bank transfer"
	default:
		return "Other"
	}
}

func monthsLabel(months int) string {
	if months == 1 {
		return "1 month"
	}
	return strconv.Itoa(months) + " months"
}

// sendMail delivers synchronously but never fails the request: a mailbox
// outage must not block sign-up or payment review.
func (a *API) sendMail(msg mailer.Message) {
	if a.mailer == nil || !a.mailer.Enabled() {
		slog.Warn("email skipped: delivery is not configured", "to", msg.To, "subject", msg.Subject)
		return
	}
	// Delivery is fire-and-forget: a slow relay must not stall registration or
	// a payment upload, and a failed send must never fail the request.
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		if err := a.mailer.Send(ctx, msg); err != nil {
			slog.Error("email delivery failed", "to", msg.To, "subject", msg.Subject, "err", err)
		}
	}()
}

/* ------------------------------------------------------------ verification */

func (a *API) sendVerificationEmail(user store.User, token string) {
	link := a.cfg.PublicWebURL + "/verify-email?token=" + url.QueryEscape(token)
	handle := user.Handle
	text := fmt.Sprintf(`Welcome to Skeler Labs, %s.

Confirm %s to finish setting up your operator account:

%s

The link expires in 24 hours and can only be used once.
If you did not create this account, ignore this email — no access is granted until the address is confirmed.

— Skeler Labs
%s
Support: %s`, handle, user.Email, link, a.cfg.PublicWebURL, supportWhatsApp)

	body := `<p style="margin:0 0 16px;">Welcome to the range, <strong>` + html.EscapeString(handle) + `</strong>.</p>` +
		`<p style="margin:0 0 18px;">Confirm <strong>` + html.EscapeString(user.Email) +
		`</strong> to finish setting up your operator account.</p>` +
		`<p style="margin:0 0 20px;"><a href="` + html.EscapeString(link) +
		`" style="display:inline-block;background:#e11d2e;color:#ffffff;text-decoration:none;font-weight:700;` +
		`font-size:14px;padding:12px 22px;border-radius:6px;">Verify email</a></p>` +
		`<p style="margin:0 0 6px;font-size:12px;color:#8a8a8a;">Button not working? Paste this link into your browser:</p>` +
		`<p style="margin:0 0 18px;font-size:12px;color:#8a8a8a;word-break:break-all;">` +
		`<a href="` + html.EscapeString(link) + `" style="color:#e11d2e;">` + html.EscapeString(link) + `</a></p>` +
		`<p style="margin:0;font-size:13px;color:#8a8a8a;">This link expires in 24 hours and works once. ` +
		`If you did not create this account, ignore this email — no access is granted until the address is confirmed.</p>`

	a.sendMail(mailer.Message{
		To:      user.Email,
		Subject: "Verify your Skeler Labs email",
		Text:    text,
		HTML:    mailFrame("Confirm your email", "One click confirms "+user.Email+" for Skeler Labs.", body, ""),
	})
}

/* ----------------------------------------------------------------- payments */

func (a *API) sendPaymentReceived(user store.User, plan store.Plan, proof store.PaymentProof) {
	facts := []mailFact{
		{"Plan", plan.Name},
		{"Term", monthsLabel(proof.Months)},
		{"Amount", formatPKR(proof.AmountPKR)},
		{"Method", methodLabel(proof.Method)},
	}
	if proof.Reference != "" {
		facts = append(facts, mailFact{"Reference", proof.Reference})
	}
	facts = append(facts,
		mailFact{"Submitted", formatPKT(proof.CreatedAt)},
		mailFact{"Refund window", "Until " + formatPKT(proof.RefundDeadline)},
	)

	text := fmt.Sprintf(`Receipt received.

We have your %s receipt for %s (%s). An administrator reviews the screenshot and amount before access is granted. You will get another email as soon as it is approved.

Reference: %s
Refund window: 48 hours from payment — until %s.
Screenshot retention: deleted after 3 business days, on %s. Keep your own copy.

If the payment was rejected or you need help, contact %s.

— Skeler Labs
%s`, formatPKR(proof.AmountPKR), plan.Name, monthsLabel(proof.Months),
		shortRef(proof.ID), formatPKT(proof.RefundDeadline), formatDatePKT(proof.PurgeAfter),
		supportWhatsApp, a.cfg.PublicWebURL)

	body := `<p style="margin:0 0 16px;">We have your receipt and it is queued for review.</p>` +
		factsTable(facts) +
		`<p style="margin:18px 0 0;font-size:13px;color:#b5b5b5;">An administrator checks the screenshot and amount before access is granted. ` +
		`You will get another email when the payment is approved.</p>` +
		`<p style="margin:12px 0 0;font-size:13px;color:#8a8a8a;">Refunds can only be requested within 48 hours of payment ` +
		`(until <strong style="color:#d0d0d0;">` + html.EscapeString(formatPKT(proof.RefundDeadline)) + `</strong>). ` +
		`The screenshot is deleted after 3 business days, on ` + html.EscapeString(formatDatePKT(proof.PurgeAfter)) +
		`. Keep your own copy for your records.</p>` +
		`<p style="margin:12px 0 0;font-size:13px;color:#8a8a8a;">Need help? Message <a href="` + supportWaURL +
		`" style="color:#e11d2e;">` + supportWhatsApp + `</a> and quote reference ` +
		`<span style="font-family:'Courier New',monospace;color:#d0d0d0;">` + html.EscapeString(shortRef(proof.ID)) + `</span>.</p>`

	a.sendMail(mailer.Message{
		To:      user.Email,
		Subject: "Receipt received — " + plan.Name + " · " + monthsLabel(proof.Months),
		Text:    text,
		HTML: mailFrame("Receipt received",
			"Your payment is queued for manual verification.", body, ""),
	})
}

// sendPaymentAlert tells the operator that a new receipt is waiting, so the
// admin queue does not depend on someone refreshing the portal.
func (a *API) sendPaymentAlert(plan store.Plan, proof store.PaymentProof) {
	if a.cfg.MailAdmin == "" {
		return
	}
	facts := []mailFact{
		{"Operator", proof.Handle + " · " + proof.Email},
		{"Plan", plan.Name + " · " + monthsLabel(proof.Months)},
		{"Amount", formatPKR(proof.AmountPKR)},
		{"Method", methodLabel(proof.Method)},
		{"Submitted", formatPKT(proof.CreatedAt)},
		{"Refund until", formatPKT(proof.RefundDeadline)},
	}
	if proof.Reference != "" {
		facts = append(facts, mailFact{"Reference", proof.Reference})
	}
	if proof.Note != "" {
		facts = append(facts, mailFact{"Note", proof.Note})
	}
	link := a.cfg.PublicWebURL + "/admin#billing"

	text := fmt.Sprintf(`New payment receipt.

Operator: %s (%s)
Plan: %s, %s
Amount: %s
Method: %s
Reference: %s
Submitted: %s
Refund window ends: %s

Review it: %s`, proof.Handle, proof.Email, plan.Name, monthsLabel(proof.Months),
		formatPKR(proof.AmountPKR), methodLabel(proof.Method), shortRef(proof.ID),
		formatPKT(proof.CreatedAt), formatPKT(proof.RefundDeadline), link)

	body := `<p style="margin:0 0 16px;">A receipt is waiting in the billing queue.</p>` +
		factsTable(facts) +
		`<p style="margin:20px 0 0;"><a href="` + html.EscapeString(link) +
		`" style="display:inline-block;background:#e11d2e;color:#ffffff;text-decoration:none;font-weight:700;` +
		`font-size:14px;padding:12px 22px;border-radius:6px;">Open billing queue</a></p>`

	a.sendMail(mailer.Message{
		To:      a.cfg.MailAdmin,
		Subject: "New receipt — " + proof.Handle + " · " + formatPKR(proof.AmountPKR),
		Text:    text,
		HTML: mailFrame("New receipt submitted",
			proof.Handle+" paid "+formatPKR(proof.AmountPKR)+" by "+methodLabel(proof.Method)+".", body, ""),
	})
}

func (a *API) sendPaymentApproved(user store.User, planSlug string, proof store.PaymentProof) {
	expiry := "your plan expiry"
	if user.PlanExpiresAt != nil {
		expiry = formatDatePKT(*user.PlanExpiresAt)
	}
	plan := planLabel(planSlug)
	accountURL := a.cfg.PublicWebURL + "/account"

	text := fmt.Sprintf(`Payment approved. Pro access is active.

Plan: %s
Term: %s
Amount: %s
Reference: %s
Active until: %s

Every lab, season drop and the retired premium archive are open on your account. Manage it here: %s

— Skeler Labs
%s`, plan, monthsLabel(proof.Months), formatPKR(proof.AmountPKR),
		shortRef(proof.ID), expiry, accountURL, a.cfg.PublicWebURL)

	facts := []mailFact{
		{"Plan", plan},
		{"Term", monthsLabel(proof.Months)},
		{"Amount", formatPKR(proof.AmountPKR)},
		{"Active until", expiry},
	}
	body := `<p style="margin:0 0 16px;">Your payment was verified. <strong>Pro access is active.</strong></p>` +
		factsTable(facts) +
		`<p style="margin:18px 0 0;font-size:13px;color:#b5b5b5;">Every lab, season drop and the retired premium archive ` +
		`are open on your account.</p>` +
		`<p style="margin:20px 0 0;"><a href="` + html.EscapeString(accountURL) +
		`" style="display:inline-block;background:#e11d2e;color:#ffffff;text-decoration:none;font-weight:700;` +
		`font-size:14px;padding:12px 22px;border-radius:6px;">View membership</a></p>`

	a.sendMail(mailer.Message{
		To:      user.Email,
		Subject: "Pro access activated — Skeler Labs",
		Text:    text,
		HTML:    mailFrame("Pro access is active", "Your payment was verified.", body, ""),
	})
}

func (a *API) sendPaymentRejected(proof store.PaymentProof, note string) {
	plan := planLabel(proof.PlanSlug)
	text := fmt.Sprintf(`We could not verify your payment receipt.

Plan: %s
Term: %s
Amount: %s
Reference: %s
Reason: %s

Send a clearer screenshot — showing the amount, date and transaction reference — on WhatsApp %s, or submit a new receipt from the upgrade page. Quote reference %s.

— Skeler Labs
%s`, plan, monthsLabel(proof.Months), formatPKR(proof.AmountPKR), shortRef(proof.ID),
		note, supportWhatsApp, shortRef(proof.ID), a.cfg.PublicWebURL)

	facts := []mailFact{
		{"Plan", plan},
		{"Term", monthsLabel(proof.Months)},
		{"Amount", formatPKR(proof.AmountPKR)},
		{"Reference", shortRef(proof.ID)},
		{"Reason", note},
	}
	body := `<p style="margin:0 0 16px;">The receipt could not be verified, so no access was granted.</p>` +
		factsTable(facts) +
		`<p style="margin:18px 0 0;font-size:13px;color:#b5b5b5;">Send a clearer screenshot — showing the amount, date ` +
		`and transaction reference — on WhatsApp, or submit a new receipt from the upgrade page.</p>` +
		`<p style="margin:20px 0 0;"><a href="` + supportWaURL +
		`" style="display:inline-block;background:#e11d2e;color:#ffffff;text-decoration:none;font-weight:700;` +
		`font-size:14px;padding:12px 22px;border-radius:6px;">Message support</a></p>`

	a.sendMail(mailer.Message{
		To:      proof.Email,
		Subject: "Receipt could not be verified — Skeler Labs",
		Text:    text,
		HTML:    mailFrame("Receipt could not be verified", "No access was granted.", body, ""),
	})
}

func shortRef(id string) string {
	if len(id) > 8 {
		return strings.ToUpper(id[:8])
	}
	return strings.ToUpper(id)
}

/* ------------------------------------------------------------------ layout */

type mailFact struct {
	label string
	value string
}

func factsTable(facts []mailFact) string {
	var b strings.Builder
	b.WriteString(`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ` +
		`style="border:1px solid #262626;border-radius:6px;background:#0b0b0b;">`)
	for i, fact := range facts {
		top := ""
		if i > 0 {
			top = "border-top:1px solid #1f1f1f;"
		}
		b.WriteString(`<tr><td style="padding:10px 14px;` + top + `font-size:12px;color:#7f7f7f;width:42%;">` +
			html.EscapeString(fact.label) + `</td><td style="padding:10px 14px;` + top +
			`font-size:13px;color:#ededed;">` + html.EscapeString(fact.value) + `</td></tr>`)
	}
	b.WriteString(`</table>`)
	return b.String()
}

// mailFrame wraps content in the red/black/white mail shell shared by every
// transactional message. Styles are inline because email clients ignore most
// stylesheets.
func mailFrame(title, preheader, body, note string) string {
	footerNote := ""
	if strings.TrimSpace(note) != "" {
		footerNote = `<tr><td style="padding:0 32px 22px;font-size:12px;line-height:1.6;color:#7f7f7f;">` +
			html.EscapeString(note) + `</td></tr>`
	}
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
		`<meta name="viewport" content="width=device-width,initial-scale=1">` +
		`<title>` + html.EscapeString(title) + `</title></head>` +
		`<body style="margin:0;padding:0;background:#080808;">` +
		`<div style="display:none;max-height:0;overflow:hidden;opacity:0;">` + html.EscapeString(preheader) + `</div>` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#080808;padding:32px 12px;">` +
		`<tr><td align="center">` +
		`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" ` +
		`style="max-width:560px;background:#101010;border:1px solid #262626;border-radius:8px;overflow:hidden;` +
		`font-family:Arial,Helvetica,sans-serif;">` +
		`<tr><td style="height:4px;background:#e11d2e;font-size:0;line-height:0;">&nbsp;</td></tr>` +
		`<tr><td style="padding:26px 32px 0;font-family:'Courier New',monospace;font-size:12px;letter-spacing:0.28em;">` +
		`<span style="color:#8a8a8a;">SKELER</span><span style="color:#e11d2e;">LABS</span></td></tr>` +
		`<tr><td style="padding:18px 32px 0;"><h1 style="margin:0;font-size:23px;line-height:1.3;color:#ffffff;` +
		`font-family:Arial,Helvetica,sans-serif;font-weight:700;">` + html.EscapeString(title) + `</h1></td></tr>` +
		`<tr><td style="padding:14px 32px 26px;font-size:15px;line-height:1.65;color:#c9c9c9;` +
		`font-family:Arial,Helvetica,sans-serif;">` + body + `</td></tr>` +
		footerNote +
		`<tr><td style="padding:18px 32px 26px;border-top:1px solid #222;font-size:11px;line-height:1.7;color:#7a7a7a;` +
		`font-family:Arial,Helvetica,sans-serif;">Skeler Security · ` +
		`<a href="` + html.EscapeString(publicSite()) + `" style="color:#9a9a9a;">skelerlabs.vercel.app</a><br>` +
		`Support: <a href="` + supportWaURL + `" style="color:#9a9a9a;">WhatsApp ` + supportWhatsApp + `</a><br>` +
		`This is a transactional message about your Skeler Labs account.</td></tr>` +
		`</table></td></tr></table></body></html>`
}

func publicSite() string {
	return "https://skelerlabs.vercel.app"
}
