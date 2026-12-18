// Ported from api/internal/store/labsessions.go.

import { q, one, exec, tx, type Tx } from "../db.js";
import { str, optStr, num, bool, date, optDate, type Row } from "../row.js";
import { StoreError, E } from "../errors.js";

// LabSession is one disposable lab container. The raw flag is never stored;
// only the SHA-256 that a submission is checked against.
//
// Serialised fields match the Go JSON tags. Fields the Go struct hides with
// `json:"-"` use the underscore convention so the shared JSON serializer drops
// them.
export interface LabSession {
  id: string;
  _userId: string;
  _labId: string;
  labSlug: string;
  status: string;
  provider?: string;
  _slotApp: string;
  _machineId: string;
  _northflankServiceId: string;
  _northflankProjectId: string;
  url?: string;
  _flagSha256: string;
  region?: string;
  queuePosition: number;
  error?: string;
  createdAt: Date;
  startedAt?: Date;
  expiresAt: Date;
  endedAt?: Date;
  _launchClaimedAt?: Date;
}

// live reports whether the session still holds a slot or is waiting for one.
export function labSessionLive(s: LabSession): boolean {
  switch (s.status) {
    case "queued":
    case "starting":
    case "running":
      return true;
    default:
      return false;
  }
}

// launched reports whether a container or machine has already been recorded.
export function labSessionLaunched(s: LabSession): boolean {
  return s._machineId !== "" || s._northflankServiceId !== "";
}

// SessionAlreadyActiveError mirrors Go's ErrSessionAlreadyActive. The active
// session that blocked the lease is carried on the error so the caller can name
// the running lab.
export class SessionAlreadyActiveError extends StoreError {
  session: LabSession;
  constructor(session: LabSession) {
    super(E.sessionAlreadyActive, "account already has an active lab session");
    this.name = "SessionAlreadyActiveError";
    this.session = session;
  }
}

// LabSessionInput is the server-controlled data for a new lease.
export interface LabSessionInput {
  userId: string;
  labId: string;
  slug: string;
  provider: string;
  region: string;
  ttlMs: number;
}

// RunningLabSession is the provider-specific identity recorded once a
// container is reachable.
export interface RunningLabSession {
  provider: string;
  machineId: string;
  serviceId: string;
  projectId: string;
  publicUrl: string;
}

const DEFAULT_LAB_TTL_MS = 35 * 60 * 1000;

const labSessionColumns = `
    s.id::text as id, s.user_id::text as user_id, s.lab_id::text as lab_id, s.slug, s.status,
    coalesce(s.provider, 'fly') as provider, coalesce(s.slot_app, '') as slot_app,
    coalesce(s.machine_id, '') as machine_id,
    coalesce(s.northflank_service_id, '') as northflank_service_id,
    coalesce(s.northflank_project_id, '') as northflank_project_id,
    s.public_url, coalesce(s.flag_sha256, '') as flag_sha256, s.region,
    s.queue_position, coalesce(s.error, '') as error,
    s.created_at, s.started_at, s.expires_at, s.ended_at, s.launch_claimed_at`;

export function mapLabSession(row: Row): LabSession {
  const s: LabSession = {
    id: str(row.id),
    _userId: str(row.user_id),
    _labId: str(row.lab_id),
    labSlug: str(row.slug),
    status: str(row.status),
    _slotApp: str(row.slot_app),
    _machineId: str(row.machine_id),
    _northflankServiceId: str(row.northflank_service_id),
    _northflankProjectId: str(row.northflank_project_id),
    _flagSha256: str(row.flag_sha256),
    queuePosition: num(row.queue_position),
    createdAt: date(row.created_at),
    expiresAt: date(row.expires_at),
  };
  const provider = optStr(row.provider);
  if (provider !== undefined) s.provider = provider;
  const publicUrl = optStr(row.public_url);
  if (publicUrl !== undefined) s.url = publicUrl;
  const region = optStr(row.region);
  if (region !== undefined) s.region = region;
  const errMsg = optStr(row.error);
  if (errMsg !== undefined) s.error = errMsg;
  const startedAt = optDate(row.started_at);
  if (startedAt !== undefined) s.startedAt = startedAt;
  const endedAt = optDate(row.ended_at);
  if (endedAt !== undefined) s.endedAt = endedAt;
  const launchClaimedAt = optDate(row.launch_claimed_at);
  if (launchClaimedAt !== undefined) s._launchClaimedAt = launchClaimedAt;
  return s;
}

// leaseLabSession reserves a free slot or queues the request. The advisory lock
// serialises allocation across every API instance, so two requests cannot both
// believe slot 1 is free. An account that already has a live session gets that
// session back instead of a second machine.
export async function leaseLabSession(
  input: LabSessionInput,
  slots: string[],
): Promise<LabSession> {
  const inp: LabSessionInput = { ...input };
  if (inp.userId === "" || inp.labId === "" || inp.slug === "") {
    throw new Error("lease lab session: missing identity");
  }
  if (inp.provider === "") inp.provider = "fly";
  if (inp.provider !== "fly" && inp.provider !== "northflank") {
    throw new Error("lease lab session: unknown provider");
  }
  if (!(inp.ttlMs > 0)) inp.ttlMs = DEFAULT_LAB_TTL_MS;
  let cleanedSlots: string[] = [];
  if (inp.provider === "fly") {
    cleanedSlots = cleanSlots(slots);
    if (cleanedSlots.length === 0) {
      throw new Error("lease lab session: no slots configured");
    }
  }

  return tx(async (c) => {
    // The function returns void, which Prisma cannot deserialise, so the
    // lock call is wrapped in a subquery that projects a supported type.
    await c.q(`select 1 as locked from (select pg_advisory_xact_lock(hashtext('skeler-lab-slot-lease'))) as l`);

    // Close this account's expired rows before looking for a live one. The
    // one-live-session unique index ignores status, so an expired row the
    // reaper has not reached yet would otherwise block every new lease. Mirrors
    // closeLabSession so a paid session still bills the time it used.
    await c.exec(
      `
      with closed as (
        update lab_sessions as s
           set status = 'expired', ended_at = coalesce(s.ended_at, now()),
               launch_claimed_at = null, updated_at = now(), usage_recorded = true
         where s.user_id = $1::uuid
           and s.status in ('queued', 'starting', 'running')
           and s.expires_at <= now()
           and not s.usage_recorded
        returning s.user_id, s.provider, s.started_at, s.expires_at,
                  least(s.ended_at, s.expires_at) as ended_at
      )
      update users u
         set lab_usage_month = date_trunc('month', now())::date,
             monthly_lab_seconds =
                 case when u.lab_usage_month = date_trunc('month', now())::date
                      then u.monthly_lab_seconds else 0 end
                 + case when c.provider = 'northflank' and c.started_at is not null
                        then greatest(0, extract(epoch from (c.ended_at - c.started_at))::int)
                        else 0 end
        from closed c
       where u.id = c.user_id`,
      [inp.userId],
    );

    const existingRow = await c.one<Row>(
      `select ${labSessionColumns}
       from lab_sessions s
       where s.user_id = $1::uuid and s.lab_id = $2::uuid
         and s.status in ('queued', 'starting', 'running')
         and s.expires_at > now()
       order by s.created_at desc
       limit 1`,
      [inp.userId, inp.labId],
    );
    if (existingRow) return mapLabSession(existingRow);

    // One live session per account keeps a single user from taking multiple
    // Fly slots. Surface the other lab explicitly instead of letting the unique
    // index fail with an opaque constraint error.
    const otherRow = await c.one<Row>(
      `select ${labSessionColumns}
       from lab_sessions s
       where s.user_id = $1::uuid and s.status in ('queued', 'starting', 'running')
         and s.expires_at > now()
       order by s.created_at desc
       limit 1`,
      [inp.userId],
    );
    if (otherRow) throw new SessionAlreadyActiveError(mapLabSession(otherRow));

    let slot = "";
    let status = "starting";
    let position = 0;
    if (inp.provider === "fly") {
      const used = await usedSlots(c);
      slot = firstFreeSlot(cleanedSlots, used);
      if (slot === "") {
        // Every Fly slot is busy. The session waits in Postgres and the
        // promoter launches it when a slot frees up.
        status = "queued";
        const row = await c.one<Row>(
          `select count(*)::int as position from lab_sessions where status = 'queued'`,
        );
        position = num(row?.position) + 1;
      }
    }

    const inserted = await c.one<Row>(
      `insert into lab_sessions as s
         (user_id, lab_id, slug, status, provider, slot_app, region, queue_position, expires_at)
       values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9)
       returning ${labSessionColumns}`,
      [
        inp.userId,
        inp.labId,
        inp.slug,
        status,
        inp.provider,
        nullableSlot(slot),
        inp.region,
        position,
        new Date(Date.now() + inp.ttlMs),
      ],
    );
    if (!inserted) throw new Error("lease lab session: insert returned no row");
    return mapLabSession(inserted);
  });
}

// claimNextQueuedLabSession promotes the oldest queued session when a slot has
// freed up. It returns null when the queue is empty or every slot is still
// occupied.
export async function claimNextQueuedLabSession(
  slots: string[],
  ttlMs: number,
): Promise<LabSession | null> {
  const cleanedSlots = cleanSlots(slots);
  if (cleanedSlots.length === 0) return null;
  let ttl = ttlMs;
  if (!(ttl > 0)) ttl = DEFAULT_LAB_TTL_MS;

  return tx(async (c) => {
    // The function returns void, which Prisma cannot deserialise, so the
    // lock call is wrapped in a subquery that projects a supported type.
    await c.q(`select 1 as locked from (select pg_advisory_xact_lock(hashtext('skeler-lab-slot-lease'))) as l`);

    const used = await usedSlots(c);
    const slot = firstFreeSlot(cleanedSlots, used);
    if (slot === "") return null;

    const row = await c.one<Row>(
      `update lab_sessions as s
          set status = 'starting', slot_app = $1, queue_position = 0,
              expires_at = $2, updated_at = now()
        where id = (
          select id from lab_sessions
           where status = 'queued' and provider = 'fly'
             and expires_at > now()
           order by created_at
           limit 1
           for update skip locked
        )
       returning ${labSessionColumns}`,
      [slot, new Date(Date.now() + ttl)],
    );
    if (!row) return null;
    return mapLabSession(row);
  });
}

// claimLabSessionLaunch makes exactly one caller responsible for creating the
// machine. A claim older than maxAgeMs is treated as abandoned, which lets the
// reaper or the next request recover from an API crash mid-launch.
export async function claimLabSessionLaunch(
  id: string,
  maxAgeMs: number,
): Promise<LabSession | null> {
  let maxAge = maxAgeMs;
  if (!(maxAge > 0)) maxAge = 2 * 60 * 1000;
  const row = await one<Row>(
    `update lab_sessions as s
        set launch_claimed_at = now(), updated_at = now()
      where id = $1::uuid
        and status = 'starting'
        and machine_id is null
        and northflank_service_id is null
        and (launch_claimed_at is null or launch_claimed_at < now() - make_interval(secs => $2))
     returning ${labSessionColumns}`,
    [id, Math.trunc(maxAge / 1000)],
  );
  if (!row) return null;
  return mapLabSession(row);
}

// setLabSessionFlag stores the hash before the machine is created. The raw flag
// exists only in the caller's memory and the machine's environment.
export async function setLabSessionFlag(id: string, flagSHA256: string): Promise<void> {
  const affected = await exec(
    `
    update lab_sessions set flag_sha256 = $2, updated_at = now()
     where id = $1::uuid and status = 'starting'`,
    [id, flagSHA256],
  );
  if (affected === 0) throw new StoreError(E.notFound);
}

// markLabSessionRunning attaches the provider identity to the session and
// starts the expiry clock. A queued session should not lose its lab time while
// waiting.
export async function markLabSessionRunning(
  id: string,
  run: RunningLabSession,
  ttlMs: number,
): Promise<LabSession> {
  let ttl = ttlMs;
  if (!(ttl > 0)) ttl = DEFAULT_LAB_TTL_MS;
  const row = await one<Row>(
    `update lab_sessions as s
        set status = 'running',
            provider = case when $2 = '' then provider else $2 end,
            machine_id = nullif($3, ''),
            northflank_service_id = nullif($4, ''),
            northflank_project_id = nullif($5, ''),
            public_url = $6,
            started_at = coalesce(started_at, now()),
            expires_at = now() + make_interval(secs => $7),
            launch_claimed_at = null, error = '', updated_at = now()
      where id = $1::uuid and status in ('starting', 'running')
     returning ${labSessionColumns}`,
    [
      id,
      run.provider,
      run.machineId,
      run.serviceId,
      run.projectId,
      run.publicUrl,
      Math.trunc(ttl / 1000),
    ],
  );
  if (!row) throw new StoreError(E.notFound);
  return mapLabSession(row);
}

// failLabSession releases the slot, records a short operator-facing reason and
// meters any paid time the session used.
export async function failLabSession(id: string, reason: string): Promise<void> {
  let why = reason;
  if (Buffer.byteLength(why, "utf8") > 500) {
    why = Buffer.from(why, "utf8").subarray(0, 500).toString("utf8");
  }
  await closeLabSessionWithReason(id, "failed", why);
}

// closeLabSession marks a session as stopped or expired and meters the paid
// seconds it used.
export async function closeLabSession(id: string, status: string): Promise<void> {
  let finalStatus = status;
  if (finalStatus !== "stopped" && finalStatus !== "expired" && finalStatus !== "failed") {
    finalStatus = "stopped";
  }
  await closeLabSessionWithReason(id, finalStatus, "");
}

// closeLabSessionWithReason changes the terminal status and credits the owner's
// monthly counter in one statement, so a concurrent stop and reap can never
// bill the same session twice. Only Northflank sessions are metered; the
// duration is capped at the session's own expiry so a late reaper cannot
// overcharge an account. An empty reason keeps the stored error message.
export async function closeLabSessionWithReason(
  id: string,
  status: string,
  reason: string,
): Promise<void> {
  const reasonArg: string | null = reason !== "" ? reason : null;
  await exec(
    `
    with closed as (
      update lab_sessions as s
         set status = $2, error = coalesce($3::text, s.error),
             ended_at = coalesce(s.ended_at, now()),
             launch_claimed_at = null, updated_at = now(), usage_recorded = true
       where s.id = $1::uuid and s.status in ('queued', 'starting', 'running')
         and not s.usage_recorded
      returning s.user_id, s.provider, s.started_at, s.expires_at,
                least(s.ended_at, s.expires_at) as ended_at
    )
    update users u
       set lab_usage_month = date_trunc('month', now())::date,
           monthly_lab_seconds =
               case when u.lab_usage_month = date_trunc('month', now())::date
                    then u.monthly_lab_seconds else 0 end
               + case when c.provider = 'northflank' and c.started_at is not null
                      then greatest(0, extract(epoch from (c.ended_at - c.started_at))::int)
                      else 0 end
      from closed c
     where u.id = c.user_id`,
    [id, status, reasonArg],
  );
}

// monthlyLabSeconds returns the paid lab seconds the account has used in the
// current calendar month. A counter left over from an older month reads as zero.
export async function monthlyLabSeconds(userID: string): Promise<number> {
  const row = await one<Row>(
    `select case when lab_usage_month = date_trunc('month', now())::date
                 then monthly_lab_seconds else 0 end as seconds
       from users
      where id = $1::uuid`,
    [userID],
  );
  if (!row) throw new StoreError(E.notFound);
  return num(row.seconds);
}

// resetMonthlyLabUsage clears the counter when the stored month is not the
// current one. Sign-in calls it so a returning account starts the month fresh.
export async function resetMonthlyLabUsage(userID: string): Promise<void> {
  await exec(
    `
    update users
       set monthly_lab_seconds = 0, lab_usage_month = date_trunc('month', now())::date
     where id = $1::uuid
       and lab_usage_month is distinct from date_trunc('month', now())::date`,
    [userID],
  );
}

// resetStaleMonthlyLabUsage clears every counter that belongs to an earlier
// month. The reaper runs it so accounts that never sign in also start fresh.
export async function resetStaleMonthlyLabUsage(): Promise<number> {
  return exec(
    `
    update users
       set monthly_lab_seconds = 0, lab_usage_month = date_trunc('month', now())::date
     where lab_usage_month is distinct from date_trunc('month', now())::date`,
  );
}

// labSessionByID is scoped to the owner so one account cannot read or stop
// another account's machine by guessing a UUID.
export async function labSessionByID(id: string, userID: string): Promise<LabSession> {
  const row = await one<Row>(
    `select ${labSessionColumns}
     from lab_sessions s
     where s.id = $1::uuid and s.user_id = $2::uuid`,
    [id, userID],
  );
  if (!row) throw new StoreError(E.notFound);
  return mapLabSession(row);
}

// listLabSessions returns the account's recent sessions for the dashboard.
export async function listLabSessions(userID: string, limit: number): Promise<LabSession[]> {
  let max = limit;
  if (max <= 0 || max > 50) max = 20;
  const rows = await q<Row>(
    `select ${labSessionColumns}
     from lab_sessions s
     where s.user_id = $1::uuid
     order by s.created_at desc
     limit $2`,
    [userID, max],
  );
  return rows.map(mapLabSession);
}

// listLiveLabSessions is the reaper's view of sessions that still own a slot.
export async function listLiveLabSessions(): Promise<LabSession[]> {
  const rows = await q<Row>(
    `select ${labSessionColumns}
     from lab_sessions s
     where s.status in ('starting', 'running')
     order by s.created_at`,
  );
  return rows.map(mapLabSession);
}

// resetStaleLaunchClaims releases starting sessions whose launcher died before
// creating a machine. The next promoter or request can claim them again.
export async function resetStaleLaunchClaims(olderThanMs: number): Promise<number> {
  let olderThan = olderThanMs;
  if (!(olderThan > 0)) olderThan = 2 * 60 * 1000;
  return exec(
    `
    update lab_sessions
       set launch_claimed_at = null, updated_at = now()
     where status = 'starting' and machine_id is null and northflank_service_id is null
       and launch_claimed_at < now() - make_interval(secs => $1)`,
    [Math.trunc(olderThan / 1000)],
  );
}

// runtimeImageBySlug resolves the per-lab image override for a promoted
// session. An empty result means the caller should use FLY_LAB_IMAGE.
export async function runtimeImageBySlug(slug: string): Promise<string> {
  const row = await one<Row>(
    `select coalesce(runtime_image, '') as runtime_image from labs
      where slug = $1 and is_active`,
    [slug],
  );
  if (!row) throw new StoreError(E.notFound);
  return str(row.runtime_image);
}

// runtimeTokenRequiredBySlug reports whether sessions for this lab must carry a
// per-session access token in their public URL. Terminal wrapper labs set it so
// a copied slot URL cannot open somebody else's console.
export async function runtimeTokenRequiredBySlug(slug: string): Promise<boolean> {
  const row = await one<Row>(
    `select runtime_token_required from labs
      where slug = $1 and is_active`,
    [slug],
  );
  if (!row) throw new StoreError(E.notFound);
  return bool(row.runtime_token_required);
}

// expireStaleQueuedSessions drops queue entries that never reached a slot, so
// an abandoned tab cannot hold a queue position indefinitely.
export async function expireStaleQueuedSessions(olderThanMs: number): Promise<number> {
  let olderThan = olderThanMs;
  if (!(olderThan > 0)) olderThan = 2 * 60 * 60 * 1000;
  return exec(
    `
    update lab_sessions
       set status = 'expired', ended_at = now(), updated_at = now(), usage_recorded = true
     where status = 'queued'
       and created_at < now() - make_interval(secs => $1)`,
    [Math.trunc(olderThan / 1000)],
  );
}

// sessionFlagHash returns the proof hash for the caller's live session on a
// runnable lab. An empty string means no session is running.
export async function sessionFlagHash(labID: string, clientID: string): Promise<string> {
  const row = await one<Row>(
    `select coalesce((
        select ls.flag_sha256
        from lab_sessions ls
        join users u on u.id = ls.user_id
        where ls.lab_id = $1::uuid
          and u.client_id = $2
          and ls.status in ('starting', 'running')
          and ls.expires_at > now()
          and ls.flag_sha256 <> ''
        order by ls.created_at desc
        limit 1
      ), '') as hash`,
    [labID, clientID],
  );
  return str(row?.hash);
}

// usedSlots lists the Fly slot apps currently occupied inside a transaction.
export async function usedSlots(c: Tx): Promise<Set<string>> {
  const rows = await c.q<Row>(
    `
    select distinct slot_app
    from lab_sessions
    where status in ('starting', 'running')
      and provider = 'fly'
      and slot_app is not null
      and expires_at > now()`,
  );
  const used = new Set<string>();
  for (const row of rows) {
    used.add(str(row.slot_app));
  }
  return used;
}

export function firstFreeSlot(slots: string[], used: Set<string>): string {
  for (const slot of slots) {
    if (!used.has(slot)) return slot;
  }
  return "";
}

export function cleanSlots(slots: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of slots) {
    const slot = raw.trim();
    if (slot === "" || seen.has(slot)) continue;
    seen.add(slot);
    out.push(slot);
  }
  return out;
}

export function nullableSlot(slot: string): string | null {
  return slot === "" ? null : slot;
}
