package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"
)

// EmailJob is one queued transactional message. Data carries template
// parameters only; the relay owns the rendered HTML.
type EmailJob struct {
	ID          string
	Template    string
	Recipient   string
	Data        map[string]string
	Attempts    int
	MaxAttempts int
}

// FailedEmail is a permanent delivery failure, surfaced to the operator.
type FailedEmail struct {
	Template  string    `json:"template"`
	Recipient string    `json:"recipient"`
	LastError string    `json:"lastError"`
	FailedAt  time.Time `json:"failedAt"`
}

// EnqueueEmail writes a message to the outbox before the caller responds, so a
// process restart cannot silently drop a payment notice.
func (s *Store) EnqueueEmail(ctx context.Context, template, recipient string, data map[string]string) (string, error) {
	if data == nil {
		data = map[string]string{}
	}
	payload, err := json.Marshal(data)
	if err != nil {
		return "", fmt.Errorf("encode outbox payload: %w", err)
	}

	var id string
	err = s.pool.QueryRow(ctx, `
		insert into email_outbox (template, recipient, payload)
		values ($1, $2, $3::jsonb)
		returning id::text`, template, recipient, payload,
	).Scan(&id)
	if err != nil {
		return "", fmt.Errorf("enqueue email: %w", err)
	}
	return id, nil
}

// ClaimDueEmails takes a batch of due messages and marks them sending. SKIP
// LOCKED lets two instances drain the queue without sending duplicates, and a
// sending row older than ten minutes is reclaimed after a crash.
func (s *Store) ClaimDueEmails(ctx context.Context, limit int) ([]EmailJob, error) {
	if limit <= 0 {
		limit = 20
	}
	rows, err := s.pool.Query(ctx, `
		with due as (
			select id
			  from email_outbox
			 where (status = 'pending' and next_attempt_at <= now())
			    or (status = 'sending' and updated_at < now() - interval '10 minutes')
			 order by next_attempt_at
			 limit $1
			 for update skip locked
		)
		update email_outbox o
		   set status = 'sending', updated_at = now()
		  from due
		 where o.id = due.id
		returning o.id::text, o.template, o.recipient, o.payload, o.attempts, o.max_attempts`,
		limit)
	if err != nil {
		return nil, fmt.Errorf("claim outbox emails: %w", err)
	}
	defer rows.Close()

	jobs := make([]EmailJob, 0, limit)
	for rows.Next() {
		var job EmailJob
		var payload []byte
		if err := rows.Scan(&job.ID, &job.Template, &job.Recipient, &payload,
			&job.Attempts, &job.MaxAttempts); err != nil {
			return nil, fmt.Errorf("scan outbox email: %w", err)
		}
		job.Data = map[string]string{}
		if len(payload) > 0 {
			if err := json.Unmarshal(payload, &job.Data); err != nil {
				return nil, fmt.Errorf("decode outbox payload: %w", err)
			}
		}
		jobs = append(jobs, job)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate outbox emails: %w", err)
	}
	return jobs, nil
}

// MarkEmailSent closes a delivered job.
func (s *Store) MarkEmailSent(ctx context.Context, id string) error {
	_, err := s.pool.Exec(ctx, `
		update email_outbox set
			status = 'sent', sent_at = now(), updated_at = now(), last_error = ''
		 where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("mark outbox sent: %w", err)
	}
	return nil
}

// MarkEmailRetry schedules another attempt with the given delay.
func (s *Store) MarkEmailRetry(ctx context.Context, id, lastError string, delay time.Duration) error {
	_, err := s.pool.Exec(ctx, `
		update email_outbox set
			status = 'pending',
			attempts = attempts + 1,
			last_error = $2,
			next_attempt_at = now() + make_interval(secs => $3),
			updated_at = now()
		 where id::text = $1`, id, truncateError(lastError), int(delay.Seconds()))
	if err != nil {
		return fmt.Errorf("schedule outbox retry: %w", err)
	}
	return nil
}

// MarkEmailFailed closes a job that exhausted its attempts.
func (s *Store) MarkEmailFailed(ctx context.Context, id, lastError string) error {
	_, err := s.pool.Exec(ctx, `
		update email_outbox set
			status = 'failed',
			attempts = attempts + 1,
			last_error = $2,
			updated_at = now()
		 where id::text = $1`, id, truncateError(lastError))
	if err != nil {
		return fmt.Errorf("mark outbox failed: %w", err)
	}
	return nil
}

// OutboxStats reports queue health for the admin drain endpoint.
func (s *Store) OutboxStats(ctx context.Context) (pending, failed int, err error) {
	err = s.pool.QueryRow(ctx, `
		select
			count(*) filter (where status in ('pending', 'sending'))::int,
			count(*) filter (where status = 'failed')::int
		  from email_outbox`,
	).Scan(&pending, &failed)
	if err != nil {
		return 0, 0, fmt.Errorf("outbox stats: %w", err)
	}
	return pending, failed, nil
}

// LastFailedEmails lists recent permanent failures so the operator can see what
// never reached a mailbox without reading Render logs.
func (s *Store) LastFailedEmails(ctx context.Context, limit int) ([]FailedEmail, error) {
	if limit <= 0 || limit > 50 {
		limit = 10
	}
	rows, err := s.pool.Query(ctx, `
		select template, recipient, last_error, updated_at
		  from email_outbox
		 where status = 'failed'
		 order by updated_at desc
		 limit $1`, limit)
	if err != nil {
		return nil, fmt.Errorf("failed emails: %w", err)
	}
	defer rows.Close()

	items := make([]FailedEmail, 0, limit)
	for rows.Next() {
		var item FailedEmail
		if err := rows.Scan(&item.Template, &item.Recipient, &item.LastError, &item.FailedAt); err != nil {
			return nil, fmt.Errorf("scan failed email: %w", err)
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func truncateError(message string) string {
	if len(message) > 500 {
		return message[:500]
	}
	return message
}
