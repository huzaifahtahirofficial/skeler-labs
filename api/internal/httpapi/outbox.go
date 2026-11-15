package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/mailer"
	"github.com/skelersecurity/skeler-labs/internal/store"
)

// mailDrainResult is returned by the admin drain endpoint and logged by the
// worker, so a stuck queue is visible without reading Render logs.
type mailDrainResult struct {
	Sent    int `json:"sent"`
	Retried int `json:"retried"`
	Failed  int `json:"failed"`
}

// triggerMailDrain starts a delivery pass without blocking the caller. The
// worker is single-flight: a second trigger sets a flag and runs one more pass
// after the current one finishes, so a message queued mid-drain is not stranded.
func (a *API) triggerMailDrain() {
	go a.drainMailQueue(context.Background())
}

func (a *API) drainMailQueue(ctx context.Context) mailDrainResult {
	var res mailDrainResult
	if a.mailer == nil || !a.mailer.Enabled() {
		return res
	}
	if !a.mailDrain.CompareAndSwap(false, true) {
		a.mailDrainAgain.Store(true)
		return res
	}
	defer func() {
		a.mailDrain.Store(false)
		if a.mailDrainAgain.Swap(false) {
			go a.drainMailQueue(context.Background())
		}
	}()

	workCtx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()

	for round := 0; round < 10; round++ {
		jobs, err := a.store.ClaimDueEmails(workCtx, 20)
		if err != nil {
			slog.Error("mail outbox claim failed", "err", err)
			return res
		}
		if len(jobs) == 0 {
			break
		}

		for _, job := range jobs {
			sendCtx, sendCancel := context.WithTimeout(workCtx, 25*time.Second)
			err := a.mailer.Send(sendCtx, mailer.Outbound{
				Template: job.Template,
				To:       job.Recipient,
				Data:     job.Data,
			})
			sendCancel()

			if err == nil {
				if markErr := a.store.MarkEmailSent(workCtx, job.ID); markErr != nil {
					slog.Error("could not close delivered email", "id", job.ID, "err", markErr)
				}
				res.Sent++
				continue
			}

			attempts := job.Attempts + 1
			if attempts >= job.MaxAttempts {
				if markErr := a.store.MarkEmailFailed(workCtx, job.ID, err.Error()); markErr != nil {
					slog.Error("could not close failed email", "id", job.ID, "err", markErr)
				}
				res.Failed++
				slog.Error("email permanently failed",
					"id", job.ID, "template", job.Template, "to", job.Recipient,
					"attempts", attempts, "err", err)
				a.alertDeliveryFailure(job, attempts, err)
				continue
			}

			delay := mailRetryDelay(attempts)
			if markErr := a.store.MarkEmailRetry(workCtx, job.ID, err.Error(), delay); markErr != nil {
				slog.Error("could not schedule email retry", "id", job.ID, "err", markErr)
			} else {
				a.scheduleMailRetry(delay)
			}
			res.Retried++
			slog.Warn("email retry scheduled",
				"id", job.ID, "template", job.Template, "attempt", attempts,
				"retry_in", delay.String(), "err", err)
		}
	}

	if res.Sent > 0 || res.Failed > 0 {
		slog.Info("mail outbox drained", "sent", res.Sent, "retried", res.Retried, "failed", res.Failed)
	}
	return res
}

// mailRetryDelay backs off quickly at first (a transient relay hiccup should not
// wait hours) and then stretches out so a persistent outage does not hammer the
// mailbox or wake Neon every minute.
func mailRetryDelay(attempt int) time.Duration {
	switch attempt {
	case 1:
		return time.Minute
	case 2:
		return 5 * time.Minute
	case 3:
		return 15 * time.Minute
	case 4:
		return time.Hour
	case 5:
		return 6 * time.Hour
	default:
		return 24 * time.Hour
	}
}

// scheduleMailRetry wakes the drain when a backoff elapses. It is best effort:
// Render sleeps the whole process, which kills the timer, so the durable
// trigger is next_attempt_at in Postgres plus the daily drain call. While the
// instance is awake this makes a one-minute retry actually take a minute.
func (a *API) scheduleMailRetry(delay time.Duration) {
	time.AfterFunc(delay+5*time.Second, func() {
		a.drainMailQueue(context.Background())
	})
}

// alertDeliveryFailure mails the operator. It bypasses the outbox because a
// failure notification is worthless if the outbox itself is the problem, and it
// never recurses for its own template.
func (a *API) alertDeliveryFailure(job store.EmailJob, attempts int, cause error) {
	if a.cfg.MailAdmin == "" || job.Template == "delivery_failure" {
		return
	}
	a.sendMail("delivery_failure", a.cfg.MailAdmin, map[string]string{
		"template":  job.Template,
		"recipient": job.Recipient,
		"attempts":  strconv.Itoa(attempts),
		"lastError": cause.Error(),
		"when":      formatPKT(time.Now().UTC()),
	})
}

// handleAdminMailDrain flushes due retries on demand. The keep-warm workflow
// calls it on a schedule, and the admin portal triggers a pass whenever the
// billing queue is opened.
func (a *API) handleAdminMailDrain(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 90*time.Second)
	defer cancel()

	res := a.drainMailQueue(ctx)
	pending, failed, err := a.store.OutboxStats(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	recent, err := a.store.LastFailedEmails(ctx, 5)
	if err != nil {
		a.adminFail(w, err)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"mailer":         a.mailer != nil && a.mailer.Enabled(),
		"drained":        res,
		"pending":        pending,
		"failed":         failed,
		"recentFailures": recent,
	})
}
