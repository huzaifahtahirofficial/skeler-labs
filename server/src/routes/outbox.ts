// Ported from api/internal/httpapi/outbox.go.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { log } from "../logger.js";
import type { Api } from "../api.js";
import { E, isStoreError } from "../errors.js";
import { sendError, sendJson, fail, requireMaintenance } from "../http.js";
import {
  claimDueEmails,
  markEmailFailed,
  markEmailRetry,
  markEmailSent,
  outboxStats,
  lastFailedEmails,
  type EmailJob,
} from "../store/email-outbox.js";
import { sendMail, formatPKT } from "./notify.js";

// mailDrainResult is returned by the admin drain endpoint and logged by the
// worker, so a stuck queue is visible without reading Render logs.
export interface MailDrainResult {
  sent: number;
  retried: number;
  failed: number;
}

// Single-flight state matching Go's atomic mailDrain / mailDrainAgain flags.
let mailDrainBusy = false;
let mailDrainAgain = false;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function durationLabel(ms: number): string {
  const seconds = ms / 1000;
  if (seconds % 86400 === 0) return `${seconds / 86400}h0m0s`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h0m0s`;
  if (seconds % 60 === 0) return `${seconds / 60}m0s`;
  return `${seconds}s`;
}

// triggerMailDrain starts a delivery pass without blocking the caller. The
// worker is single-flight: a second trigger sets a flag and runs one more pass
// after the current one finishes, so a message queued mid-drain is not stranded.
export function triggerMailDrain(api: Api): void {
  void drainMailQueue(api).catch((err) => {
    log.error("mail drain failed", { err: errorText(err) });
  });
}

export async function drainMailQueue(api: Api): Promise<MailDrainResult> {
  const res: MailDrainResult = { sent: 0, retried: 0, failed: 0 };
  if (!api.mailer || !api.mailer.enabled()) {
    return res;
  }
  if (mailDrainBusy) {
    mailDrainAgain = true;
    return res;
  }
  mailDrainBusy = true;
  try {
    for (let round = 0; round < 10; round++) {
      let jobs: EmailJob[];
      try {
        jobs = await claimDueEmails(20);
      } catch (err) {
        log.error("mail outbox claim failed", { err: errorText(err) });
        return res;
      }
      if (jobs.length === 0) break;

      for (const job of jobs) {
        let sendErr: unknown = null;
        try {
          await api.mailer.send({
            template: job.template,
            to: job.recipient,
            data: job.data,
          });
        } catch (err) {
          sendErr = err;
        }

        if (sendErr === null) {
          try {
            await markEmailSent(job.id);
          } catch (markErr) {
            log.error("could not close delivered email", { id: job.id, err: errorText(markErr) });
          }
          res.sent++;
          continue;
        }

        const attempts = job.attempts + 1;
        if (attempts >= job.maxAttempts) {
          try {
            await markEmailFailed(job.id, errorText(sendErr));
          } catch (markErr) {
            log.error("could not close failed email", { id: job.id, err: errorText(markErr) });
          }
          res.failed++;
          log.error("email permanently failed", {
            id: job.id,
            template: job.template,
            to: job.recipient,
            attempts,
            err: errorText(sendErr),
          });
          alertDeliveryFailure(api, job, attempts, sendErr);
          continue;
        }

        const delay = mailRetryDelay(attempts);
        let scheduled = false;
        try {
          await markEmailRetry(job.id, errorText(sendErr), delay);
          scheduled = true;
        } catch (markErr) {
          log.error("could not schedule email retry", { id: job.id, err: errorText(markErr) });
        }
        if (scheduled) {
          scheduleMailRetry(api, delay);
        }
        res.retried++;
        log.warn("email retry scheduled", {
          id: job.id,
          template: job.template,
          attempt: attempts,
          retry_in: durationLabel(delay),
          err: errorText(sendErr),
        });
      }
    }

    if (res.sent > 0 || res.failed > 0) {
      log.info("mail outbox drained", {
        sent: res.sent,
        retried: res.retried,
        failed: res.failed,
      });
    }
    return res;
  } finally {
    mailDrainBusy = false;
    if (mailDrainAgain) {
      mailDrainAgain = false;
      void drainMailQueue(api).catch((err) => {
        log.error("mail drain failed", { err: errorText(err) });
      });
    }
  }
}

// mailRetryDelay backs off quickly at first (a transient relay hiccup should not
// wait hours) and then stretches out so a persistent outage does not hammer the
// mailbox or wake Postgres every minute.
function mailRetryDelay(attempt: number): number {
  switch (attempt) {
    case 1:
      return 60 * 1000;
    case 2:
      return 5 * 60 * 1000;
    case 3:
      return 15 * 60 * 1000;
    case 4:
      return 60 * 60 * 1000;
    case 5:
      return 6 * 60 * 60 * 1000;
    default:
      return 24 * 60 * 60 * 1000;
  }
}

// scheduleMailRetry wakes the drain when a backoff elapses. It is best effort:
// Render sleeps the whole process, which kills the timer, so the durable
// trigger is next_attempt_at in Postgres plus the daily drain call. While the
// instance is awake this makes a one-minute retry actually take a minute.
export function scheduleMailRetry(api: Api, delayMs: number): void {
  const timer = setTimeout(() => {
    void drainMailQueue(api).catch((err) => {
      log.error("mail drain failed", { err: errorText(err) });
    });
  }, delayMs + 5000);
  timer.unref?.();
}

// alertDeliveryFailure mails the operator. It bypasses the outbox because a
// failure notification is worthless if the outbox itself is the problem, and it
// never recurses for its own template.
export function alertDeliveryFailure(
  api: Api,
  job: EmailJob,
  attempts: number,
  cause: unknown,
): void {
  if (api.cfg.mailAdmin === "" || job.template === "delivery_failure") {
    return;
  }
  sendMail(api, "delivery_failure", api.cfg.mailAdmin, {
    template: job.template,
    recipient: job.recipient,
    attempts: String(attempts),
    lastError: errorText(cause),
    when: formatPKT(new Date()),
  });
}

function adminFail(reply: FastifyReply, err: unknown): FastifyReply {
  if (isStoreError(err, E.notFound)) {
    return sendError(reply, 404, "not_found", "Lab not found.");
  }
  if (isStoreError(err, E.slugTaken)) {
    return sendError(reply, 409, "slug_taken", "That slug is already in use. Pick another.");
  }
  if (isStoreError(err, E.flagRequired)) {
    return sendError(reply, 422, "flag_required", "A challenge must have a flag. Enter one to continue.");
  }
  if (isStoreError(err, E.flagsRequired)) {
    return sendError(reply, 422, "flags_required", "Hosted and download labs need both a user flag and a root flag.");
  }
  if (isStoreError(err, E.invalidTrack)) {
    return sendError(reply, 422, "invalid_track", "One of the selected tracks no longer exists.");
  }
  return fail(reply, err);
}

// handleAdminMailDrain flushes due retries on demand. The retention workflow
// calls it daily, and the admin portal triggers a pass whenever the billing
// queue is opened.
async function handleAdminMailDrain(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const res = await drainMailQueue(api);
  let stats: { pending: number; failed: number };
  try {
    stats = await outboxStats();
  } catch (err) {
    return adminFail(reply, err);
  }
  let recent;
  try {
    recent = await lastFailedEmails(5);
  } catch (err) {
    return adminFail(reply, err);
  }

  return sendJson(reply, 200, {
    mailer: api.mailer !== null && api.mailer !== undefined && api.mailer.enabled(),
    drained: res,
    pending: stats.pending,
    failed: stats.failed,
    recentFailures: recent,
  });
}

export function registerOutboxRoutes(app: FastifyInstance, api: Api): void {
  app.post(
    "/api/admin/mail/drain",
    { preHandler: requireMaintenance },
    (req, reply) => handleAdminMailDrain(req, reply, api),
  );
}
