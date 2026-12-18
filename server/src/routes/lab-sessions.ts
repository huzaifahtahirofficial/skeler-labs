// Ported from api/internal/httpapi/labsessions.go.

import crypto from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Api } from "../api.js";
import {
  NORTHFLANK_LAB_TTL_MS,
  PROVIDER_FLY,
  PROVIDER_NORTHFLANK,
  flyLabsEnabled,
  labProviderForMode,
  labStartTimeoutMs,
  paidTier,
} from "../config.js";
import { isStoreError, E } from "../errors.js";
import {
  sendJson,
  sendError,
  fail,
  pathParam,
  userFrom,
  planFor,
  requireAuth,
  slugPattern,
} from "../http.js";
import { retrySeconds } from "../limiter.js";
import { log } from "../logger.js";
import {
  applyAccess,
  runtimeImage,
  supportsSessions,
  userPremium,
  type Lab,
} from "../models.js";
import { getLab } from "../store/store.js";
import {
  claimLabSessionLaunch,
  claimNextQueuedLabSession,
  closeLabSession,
  expireStaleQueuedSessions,
  failLabSession,
  labSessionByID,
  labSessionLaunched,
  labSessionLive,
  leaseLabSession,
  listLiveLabSessions,
  markLabSessionRunning,
  monthlyLabSeconds,
  resetStaleLaunchClaims,
  resetStaleMonthlyLabUsage,
  runtimeImageBySlug,
  runtimeTokenRequiredBySlug,
  setLabSessionFlag,
  SessionAlreadyActiveError,
  type LabSession,
} from "../store/lab-sessions.js";
import {
  FlyMachineNotFoundError,
  type Machine,
  type MachineSpec,
} from "../integrations/fly.js";
import {
  NorthflankServiceNotFoundError,
  type DeploySpec,
  type Deployment,
} from "../integrations/northflank.js";
import { forceNorthflankLabs } from "./system-settings.js";

// launchExtraBudgetMs keeps the launch context alive through the public edge
// wait (up to 90s) plus a margin for bookkeeping.
const launchExtraBudgetMs = 2 * 60 * 1000;
// launchClaimMarginMs keeps a launch claim held past its own context deadline
// so the reaper or a second request never races an in-flight launch.
const launchClaimMarginMs = 60 * 1000;
// labOrphanGraceMs prevents the reaper from deleting a machine that was created
// seconds ago but whose database update has not landed yet.
const labOrphanGraceMs = 5 * 60 * 1000;
// northflankLabDescription marks services created by this API so the orphan
// sweep never touches anything else in the project.
const northflankLabDescription = "Skeler Labs disposable lab session";

// labReapActiveIntervalMs sweeps while any lab session is live. Five minutes
// keeps a lost Northflank service from billing much past its 35-minute TTL.
const labReapActiveIntervalMs = 5 * 60 * 1000;
// labReapIdleIntervalMs is the safety-net cadence with nothing running.
// Managed Postgres bills compute whenever a query wakes it, so an idle
// platform must not poll the database on a short timer.
const labReapIdleIntervalMs = 60 * 60 * 1000;
// labWorkerInitialDelayMs lets a deploy settle before the first recovery sweep.
const labWorkerInitialDelayMs = 30 * 1000;

const uuidPattern =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

interface LabSessionPayload {
  session: LabSession;
  queued: boolean;
  estimatedWaitSeconds?: number;
}

interface TimeoutHandle {
  signal: AbortSignal;
  cancel: () => void;
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// wrapError mirrors Go's fmt.Errorf("prefix: %w", err).
function wrapError(prefix: string, err: unknown): Error {
  return new Error(`${prefix}: ${errText(err)}`, { cause: err });
}

// timeoutController is the TS equivalent of context.WithTimeout over a parent
// signal. Timers are unref'd so an idle timeout never keeps the process alive.
function timeoutController(ms: number, parent?: AbortSignal): TimeoutHandle {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort(parent?.reason ?? new Error("aborted"));
  if (parent) {
    if (parent.aborted) controller.abort(parent.reason);
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new Error("timeout")), Math.max(1, ms));
  timer.unref?.();
  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onParentAbort);
    },
  };
}

// launchBudget is the hard ceiling for one provider launch.
function launchBudget(api: Api, provider: string): number {
  return labStartTimeoutMs(api.cfg, provider) + launchExtraBudgetMs;
}

// launchClaimAge is how long a session launch claim is honoured before the
// reaper or another request may take it over. It always exceeds launchBudget.
function launchClaimAge(api: Api, provider: string): number {
  return launchBudget(api, provider) + launchClaimMarginMs;
}

// maxLaunchClaimAge is the widest claim age across providers, used when
// sweeping claims without knowing which provider owns each row.
function maxLaunchClaimAge(api: Api): number {
  let age = launchClaimAge(api, PROVIDER_FLY);
  const northflankAge = launchClaimAge(api, PROVIDER_NORTHFLANK);
  if (northflankAge > age) age = northflankAge;
  return age;
}

// --------------------------------------------------------------------------
// handlers

// handleCreateLabSession leases a slot (or queues the request), generates a
// fresh proof, creates one container, waits for it to start, and returns the
// public URL. Free accounts use Fly slots; paying accounts bypass the queue and
// get a dedicated Northflank deployment when that path is configured. The raw
// flag is never returned to the client or stored in Postgres.
async function handleCreateLabSession(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to continue.");
  }
  if (user.emailVerifiedAt === undefined && user.role !== "admin") {
    return sendError(
      reply,
      403,
      "email_verification_required",
      "Verify your email before starting a lab. Use the link on your account page to resend it.",
    );
  }
  // Every account proves a phone number once before its first machine. Admins
  // are exempt so the operator can still run a lab while debugging.
  if (api.cfg.requirePhoneVerification && user.role !== "admin" && !user.phoneVerified) {
    return sendError(
      reply,
      403,
      "phone_verification_required",
      "Verify your phone number with a one-time code before starting your first machine.",
    );
  }

  const now = new Date();
  const premium = userPremium(user, now);
  const admin = user.role === "admin";
  // Event mode is a database switch read through a short-lived cache. When the
  // operator turns it on, every account launches on Northflank and the Fly queue
  // is bypassed without restarting the API.
  const forcedNorthflank = await forceNorthflankLabs(api);
  const provider = labProviderForMode(api.cfg, premium, admin, forcedNorthflank);
  if (provider === "") {
    if (paidTier(api.cfg) && !premium && !admin) {
      return sendError(
        reply,
        403,
        "upgrade_required",
        "Dedicated lab containers are part of the paid plan. Upgrade to start this lab.",
      );
    }
    return sendError(
      reply,
      503,
      "lab_hosting_unavailable",
      "Lab hosting is not configured on this deployment yet.",
    );
  }
  if (provider === PROVIDER_NORTHFLANK) {
    if (!api.northflank || !api.northflank.enabled()) {
      return sendError(
        reply,
        503,
        "lab_hosting_unavailable",
        "Paid lab hosting is not configured on this deployment yet.",
      );
    }
  } else if (!api.fly || !api.fly.enabled()) {
    return sendError(
      reply,
      503,
      "lab_hosting_unavailable",
      "Lab hosting is not configured on this deployment yet.",
    );
  }

  const allowed = api.limiter.allow("lab-session:" + user.id, 6, 10 * 60 * 1000);
  if (!allowed.allowed) {
    reply.header("Retry-After", retrySeconds(allowed.retryAfterMs));
    return sendError(
      reply,
      429,
      "rate_limited",
      "You are starting labs too quickly. Wait a moment and try again.",
    );
  }

  const slug = pathParam(req, "slug");
  if (!slugPattern.test(slug)) {
    return sendError(reply, 400, "invalid_slug", "Invalid lab slug.");
  }

  // A launch can take longer than an ordinary request. Keep the request
  // independent so a browser refresh does not abort a container that is already
  // being created, but still enforce a hard ceiling.
  const reqCtx = timeoutController(launchBudget(api, provider));
  try {
    const lab = await getLab(slug, user.clientId, admin);
    const plan = planFor(user, now);
    applyAccess(lab, now, plan, admin);
    if (!lab.access || lab.access.state !== "open") {
      return sendError(
        reply,
        403,
        "lab_locked",
        "This lab is not available on your current plan. Upgrade to continue.",
      );
    }
    if (!supportsSessions(lab)) {
      return sendError(
        reply,
        400,
        "lab_not_runnable",
        "This lab is not a disposable hosted environment.",
      );
    }

    let ttlMs = api.cfg.flyLabTtlMs;
    let region = api.cfg.flyLabRegion;
    let slots: string[] = api.cfg.flyLabSlots;
    if (provider === PROVIDER_NORTHFLANK) {
      // Northflank picks the project's region; no per-service region is set.
      ttlMs = NORTHFLANK_LAB_TTL_MS;
      region = "";
      slots = [];

      // Fair-use ceiling for the paid path. Admins are exempt so the operator
      // can always run a lab while debugging.
      if (!admin) {
        let used = 0;
        try {
          used = await monthlyLabSeconds(user.id);
        } catch (err) {
          if (!isStoreError(err, E.notFound)) {
            log.error("read monthly lab usage", { user: user.id, err: errText(err) });
            return sendError(
              reply,
              500,
              "internal_error",
              "Could not check your lab usage.",
            );
          }
        }
        if (used >= api.cfg.monthlyLabQuotaSeconds) {
          return sendError(
            reply,
            403,
            "quota_exceeded",
            `Monthly lab quota reached: ${hoursLabel(used)} of ${hoursLabel(
              api.cfg.monthlyLabQuotaSeconds,
            )} used. It resets on ${quotaResetLabel(now)}. Upgrade or wait for the reset to start another paid lab.`,
          );
        }
      }
    }

    let session: LabSession;
    try {
      session = await leaseLabSession(
        {
          userId: user.id,
          labId: lab.id ?? "",
          slug: lab.slug,
          provider,
          region,
          ttlMs,
        },
        slots,
      );
    } catch (err) {
      if (isStoreError(err, E.sessionAlreadyActive)) {
        let message =
          "You already have a live lab session. Stop that session before starting another lab.";
        if (err instanceof SessionAlreadyActiveError && err.session.labSlug !== "") {
          message = `You already have a live session for ${JSON.stringify(
            err.session.labSlug,
          )}. Stop it before starting another lab.`;
        }
        return sendError(reply, 409, "session_already_running", message);
      }
      log.error("lease lab session", {
        user: user.id,
        slug,
        provider,
        err: errText(err),
      });
      return sendError(reply, 500, "internal_error", "Could not reserve a lab slot.");
    }

    if (session.status === "starting" && !labSessionLaunched(session)) {
      // Provision in the background and answer immediately. A Northflank
      // deployment can take up to two minutes, which is longer than the
      // server's write timeout; holding the request would blank the response
      // for every user in an event room. The client polls the session row
      // until it is running. The launch claim is atomic, so a double-click or
      // a second API instance cannot create two services.
      launchSessionAsync(api, session, labImage(api, provider, lab));
    } else if (session.status === "queued") {
      wakeLabWorkers(api);
    }

    return writeLabSession(api, reply, session);
  } finally {
    reqCtx.cancel();
  }
}

// launchSessionAsync runs one provider launch outside the request lifecycle.
// The signal survives a browser refresh or a closed tab, and its deadline
// exceeds the provider start timeout plus a margin.
function launchSessionAsync(api: Api, session: LabSession, image: string): void {
  const timeoutMs = launchBudget(api, session.provider ?? "");
  const launchCtx = timeoutController(timeoutMs);
  void (async () => {
    try {
      await launchSession(api, launchCtx.signal, session, image);
    } catch (err) {
      log.error("async lab launch failed", {
        session: session.id,
        provider: session.provider,
        err: errText(err),
      });
    } finally {
      launchCtx.cancel();
    }
  })();
}

// handleGetLabSession is the polling endpoint for the frontend. It also lets a
// queued request discover that its slot was promoted.
async function handleGetLabSession(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to continue.");
  }
  const id = pathParam(req, "id");
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid session id.");
  }

  let session: LabSession;
  try {
    session = await labSessionByID(id, user.id);
  } catch (err) {
    return fail(reply, err);
  }
  // The reaper sweeps every five minutes, so a poller can still read a
  // running row past its TTL. End it here instead of handing out a URL to a
  // container that is already due for teardown.
  if (labSessionLive(session) && !(session.expiresAt.getTime() > Date.now())) {
    session.status = "expired";
    session.url = undefined;
    const cleanup = timeoutController(20 * 1000);
    try {
      await destroySession(api, cleanup.signal, session);
      try {
        await closeLabSession(session.id, "expired");
        wakeLabWorkers(api);
      } catch (err) {
        log.error("close expired lab session", { session: session.id, err: errText(err) });
      }
    } catch (err) {
      log.error("expire lab session", {
        session: session.id,
        provider: session.provider,
        err: errText(err),
      });
    } finally {
      cleanup.cancel();
    }
  }
  return writeLabSession(api, reply, session);
}

// handleStopLabSession destroys the container and releases the slot
// immediately. It is idempotent so the frontend can call it when the user
// closes the lab.
async function handleStopLabSession(
  req: FastifyRequest,
  reply: FastifyReply,
  api: Api,
): Promise<FastifyReply> {
  const user = userFrom(req);
  if (!user) {
    return sendError(reply, 401, "unauthorized", "Sign in to continue.");
  }
  const id = pathParam(req, "id");
  if (!uuidPattern.test(id)) {
    return sendError(reply, 400, "invalid_id", "Invalid session id.");
  }

  const stopCtx = timeoutController(25 * 1000);
  try {
    let session: LabSession;
    try {
      session = await labSessionByID(id, user.id);
    } catch (err) {
      return fail(reply, err);
    }
    if (!labSessionLive(session)) {
      session.url = undefined;
      const payload: LabSessionPayload = { session, queued: false };
      return sendJson(reply, 200, payload);
    }

    try {
      await destroySession(api, stopCtx.signal, session);
    } catch (err) {
      log.error("stop lab session", {
        session: session.id,
        provider: session.provider,
        err: errText(err),
      });
      return sendError(
        reply,
        502,
        "lab_stop_failed",
        "Could not stop the lab environment. It will still expire automatically.",
      );
    }
    try {
      await closeLabSession(session.id, "stopped");
    } catch (err) {
      log.error("close lab session", { session: session.id, err: errText(err) });
      return sendError(reply, 500, "internal_error", "Could not close the lab session.");
    }
    session.status = "stopped";
    session.url = undefined;
    wakeLabWorkers(api);
    const payload: LabSessionPayload = { session, queued: false };
    return sendJson(reply, 200, payload);
  } finally {
    stopCtx.cancel();
  }
}

function writeLabSession(api: Api, reply: FastifyReply, session: LabSession): FastifyReply {
  // A terminal session's slot URL points at whatever machine occupies that
  // slot next, so never hand it back once the session is over.
  if (!labSessionLive(session)) {
    session.url = undefined;
  }
  let status = 200;
  const payload: LabSessionPayload = { session, queued: false };
  switch (session.status) {
    case "queued":
      status = 202;
      payload.queued = true;
      payload.estimatedWaitSeconds = queueEstimate(
        session.queuePosition,
        api.cfg.flyQueueEstimateMs,
      );
      break;
    case "starting":
      status = 202;
      payload.estimatedWaitSeconds = Math.trunc(
        labStartTimeoutMs(api.cfg, session.provider ?? "") / 1000,
      );
      break;
    case "failed":
      // A failed session is terminal, not a transport error. Polling clients
      // need the session row so they can show the reason and offer a retry.
      status = 200;
      break;
  }
  return sendJson(reply, status, payload);
}

// hoursLabel renders a duration in seconds as whole or one-decimal hours for
// the quota message.
function hoursLabel(seconds: number): string {
  if (seconds % 3600 === 0) {
    return `${Math.trunc(seconds / 3600)} hours`;
  }
  return `${(seconds / 3600).toFixed(1)} hours`;
}

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

// quotaResetLabel is the first day of the next calendar month, when the fair-use
// counter starts over. Mirrors Go's "2 Jan 2006" layout.
function quotaResetLabel(now: Date): string {
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return `${reset.getUTCDate()} ${MONTH_ABBR[reset.getUTCMonth()]} ${reset.getUTCFullYear()}`;
}

// --------------------------------------------------------------------------
// launch

// launchSession dispatches to the provider recorded on the leased row. The
// provider never comes from the request, so a client cannot choose where a
// container runs.
async function launchSession(
  api: Api,
  signal: AbortSignal,
  session: LabSession,
  image: string,
): Promise<LabSession> {
  if (session.provider === PROVIDER_NORTHFLANK) {
    return launchNorthflankLabSession(api, signal, session, image);
  }
  return launchFlyLabSession(api, signal, session, image);
}

// labImage resolves the container image for a provider. A lab-specific runtime
// image is honoured on Fly as-is. Northflank needs a publicly pullable image, so
// a Fly-registry override is ignored in favour of NORTHFLANK_LAB_IMAGE.
function labImage(api: Api, provider: string, lab: Lab): string {
  const image = runtimeImage(lab);
  if (provider === PROVIDER_NORTHFLANK) {
    if (image !== "" && !image.startsWith("registry.fly.io/")) {
      return image;
    }
    return api.cfg.northflankLabImage;
  }
  if (image !== "") {
    return image;
  }
  return api.cfg.flyLabImage;
}

// launchFlyLabSession is the only place a Fly machine is created. The launch
// claim is an atomic UPDATE, so a double-click, the queue promoter, and a second
// API instance cannot all launch the same session.
async function launchFlyLabSession(
  api: Api,
  signal: AbortSignal,
  session: LabSession,
  image: string,
): Promise<LabSession> {
  if (session.provider !== undefined && session.provider !== "" && session.provider !== PROVIDER_FLY) {
    throw new Error("fly launcher received a non-fly session");
  }
  if (session._machineId !== "") {
    return session;
  }
  const claimed = await claimLabSessionLaunch(
    session.id,
    launchClaimAge(api, session.provider ?? ""),
  );
  if (!claimed) {
    // Someone else owns the launch. Return the freshest state rather than
    // creating a duplicate machine.
    return labSessionByID(session.id, session._userId);
  }

  let img = image;
  if (img === "") img = api.cfg.flyLabImage;
  let accessToken: string;
  try {
    accessToken = await sessionAccessToken(api, claimed);
  } catch (err) {
    await failLaunch(api, claimed, "could not prepare the session access token");
    throw err;
  }
  // The slot is reserved in Postgres before this point, so any machine still
  // running in the app is stale: a failed create whose response was lost, or a
  // machine whose database update never landed. Removing it first prevents
  // two live machines behind the same slot URL from serving different flags.
  try {
    await clearSlot(api, signal, claimed._slotApp);
  } catch (err) {
    await failLaunch(api, claimed, "could not clear the lab slot");
    throw err;
  }

  const { raw: rawFlag, hash: flagHash } = newLabFlag(claimed.labSlug);
  try {
    await setLabSessionFlag(claimed.id, flagHash);
  } catch (err) {
    await failLaunch(api, claimed, "could not store the session flag");
    throw err;
  }

  const spec: MachineSpec = {
    app: claimed._slotApp,
    name: machineName(claimed.id),
    region: claimed.region ?? "",
    image: img,
    memoryMb: api.cfg.flyLabMemoryMb,
    cpus: api.cfg.flyLabCpus,
    internalPort: 8080,
    ttlMs: api.cfg.flyLabTtlMs,
    env: labEnvironment(rawFlag, accessToken, claimed, api.cfg.flyLabTtlMs),
  };

  let machine: Machine;
  try {
    machine = await api.fly.createMachine(spec, { signal });
  } catch (err) {
    await failLaunch(api, claimed, "machine create failed");
    throw wrapError("create machine", err);
  }
  if (machine.id === "") {
    await failLaunch(api, claimed, "machine create returned no id");
    throw new Error("fly returned an empty machine id");
  }

  try {
    machine = await api.fly.waitForState(
      claimed._slotApp,
      machine.id,
      "started",
      api.cfg.flyStartTimeoutMs,
      { signal },
    );
  } catch (err) {
    // Never leave a half-started machine billing or occupying the slot.
    await destroyFlyMachine(api, claimed._slotApp, machine.id);
    await failLaunch(api, claimed, "machine did not reach started");
    throw wrapError("wait for machine", err);
  }

  const publicURL = sessionURL(slotURL(claimed._slotApp), claimed, accessToken);
  let running: LabSession;
  try {
    running = await markLabSessionRunning(
      claimed.id,
      {
        provider: PROVIDER_FLY,
        machineId: machine.id,
        serviceId: "",
        projectId: "",
        publicUrl: publicURL,
      },
      api.cfg.flyLabTtlMs,
    );
  } catch (err) {
    await destroyFlyMachine(api, claimed._slotApp, machine.id);
    await failLaunch(api, claimed, "could not record the running machine");
    throw err;
  }

  log.info("lab session started", {
    session: running.id,
    user: running._userId,
    slug: running.labSlug,
    provider: running.provider,
    slot: running._slotApp,
    machine: running._machineId,
  });
  return running;
}

// launchNorthflankLabSession creates one dedicated deployment service for a
// paying account. The Fly queue is not involved: the service is provisioned
// immediately and the account's session TTL starts once it is reachable.
async function launchNorthflankLabSession(
  api: Api,
  signal: AbortSignal,
  session: LabSession,
  image: string,
): Promise<LabSession> {
  if (session.provider !== PROVIDER_NORTHFLANK) {
    throw new Error("northflank launcher received a non-northflank session");
  }
  if (session._northflankServiceId !== "") {
    return session;
  }
  const claimed = await claimLabSessionLaunch(session.id, launchClaimAge(api, session.provider));
  if (!claimed) {
    return labSessionByID(session.id, session._userId);
  }

  let img = image;
  if (img === "") img = api.cfg.northflankLabImage;

  let accessToken: string;
  try {
    accessToken = await sessionAccessToken(api, claimed);
  } catch (err) {
    await failLaunch(api, claimed, "could not prepare the session access token");
    throw err;
  }

  const { raw: rawFlag, hash: flagHash } = newLabFlag(claimed.labSlug);
  try {
    await setLabSessionFlag(claimed.id, flagHash);
  } catch (err) {
    await failLaunch(api, claimed, "could not store the session flag");
    throw err;
  }

  const spec: DeploySpec = {
    name: northflankServiceName(claimed.id),
    description: northflankLabDescription,
    image: img,
    plan: api.cfg.northflankDeploymentPlan,
    instances: api.cfg.northflankLabInstances,
    internalPort: 8080,
    portName: "web",
    ttlMs: NORTHFLANK_LAB_TTL_MS,
    env: labEnvironment(rawFlag, accessToken, claimed, NORTHFLANK_LAB_TTL_MS),
    healthPath: readinessPathFor(accessToken),
  };

  let deployment: Deployment;
  try {
    deployment = await api.northflank.createDeployment(spec, { signal });
  } catch (err) {
    await failLaunch(api, claimed, "northflank create failed");
    throw wrapError("create northflank deployment", err);
  }
  if (deployment.id === "") {
    await failLaunch(api, claimed, "northflank create returned no id");
    throw new Error("northflank returned an empty service id");
  }

  let ready: Deployment;
  try {
    ready = await api.northflank.waitForDeployment(
      api.cfg.northflankProjectId,
      deployment.id,
      api.cfg.northflankStartTimeoutMs,
      { signal },
    );
  } catch (err) {
    await destroyNorthflankService(api, api.cfg.northflankProjectId, deployment.id);
    await failLaunch(api, claimed, "northflank deployment did not become ready");
    throw wrapError("wait for northflank deployment", err);
  }
  const readyURL = ready.url ?? "";
  if (readyURL === "") {
    await destroyNorthflankService(api, api.cfg.northflankProjectId, deployment.id);
    await failLaunch(api, claimed, "northflank deployment returned no public url");
    throw new Error("northflank returned an empty public url");
  }
  // The internal readiness probe passes before the public edge hostname
  // resolves. Publishing the URL at that point is what showed browsers a
  // "DNS cannot be reached" error, so wait for the edge to answer.
  try {
    await api.northflank.waitForPublicUrl(readyURL, { signal });
  } catch (err) {
    await destroyNorthflankService(api, api.cfg.northflankProjectId, deployment.id);
    await failLaunch(api, claimed, "northflank public url did not become reachable");
    throw wrapError("wait for northflank public url", err);
  }
  let serviceID = ready.id;
  if (serviceID === "") serviceID = deployment.id;

  let running: LabSession;
  try {
    running = await markLabSessionRunning(
      claimed.id,
      {
        provider: PROVIDER_NORTHFLANK,
        machineId: "",
        serviceId: serviceID,
        projectId: api.cfg.northflankProjectId,
        publicUrl: sessionURL(readyURL, claimed, accessToken),
      },
      NORTHFLANK_LAB_TTL_MS,
    );
  } catch (err) {
    await destroyNorthflankService(api, api.cfg.northflankProjectId, serviceID);
    await failLaunch(api, claimed, "could not record the northflank deployment");
    throw err;
  }

  log.info("lab session started", {
    session: running.id,
    user: running._userId,
    slug: running.labSlug,
    provider: running.provider,
    service: running._northflankServiceId,
  });
  return running;
}

// clearSlot removes machines left behind by a previous failed launch. The slot
// lease is exclusive at this point, so anything still in the app is orphaned.
// Failing closed is intentional: creating a second machine in a slot that
// still has one would let the Fly proxy mix two sessions behind one URL.
async function clearSlot(api: Api, signal: AbortSignal, app: string): Promise<void> {
  let machines: Machine[];
  try {
    machines = await api.fly.listMachines(app, { signal });
  } catch (err) {
    throw wrapError("list slot machines", err);
  }
  for (const machine of machines) {
    if (machine.id === "") continue;
    try {
      await api.fly.destroyMachine(app, machine.id, { signal });
    } catch (err) {
      if (!(err instanceof FlyMachineNotFoundError)) {
        throw wrapError(`destroy stale machine ${machine.id}`, err);
      }
    }
    log.warn("removed stale slot machine", { app, machine: machine.id });
  }
}

async function failLaunch(api: Api, session: LabSession, reason: string): Promise<void> {
  try {
    await failLabSession(session.id, reason);
  } catch (err) {
    log.error("mark lab launch failed", { session: session.id, err: errText(err) });
    return;
  }
  wakeLabWorkers(api);
}

// wakeLabWorkers nudges the background worker without blocking.
function wakeLabWorkers(api: Api): void {
  api.labWake?.notify();
}

// --------------------------------------------------------------------------
// workers

type WakeOutcome = "wake" | "timeout" | "abort";

async function waitForLabWake(
  api: Api,
  waitMs: number,
  aborted: Promise<WakeOutcome>,
): Promise<WakeOutcome> {
  const wake = api.labWake;
  if (!wake) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<WakeOutcome>((resolve) => {
      timer = setTimeout(() => resolve("timeout"), Math.max(0, waitMs));
    });
    const outcome = await Promise.race([timeout, aborted]);
    if (timer !== undefined) clearTimeout(timer);
    return outcome;
  }
  const outcome = await Promise.race([
    wake.wait(Math.max(0, waitMs)).then((): WakeOutcome => "wake"),
    aborted,
  ]);
  if (outcome === "abort") {
    // Release the abandoned waiter so its timer does not outlive the worker.
    wake.notify();
  }
  return outcome;
}

// runLabWorkers mirrors Go's (*API).runLabWorkers loop: an initial recovery
// sweep after a deploy, queue promotion on every wake, and a periodic reap on
// the active or idle cadence depending on whether any session is live.
export async function runLabWorkers(api: Api, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;

  let closed = false;
  let resolveAbort: () => void = () => {};
  const aborted = new Promise<WakeOutcome>((resolve) => {
    resolveAbort = () => resolve("abort");
  });
  const onAbort = () => {
    closed = true;
    resolveAbort();
  };
  signal.addEventListener("abort", onAbort, { once: true });

  let live = false;
  let initialized = false;
  let initialAt: number | null = Date.now() + labWorkerInitialDelayMs;
  let reapAt = Date.now() + labReapIdleIntervalMs;

  const schedule = (isLive: boolean): void => {
    live = isLive;
    reapAt = Date.now() + (live ? labReapActiveIntervalMs : labReapIdleIntervalMs);
  };

  try {
    while (!closed) {
      const now = Date.now();
      const due = initialAt !== null && initialAt < reapAt ? initialAt : reapAt;
      if (now >= due) {
        if (initialAt !== null && now >= initialAt) {
          initialAt = null;
          initialized = true;
        }
        // A sweep probes every live session's provider resource, so it runs
        // before promotion and decides the next cadence.
        const remaining = await reapLabs(api, signal);
        const promoted = await promoteQueuedLabs(api, signal);
        schedule(remaining || promoted);
        continue;
      }

      const outcome = await waitForLabWake(api, due - now, aborted);
      if (closed) return;
      if (outcome === "wake" && Date.now() < due) {
        await promoteQueuedLabs(api, signal);
        // A session created while idle needs the active sweep cadence so its
        // expiry is still noticed if no browser is polling.
        if (initialized && !live) schedule(true);
      }
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

// promoteQueuedLabs fills free Fly slots from the queue. Northflank sessions
// never queue, so this loop is intentionally Fly-only. It runs in every API
// instance; the advisory lock in the store makes the operation single-writer.
async function promoteQueuedLabs(api: Api, signal: AbortSignal): Promise<boolean> {
  if (!flyLabsEnabled(api.cfg) || !api.fly || !api.fly.enabled()) {
    return false;
  }
  let promoted = false;
  for (let i = 0; i < api.cfg.flyLabSlots.length; i++) {
    let session: LabSession | null;
    try {
      session = await claimNextQueuedLabSession(api.cfg.flyLabSlots, api.cfg.flyLabTtlMs);
    } catch (err) {
      log.error("promote queued lab", { err: errText(err) });
      return promoted;
    }
    if (!session) return promoted;
    promoted = true;

    let image = "";
    try {
      image = await runtimeImageBySlug(session.labSlug);
    } catch (err) {
      if (!isStoreError(err, E.notFound)) {
        log.error("promoted lab image lookup", { session: session.id, err: errText(err) });
        await failLaunch(api, session, "could not load the lab image");
        continue;
      }
    }
    if (image === "") image = api.cfg.flyLabImage;

    const launchCtx = timeoutController(api.cfg.flyStartTimeoutMs + 30 * 1000, signal);
    try {
      await launchFlyLabSession(api, launchCtx.signal, session, image);
    } catch (err) {
      log.error("promoted lab launch failed", { session: session.id, err: errText(err) });
    } finally {
      launchCtx.cancel();
    }
  }
  return promoted;
}

// reapLabs is the safety net for crashes, lost API responses, and containers
// that outlive their database row. Fly machines are matched against their slot
// app; Northflank services are checked by service ID. Both providers also set a
// hard expiry, so a lost database row cannot run forever.
//
// It reports whether any lab session is still live so the worker can return to
// its slow idle cadence once the last session is gone.
async function reapLabs(api: Api, signal: AbortSignal): Promise<boolean> {
  // A sweep probes every live session's provider resource. Bound the whole
  // pass so a slow provider cannot hold the ticker past its next run.
  const sweep = timeoutController(4 * 60 * 1000, signal);
  try {
    // Monthly reset job: accounts that never sign in still get a fresh
    // fair-use allowance on the first sweep of a new calendar month.
    try {
      const reset = await resetStaleMonthlyLabUsage();
      if (reset > 0) {
        log.info("reset monthly lab usage", { accounts: reset });
      }
    } catch (err) {
      log.error("reaper reset monthly lab usage", { err: errText(err) });
    }

    const flyOn = Boolean(api.fly) && api.fly.enabled();
    const northflankOn = Boolean(api.northflank) && api.northflank.enabled();
    if (!flyOn && !northflankOn) {
      return false;
    }

    let sessions: LabSession[];
    try {
      sessions = await listLiveLabSessions();
    } catch (err) {
      log.error("reaper list sessions", { err: errText(err) });
      return true;
    }
    const now = new Date();

    for (const session of sessions) {
      if (session.expiresAt.getTime() < now.getTime()) {
        try {
          await destroySession(api, sweep.signal, session);
        } catch (err) {
          log.error("reaper destroy expired", {
            session: session.id,
            provider: session.provider,
            err: errText(err),
          });
          continue;
        }
        try {
          await closeLabSession(session.id, "expired");
        } catch (err) {
          log.error("reaper close expired", { session: session.id, err: errText(err) });
        }
        continue;
      }
      if (
        session.status === "starting" &&
        !labSessionLaunched(session) &&
        session._launchClaimedAt !== undefined &&
        now.getTime() - session._launchClaimedAt.getTime() >
          launchClaimAge(api, session.provider ?? "")
      ) {
        try {
          await failLabSession(session.id, "launch timed out");
        } catch (err) {
          log.error("reaper fail stalled launch", { session: session.id, err: errText(err) });
        }
      }
    }

    try {
      await resetStaleLaunchClaims(maxLaunchClaimAge(api));
    } catch (err) {
      log.error("reaper reset launch claims", { err: errText(err) });
    }
    try {
      await expireStaleQueuedSessions(2 * 60 * 60 * 1000);
    } catch (err) {
      log.error("reaper expire queued sessions", { err: errText(err) });
    }

    // Refresh after the database expiries above. Only successful API reads are
    // allowed to declare a machine missing.
    try {
      sessions = await listLiveLabSessions();
    } catch (err) {
      log.error("reaper reload sessions", { err: errText(err) });
      return true;
    }

    if (flyOn) {
      await reapFlyMachines(api, sweep.signal, sessions, now);
    }
    if (northflankOn) {
      await reapNorthflankServices(api, sweep.signal, sessions);
    }
    return sessions.length > 0;
  } finally {
    sweep.cancel();
  }
}

async function reapFlyMachines(
  api: Api,
  signal: AbortSignal,
  sessions: LabSession[],
  now: Date,
): Promise<void> {
  const activeMachines = new Map<string, string>();
  for (const session of sessions) {
    if (session.provider === PROVIDER_NORTHFLANK || session._machineId === "") continue;
    activeMachines.set(session._machineId, session._slotApp);
  }

  const seen = new Set<string>();
  const listed = new Set<string>();
  for (const app of api.cfg.flyLabSlots) {
    let machines: Machine[];
    try {
      machines = await api.fly.listMachines(app, { signal });
    } catch (err) {
      log.error("reaper list machines", { app, err: errText(err) });
      continue;
    }
    listed.add(app);
    for (const machine of machines) {
      if (machine.id === "") continue;
      seen.add(machine.id);
      const created = machine.createdAt.getTime();
      const age = created <= 0 ? 0 : now.getTime() - created;

      if (age > api.cfg.flyLabTtlMs) {
        try {
          await api.fly.destroyMachine(app, machine.id, { signal });
          log.warn("reaper destroyed old machine", {
            app,
            machine: machine.id,
            age: goDuration(age),
          });
        } catch (err) {
          if (err instanceof FlyMachineNotFoundError) {
            log.warn("reaper destroyed old machine", {
              app,
              machine: machine.id,
              age: goDuration(age),
            });
          } else {
            log.error("reaper destroy old machine", {
              app,
              machine: machine.id,
              err: errText(err),
            });
          }
        }
        continue;
      }
      if (!activeMachines.has(machine.id) && age > labOrphanGraceMs) {
        try {
          await api.fly.destroyMachine(app, machine.id, { signal });
          log.warn("reaper destroyed orphan machine", { app, machine: machine.id });
        } catch (err) {
          if (err instanceof FlyMachineNotFoundError) {
            log.warn("reaper destroyed orphan machine", { app, machine: machine.id });
          } else {
            log.error("reaper destroy orphan", {
              app,
              machine: machine.id,
              err: errText(err),
            });
          }
        }
      }
    }
  }

  // A machine that auto_destroy removed is already gone. Close the database
  // row so the slot can be leased again.
  for (const session of sessions) {
    if (session.provider === PROVIDER_NORTHFLANK || session._machineId === "") continue;
    if (listed.has(session._slotApp) && !seen.has(session._machineId)) {
      try {
        await closeLabSession(session.id, "expired");
      } catch (err) {
        log.error("reaper close missing machine", { session: session.id, err: errText(err) });
      }
    }
  }
}

async function reapNorthflankServices(
  api: Api,
  signal: AbortSignal,
  sessions: LabSession[],
): Promise<void> {
  const activeNames = new Set<string>();
  const activeIDs = new Set<string>();
  const sessionByServiceID = new Map<string, LabSession>();
  const sessionByName = new Map<string, LabSession>();
  for (const session of sessions) {
    if (session.provider !== PROVIDER_NORTHFLANK) continue;
    // The service may not have a recorded ID yet while it is starting, so
    // remember the deterministic name as well. That keeps the orphan sweep
    // from deleting a deployment in the middle of its launch.
    const name = northflankServiceName(session.id);
    activeNames.add(name);
    sessionByName.set(name, session);
    if (session._northflankServiceId !== "") {
      activeIDs.add(session._northflankServiceId);
      sessionByServiceID.set(session._northflankServiceId, session);
    }
  }

  // Probe each recorded service in parallel. During an event there can be
  // dozens; a sequential loop would let one slow API call stall the sweep.
  const probeWorkers = 8;
  const candidates = sessions.filter(
    (s) => s.provider === PROVIDER_NORTHFLANK && s._northflankServiceId !== "",
  );
  let nextProbe = 0;
  const runProbeWorker = async (): Promise<void> => {
    for (;;) {
      const index = nextProbe++;
      if (index >= candidates.length) return;
      const session = candidates[index];
      const probeCtx = timeoutController(20 * 1000, signal);
      try {
        await api.northflank.getDeployment(
          session._northflankProjectId,
          session._northflankServiceId,
          { signal: probeCtx.signal },
        );
      } catch (err) {
        if (err instanceof NorthflankServiceNotFoundError) {
          try {
            await closeLabSession(session.id, "expired");
          } catch (closeErr) {
            log.error("reaper close missing northflank service", {
              session: session.id,
              err: errText(closeErr),
            });
          }
        } else {
          log.error("reaper get northflank service", {
            session: session.id,
            err: errText(err),
          });
        }
      } finally {
        probeCtx.cancel();
      }
    }
  };
  const workers: Promise<void>[] = [];
  for (let w = 0; w < Math.min(probeWorkers, candidates.length); w++) {
    workers.push(runProbeWorker());
  }
  await Promise.all(workers);

  // Northflank services deleted by a crash between create and the database
  // update have no session ID to check. List the project and remove only
  // services this API created. The description is a fixed marker; anything
  // else in the project is left alone.
  let services: Deployment[];
  try {
    services = await api.northflank.listDeployments("", { signal });
  } catch (err) {
    log.error("reaper list northflank services", { err: errText(err) });
    return;
  }
  const now = new Date();
  let activeCount = 0;
  for (const service of services) {
    if ((service.description ?? "") !== northflankLabDescription) {
      continue;
    }
    const active =
      activeIDs.has(service.id) ||
      activeNames.has(service.name) ||
      activeNames.has(service.id);
    const createdAt = service.createdAt;
    const hasAge = createdAt !== undefined && createdAt.getTime() > 0;
    const age = hasAge ? now.getTime() - (createdAt as Date).getTime() : 0;

    // Hard TTL backstop. The provider expiry normally removes a service at
    // 35 minutes; this closes the database row too if anything slipped
    // through, so a dead URL is never left in the running state.
    if (active && hasAge && age > NORTHFLANK_LAB_TTL_MS) {
      try {
        await api.northflank.deleteDeployment("", service.id, { signal });
      } catch (err) {
        if (!(err instanceof NorthflankServiceNotFoundError)) {
          log.error("reaper destroy expired northflank service", {
            service: service.id,
            err: errText(err),
          });
          continue;
        }
      }
      const session =
        sessionByServiceID.get(service.id) ?? sessionByName.get(service.name);
      if (session) {
        try {
          await closeLabSession(session.id, "expired");
        } catch (err) {
          log.error("reaper close expired northflank session", {
            session: session.id,
            err: errText(err),
          });
        }
      }
      log.warn("reaper destroyed expired northflank service", {
        service: service.id,
        name: service.name,
        age: goDuration(Math.round(age / 1000) * 1000),
      });
      continue;
    }
    if (active) {
      activeCount++;
      continue;
    }
    // A service created seconds ago may still be waiting for its database
    // update. Leave it for the next sweep.
    if (hasAge && age < labOrphanGraceMs) {
      continue;
    }
    try {
      await api.northflank.deleteDeployment("", service.id, { signal });
    } catch (err) {
      if (!(err instanceof NorthflankServiceNotFoundError)) {
        log.error("reaper destroy orphan northflank service", {
          service: service.id,
          name: service.name,
          err: errText(err),
        });
        continue;
      }
    }
    log.warn("reaper destroyed orphan northflank service", {
      service: service.id,
      name: service.name,
    });
  }
  log.info("reaper northflank sweep", { active: activeCount, listed: services.length });
}

// destroySession tears down the provider resource for one session. It is
// idempotent: an already-gone container is success.
async function destroySession(
  api: Api,
  signal: AbortSignal,
  session: LabSession,
): Promise<void> {
  if (session.provider === PROVIDER_NORTHFLANK) {
    if (session._northflankServiceId === "") {
      return;
    }
    if (!api.northflank || !api.northflank.enabled()) {
      throw new Error("northflank is not configured");
    }
    try {
      await api.northflank.deleteDeployment(
        session._northflankProjectId,
        session._northflankServiceId,
        { signal },
      );
    } catch (err) {
      if (err instanceof NorthflankServiceNotFoundError) return;
      throw err;
    }
    return;
  }

  if (session._machineId === "") {
    return;
  }
  if (!api.fly || !api.fly.enabled()) {
    throw new Error("fly is not configured");
  }
  try {
    await api.fly.destroyMachine(session._slotApp, session._machineId, { signal });
  } catch (err) {
    if (err instanceof FlyMachineNotFoundError) return;
    throw err;
  }
}

async function destroyFlyMachine(api: Api, app: string, machineID: string): Promise<void> {
  if (!api.fly || !api.fly.enabled() || machineID === "") {
    return;
  }
  try {
    await api.fly.destroyMachine(app, machineID);
  } catch (err) {
    if (!(err instanceof FlyMachineNotFoundError)) {
      log.error("cleanup fly machine", { app, machine: machineID, err: errText(err) });
    }
  }
}

async function destroyNorthflankService(
  api: Api,
  projectID: string,
  serviceID: string,
): Promise<void> {
  if (!api.northflank || !api.northflank.enabled() || serviceID === "") {
    return;
  }
  try {
    await api.northflank.deleteDeployment(projectID, serviceID);
  } catch (err) {
    if (!(err instanceof NorthflankServiceNotFoundError)) {
      log.error("cleanup northflank service", { service: serviceID, err: errText(err) });
    }
  }
}

// --------------------------------------------------------------------------
// environment, URLs and flags

function labEnvironment(
  rawFlag: string,
  accessToken: string,
  session: LabSession,
  ttlMs: number,
): Record<string, string> {
  const env: Record<string, string> = {
    LAB_FLAG: rawFlag,
    LAB_TTL_SECONDS: String(Math.trunc(ttlMs / 1000)),
    LAB_SESSION: session.id,
    LAB_USER: session._userId,
    LAB_SLUG: session.labSlug,
  };
  if (accessToken !== "") {
    env.LAB_TOKEN = accessToken;
  }
  return env;
}

// sessionAccessToken returns the per-session URL token for terminal wrapper
// labs. The empty string means the lab is an ordinary HTTP lab with no gate.
async function sessionAccessToken(api: Api, session: LabSession): Promise<string> {
  let required: boolean;
  try {
    required = await runtimeTokenRequiredBySlug(session.labSlug);
  } catch (err) {
    throw wrapError("access token requirement", err);
  }
  if (!required) return "";
  return newLabAccessToken();
}

// newLabAccessToken returns a 32-character hex token. It is handed to the
// container as LAB_TOKEN and appended to the public URL; only the container
// and the operator's own session URL ever see it.
function newLabAccessToken(): string {
  return crypto.randomBytes(16).toString("hex");
}

function sortedQuery(params: URLSearchParams): string {
  const entries = Array.from(params.entries()).sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
  );
  return new URLSearchParams(entries).toString();
}

// addQueryParams stamps query parameters the way Go's url.Values.Encode does:
// keys sorted, empty path preserved (Node's URL always renders "/").
function addQueryParams(rawURL: string, updates: Record<string, string>): string {
  let parsed: URL;
  try {
    parsed = new URL(rawURL);
  } catch {
    return rawURL;
  }
  const noPath = !/^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*\//.test(rawURL);
  for (const [key, value] of Object.entries(updates)) {
    parsed.searchParams.set(key, value);
  }
  let out = parsed.toString();
  const queryIndex = out.indexOf("?");
  if (queryIndex >= 0) {
    const hashIndex = out.indexOf("#");
    const end = hashIndex > queryIndex ? hashIndex : out.length;
    out = out.slice(0, queryIndex) + "?" + sortedQuery(parsed.searchParams) + out.slice(end);
  }
  if (noPath) {
    out = out.replace(/^([A-Za-z][A-Za-z0-9+.-]*:\/\/[^/?#]*)\/([?#]|$)/, "$1$2");
  }
  return out;
}

// withAccessToken appends the wrapper token to a lab URL. The image's gate
// rejects any request that does not carry it.
function withAccessToken(rawURL: string, token: string): string {
  if (token === "") {
    return rawURL;
  }
  return addQueryParams(rawURL, { token });
}

// sessionURL stamps a lab URL with the session and lab identity. Every free
// session in a slot shares one hostname, so without this an old tab, bookmark
// or cached URL can reopen whichever lab ran there before. The lab images
// ignore the extra query parameters.
function sessionURL(rawURL: string, session: LabSession, token: string): string {
  const withToken = withAccessToken(rawURL, token);
  return addQueryParams(withToken, { lab: session.labSlug, session: session.id });
}

// readinessPathFor picks the Northflank probe path. A wrapper lab answers 403
// on "/" without the session token, so the probe must use the open /healthz
// route or the deployment never reports ready.
function readinessPathFor(accessToken: string): string {
  if (accessToken === "") {
    return "";
  }
  return "/healthz";
}

function newLabFlag(slug: string): { raw: string; hash: string } {
  // crypto/rand failure means the process cannot make safe per-session
  // secrets. randomBytes throws rather than reusing a predictable flag.
  const buf = crypto.randomBytes(12);
  const flag = `SKLER{${labFlagPrefix(slug)}_${buf.toString("hex")}}`;
  const hash = crypto.createHash("sha256").update(flag).digest("hex");
  return { raw: flag, hash };
}

// labFlagPrefix turns a slug into a short fragment so a leaked flag points at
// the lab it came from. Generated flags only allow letters, digits, braces,
// underscores and hyphens; dropping the slug's hyphens keeps the prefix tidy.
function labFlagPrefix(slug: string): string {
  let prefix = "";
  for (const ch of slug.toLowerCase()) {
    if ((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9")) {
      prefix += ch;
    }
  }
  if (prefix === "") {
    prefix = "lab";
  }
  if (prefix.length > 12) {
    prefix = prefix.slice(0, 12);
  }
  return prefix;
}

function machineName(sessionID: string): string {
  let clean = sessionID.split("-").join("");
  if (clean.length > 12) {
    clean = clean.slice(0, 12);
  }
  return "lab-" + clean;
}

// northflankServiceName satisfies Northflank's service-name rules and stays
// short enough to read in the dashboard.
function northflankServiceName(sessionID: string): string {
  return machineName(sessionID);
}

function slotURL(app: string): string {
  return "https://" + app.trim() + ".fly.dev";
}

function queueEstimate(position: number, perSessionMs: number): number {
  if (position <= 0) {
    return 0;
  }
  let perSession = perSessionMs;
  if (!(perSession > 0)) {
    perSession = 5 * 60 * 1000;
  }
  return Math.trunc((position * perSession) / 1000);
}

// goDuration renders milliseconds the way Go's time.Duration.String does for
// the values used in reaper logs.
function goDuration(ms: number): string {
  if (ms === 0) return "0s";
  const neg = ms < 0;
  let rest = Math.abs(ms);
  const hours = Math.floor(rest / 3_600_000);
  rest -= hours * 3_600_000;
  const minutes = Math.floor(rest / 60_000);
  rest -= minutes * 60_000;
  const formatSeconds = (value: number): string => {
    const sec = value / 1000;
    if (Number.isInteger(sec)) return `${sec}s`;
    const text = sec.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
    return `${text}s`;
  };
  let out = "";
  if (hours > 0) {
    out += `${hours}h${minutes}m${formatSeconds(rest)}`;
  } else if (minutes > 0) {
    out += `${minutes}m${formatSeconds(rest)}`;
  } else if (rest >= 1000) {
    out += formatSeconds(rest);
  } else {
    out += `${rest}ms`;
  }
  return (neg ? "-" : "") + out;
}

// --------------------------------------------------------------------------
// routes

export function registerLabSessionRoutes(app: FastifyInstance, api: Api): void {
  app.post(
    "/api/labs/:slug/session",
    { preHandler: requireAuth },
    async (req, reply) => handleCreateLabSession(req, reply, api),
  );
  app.get(
    "/api/lab-sessions/:id",
    { preHandler: requireAuth },
    async (req, reply) => handleGetLabSession(req, reply, api),
  );
  app.delete(
    "/api/lab-sessions/:id",
    { preHandler: requireAuth },
    async (req, reply) => handleStopLabSession(req, reply, api),
  );
}
