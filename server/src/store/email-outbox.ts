// Ported from api/internal/store/email_outbox.go.

import { q, one, exec } from "../db.js";
import { str, num, date, json, type Row } from "../row.js";

// EmailJob is one queued transactional message. Data carries template
// parameters only; the relay owns the rendered HTML.
export interface EmailJob {
  id: string;
  template: string;
  recipient: string;
  data: Record<string, string>;
  attempts: number;
  maxAttempts: number;
}

// FailedEmail is a permanent delivery failure, surfaced to the operator.
export interface FailedEmail {
  template: string;
  recipient: string;
  lastError: string;
  failedAt: Date;
}

// enqueueEmail writes a message to the outbox before the caller responds, so a
// process restart cannot silently drop a payment notice.
export async function enqueueEmail(
  template: string,
  recipient: string,
  data: Record<string, string> | null | undefined,
): Promise<string> {
  const payload = JSON.stringify(data ?? {});
  const row = await one<Row>(
    `insert into email_outbox (template, recipient, payload)
     values ($1, $2, $3::jsonb)
     returning id::text as id`,
    [template, recipient, payload],
  );
  return str(row?.id);
}

// claimDueEmails takes a batch of due messages and marks them sending. SKIP
// LOCKED lets two instances drain the queue without sending duplicates, and a
// sending row older than ten minutes is reclaimed after a crash.
export async function claimDueEmails(limit: number): Promise<EmailJob[]> {
  if (limit <= 0) limit = 20;
  const rows = await q<Row>(
    `with due as (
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
    returning o.id::text as id, o.template, o.recipient, o.payload, o.attempts, o.max_attempts`,
    [limit],
  );

  const jobs: EmailJob[] = [];
  for (const row of rows) {
    let data: Record<string, string> = {};
    if (row.payload !== null && row.payload !== undefined) {
      const raw = row.payload;
      if (typeof raw === "string") {
        if (raw.length > 0) {
          const parsed = JSON.parse(raw) as Record<string, string>;
          if (parsed !== null && typeof parsed === "object") data = parsed;
        }
      } else {
        const parsed = json<Record<string, string>>(raw);
        if (parsed !== null && typeof parsed === "object") data = parsed;
      }
    }
    jobs.push({
      id: str(row.id),
      template: str(row.template),
      recipient: str(row.recipient),
      data,
      attempts: num(row.attempts),
      maxAttempts: num(row.max_attempts),
    });
  }
  return jobs;
}

// markEmailSent closes a delivered job.
export async function markEmailSent(id: string): Promise<void> {
  await exec(
    `update email_outbox set
        status = 'sent', sent_at = now(), updated_at = now(), last_error = ''
      where id::text = $1`,
    [id],
  );
}

// markEmailRetry schedules another attempt with the given delay.
export async function markEmailRetry(
  id: string,
  lastError: string,
  delayMs: number,
): Promise<void> {
  await exec(
    `update email_outbox set
        status = 'pending',
        attempts = attempts + 1,
        last_error = $2,
        next_attempt_at = now() + make_interval(secs => $3),
        updated_at = now()
      where id::text = $1`,
    [id, truncateError(lastError), Math.trunc(delayMs / 1000)],
  );
}

// markEmailFailed closes a job that exhausted its attempts.
export async function markEmailFailed(id: string, lastError: string): Promise<void> {
  await exec(
    `update email_outbox set
        status = 'failed',
        attempts = attempts + 1,
        last_error = $2,
        updated_at = now()
      where id::text = $1`,
    [id, truncateError(lastError)],
  );
}

// outboxStats reports queue health for the admin drain endpoint.
export async function outboxStats(): Promise<{ pending: number; failed: number }> {
  const row = await one<Row>(
    `select
        count(*) filter (where status in ('pending', 'sending'))::int as pending,
        count(*) filter (where status = 'failed')::int as failed
       from email_outbox`,
  );
  return { pending: row ? num(row.pending) : 0, failed: row ? num(row.failed) : 0 };
}

// lastFailedEmails lists recent permanent failures so the operator can see what
// never reached a mailbox without reading Render logs.
export async function lastFailedEmails(limit: number): Promise<FailedEmail[]> {
  if (limit <= 0 || limit > 50) limit = 10;
  const rows = await q<Row>(
    `select template, recipient, last_error, updated_at
       from email_outbox
      where status = 'failed'
      order by updated_at desc
      limit $1`,
    [limit],
  );
  const items: FailedEmail[] = [];
  for (const row of rows) {
    items.push({
      template: str(row.template),
      recipient: str(row.recipient),
      lastError: str(row.last_error),
      failedAt: date(row.updated_at),
    });
  }
  return items;
}

function truncateError(message: string): string {
  if (message.length > 500) return message.slice(0, 500);
  return message;
}
