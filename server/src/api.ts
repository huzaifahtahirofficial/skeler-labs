import type { Config } from "./config.js";
import { Limiter } from "./limiter.js";
import { SettingsCache } from "./settings-cache.js";
import { newTicketKey } from "./tickets.js";
import { log } from "./logger.js";
import { FlyClient } from "./integrations/fly.js";
import { NorthflankClient } from "./integrations/northflank.js";
import { PingramClient } from "./integrations/pingram.js";
import { MailSender } from "./integrations/mailer.js";
import { createR2, type R2 } from "./integrations/r2.js";

// WakeSignal is the TS equivalent of the buffered labWake channel: a notify()
// wakes one waiting worker, or leaves a pending wakeup for the next wait.
export class WakeSignal {
  private waiters: Array<() => void> = [];
  private pending = false;

  notify(): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter();
    else this.pending = true;
  }

  wait(timeoutMs: number): Promise<void> {
    if (this.pending) {
      this.pending = false;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        const i = this.waiters.indexOf(done);
        if (i >= 0) this.waiters.splice(i, 1);
        resolve();
      }, timeoutMs);
      this.waiters.push(done);
    });
  }
}

// Api mirrors the Go httpapi.API struct: config plus long-lived clients shared
// by every route module.
export interface Api {
  cfg: Config;
  limiter: Limiter;
  ticketKey: Buffer;
  storage: R2 | null;
  fly: FlyClient;
  northflank: NorthflankClient;
  pingram: PingramClient;
  mailer: MailSender;
  settings: SettingsCache;
  labWake: WakeSignal | null;
}

export function createApi(cfg: Config): Api {
  let storage: R2 | null = null;
  try {
    storage = createR2({
      accountId: cfg.r2AccountId,
      accessKeyId: cfg.r2AccessKeyId,
      secretAccessKey: cfg.r2SecretAccessKey,
      bucket: cfg.r2Bucket,
      jurisdiction: cfg.r2Jurisdiction,
    });
  } catch (err) {
    log.error("payload storage disabled", { err: err instanceof Error ? err.message : String(err) });
  }
  if (storage) {
    log.info("payload storage enabled", { bucket: storage.bucket() });
  }

  return {
    cfg,
    limiter: new Limiter(),
    ticketKey: newTicketKey(),
    storage,
    fly: new FlyClient({ token: cfg.flyApiToken, baseUrl: cfg.flyApiBaseUrl }),
    northflank: new NorthflankClient({
      apiKey: cfg.northflankApiKey,
      baseUrl: cfg.northflankApiBaseUrl,
      projectId: cfg.northflankProjectId,
    }),
    pingram: new PingramClient({
      apiKey: cfg.pingramApiKey,
      baseUrl: cfg.pingramApiBaseUrl,
      notificationType: cfg.pingramOtpType,
      sender: cfg.pingramSender,
    }),
    mailer: new MailSender({
      from: cfg.mailFrom,
      relayUrl: cfg.mailRelayUrl,
      relaySecret: cfg.mailRelaySecret,
      smtpHost: cfg.smtpHost,
      smtpPort: cfg.smtpPort,
      smtpUser: cfg.smtpUser,
      smtpPass: cfg.smtpPass,
    }),
    settings: new SettingsCache(),
    labWake: new WakeSignal(),
  };
}
