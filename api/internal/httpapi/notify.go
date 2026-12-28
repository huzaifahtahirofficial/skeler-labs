package httpapi

import (
	"context"
	"log/slog"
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

const pkrPerUSD = 280

// Stripe-style display rounding: PKR is the source amount, the USD figure is
// floored to a whole dollar so a receipt never advertises a price we do not
// charge.
func formatPKR(amount int) string {
	digits := strconv.Itoa(amount)
	var out []byte
	for i, c := range []byte(digits) {
		if i > 0 && (len(digits)-i)%3 == 0 {
			out = append(out, ',')
		}
		out = append(out, c)
	}
	label := "PKR " + string(out)
	if amount > 0 {
		usd := amount / pkrPerUSD
		if usd < 1 {
			usd = 1
		}
		label += " (US$" + strconv.Itoa(usd) + ")"
	}
	return label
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

func shortRef(id string) string {
	if len(id) > 8 {
		return strings.ToUpper(id[:8])
	}
	return strings.ToUpper(id)
}

// sendMail delivers non-payment mail (email verification, delivery alerts)
// without blocking the request. It retries a couple of times because these
// messages are short-lived: a verification link is useless an hour later.
func (a *API) sendMail(template, to string, data map[string]string) {
	if a.mailer == nil || !a.mailer.Enabled() {
		slog.Warn("email skipped: delivery is not configured", "to", to, "template", template)
		return
	}
	go func() {
		var last error
		for attempt := 0; attempt < 3; attempt++ {
			if attempt > 0 {
				time.Sleep(time.Duration(attempt*4) * time.Second)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			err := a.mailer.Send(ctx, mailer.Outbound{Template: template, To: to, Data: data})
			cancel()
			if err == nil {
				return
			}
			last = err
		}
		slog.Error("email delivery failed", "to", to, "template", template, "err", last)
	}()
}

// enqueueMail persists a payment message before the request returns, then
// nudges the worker. The outbox is the record that the customer was promised a
// receipt: if the relay is down, the job survives and retries.
func (a *API) enqueueMail(template, to string, data map[string]string) {
	if a.mailer == nil || !a.mailer.Enabled() {
		slog.Warn("payment email not queued: delivery is not configured", "to", to, "template", template)
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if _, err := a.store.EnqueueEmail(ctx, template, to, data); err != nil {
		slog.Error("could not queue payment email", "to", to, "template", template, "err", err)
		return
	}
	a.triggerMailDrain()
}

/* ------------------------------------------------------------ verification */

func (a *API) sendVerificationEmail(user store.User, token string) {
	// The token rides in the fragment so it never reaches Vercel's request log.
	// The page turns it into a POST only when the operator presses Confirm.
	link := a.cfg.PublicWebURL + "/verify-email#token=" + token
	a.sendMail("verification", user.Email, map[string]string{
		"handle": user.Handle,
		"email":  user.Email,
		"link":   link,
	})
}

/* ----------------------------------------------------------- password reset */

func (a *API) sendPasswordResetEmail(user store.User, token string) {
	// The token rides in the fragment so it never reaches Vercel's request log.
	// The page turns it into a POST only when the operator submits a new password.
	link := a.cfg.PublicWebURL + "/reset-password#token=" + token
	a.sendMail("password_reset", user.Email, map[string]string{
		"handle": user.Handle,
		"email":  user.Email,
		"link":   link,
	})
}

/* ----------------------------------------------------------------- payments */

func (a *API) sendPaymentReceived(user store.User, plan store.Plan, proof store.PaymentProof) {
	reference := proof.Reference
	if reference == "" {
		reference = shortRef(proof.ID)
	}
	a.enqueueMail("payment_received", user.Email, map[string]string{
		"plan":        plan.Name,
		"months":      monthsLabel(proof.Months),
		"amount":      formatPKR(proof.AmountPKR),
		"method":      methodLabel(proof.Method),
		"reference":   reference,
		"submitted":   formatPKT(proof.CreatedAt),
		"refundUntil": formatPKT(proof.RefundDeadline),
		"purgeOn":     formatDatePKT(proof.PurgeAfter),
	})
}

// sendPaymentAlert tells the operator that a new receipt is waiting, so the
// admin queue does not depend on someone refreshing the portal.
func (a *API) sendPaymentAlert(plan store.Plan, proof store.PaymentProof) {
	if a.cfg.MailAdmin == "" {
		return
	}
	reference := proof.Reference
	if reference == "" {
		reference = shortRef(proof.ID)
	}
	a.enqueueMail("payment_alert", a.cfg.MailAdmin, map[string]string{
		"handle":      proof.Handle,
		"operator":    proof.Handle + " · " + proof.Email,
		"plan":        plan.Name,
		"months":      monthsLabel(proof.Months),
		"amount":      formatPKR(proof.AmountPKR),
		"method":      methodLabel(proof.Method),
		"reference":   reference,
		"submitted":   formatPKT(proof.CreatedAt),
		"refundUntil": formatPKT(proof.RefundDeadline),
		"note":        proof.Note,
		"queueUrl":    a.cfg.PublicWebURL + "/admin#billing",
	})
}

func (a *API) sendPaymentApproved(user store.User, planSlug string, proof store.PaymentProof) {
	expiry := "your plan expiry"
	if user.PlanExpiresAt != nil {
		expiry = formatDatePKT(*user.PlanExpiresAt)
	}
	a.enqueueMail("payment_approved", user.Email, map[string]string{
		"plan":       planLabel(planSlug),
		"months":     monthsLabel(proof.Months),
		"amount":     formatPKR(proof.AmountPKR),
		"expiry":     expiry,
		"accountUrl": a.cfg.PublicWebURL + "/account",
	})
}

func (a *API) sendPaymentRejected(proof store.PaymentProof, note string) {
	reference := proof.Reference
	if reference == "" {
		reference = shortRef(proof.ID)
	}
	a.enqueueMail("payment_rejected", proof.Email, map[string]string{
		"plan":      planLabel(proof.PlanSlug),
		"months":    monthsLabel(proof.Months),
		"amount":    formatPKR(proof.AmountPKR),
		"reference": reference,
		"reason":    note,
	})
}
