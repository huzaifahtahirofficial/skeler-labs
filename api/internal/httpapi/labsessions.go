package httpapi

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/fly"
	"github.com/skelersecurity/skeler-labs/internal/northflank"
	"github.com/skelersecurity/skeler-labs/internal/openlinevpn"
	"github.com/skelersecurity/skeler-labs/internal/store"
	"github.com/skelersecurity/skeler-labs/internal/vpnhub"
)

const (
	// launchExtraBudget keeps the launch context alive through the public
	// edge wait (up to 90s) plus the inline WireGuard bootstrap (packages,
	// tunnel, handshake) and a margin for bookkeeping.
	launchExtraBudget = 3 * time.Minute
	// launchClaimMargin keeps a launch claim held past its own context deadline
	// so the reaper or a second request never races an in-flight launch.
	launchClaimMargin = time.Minute
	// labOrphanGrace prevents the reaper from deleting a machine that was
	// created seconds ago but whose database update has not landed yet.
	labOrphanGrace = 5 * time.Minute
	// northflankLabDescription marks services created by this API so the
	// orphan sweep never touches anything else in the project.
	northflankLabDescription = "Skeler Labs disposable lab session"
	// vpnReadyTimeout bounds how long a VPN lab launch waits for the hub to
	// report the lab machine's WireGuard handshake before failing the launch.
	vpnReadyTimeout = 4 * time.Minute
	// vpnHubGraceSeconds is added to the session TTL when registering with the
	// shared hub. The API revokes explicitly on stop/expire/reap; the hub TTL is
	// only a backstop if the API dies.
	vpnHubGraceSeconds = 900
)

// vpnHandshakePollInterval is how often the launch polls the hub for the lab
// handshake. Tests shorten it.
var vpnHandshakePollInterval = 2 * time.Second

// labLaunchStore is the subset of the store needed by the Fly launch path.
// Production always passes the real *store.Store; tests substitute a fake.
type labLaunchStore interface {
	ClaimLabSessionLaunch(ctx context.Context, id string, maxAge time.Duration) (store.LabSession, bool, error)
	LabSessionByID(ctx context.Context, id, userID string) (store.LabSession, error)
	SetLabSessionFlags(ctx context.Context, id, flagSHA256, flag2SHA256 string) error
	LabFlagCount(ctx context.Context, slug string) (int, error)
	FailLabSession(ctx context.Context, id, reason string) error
	MarkLabSessionRunning(ctx context.Context, id string, run store.RunningLabSession, ttl time.Duration) (store.LabSession, error)
}

func (a *API) launchStore() labLaunchStore {
	if a.labStore != nil {
		return a.labStore
	}
	return a.store
}

// launchBudget is the hard ceiling for one provider launch.
func (a *API) launchBudget(provider string) time.Duration {
	return a.cfg.LabStartTimeout(provider) + launchExtraBudget
}

// launchClaimAge is how long a session launch claim is honoured before the
// reaper or another request may take it over. It always exceeds launchBudget.
func (a *API) launchClaimAge(provider string) time.Duration {
	return a.launchBudget(provider) + launchClaimMargin
}

// paidPoolBudget reports aggregate paid-pool machine usage against the monthly
// safety ceiling. A nil store (unit tests) is treated as zero usage.
func (a *API) paidPoolBudget(ctx context.Context) (used, limit int, reached bool, err error) {
	limit = a.cfg.PaidPoolMonthlyPoolSeconds()
	if a.store == nil {
		return 0, limit, false, nil
	}
	used, err = a.store.PaidPoolMonthSeconds(ctx)
	if err != nil {
		return 0, limit, false, err
	}
	return used, limit, used >= limit, nil
}

// freePoolBudget reports aggregate personal-org machine usage against the
// monthly guard that keeps free Web labs inside Fly's included usage.
func (a *API) freePoolBudget(ctx context.Context) (used, limit int, reached bool, err error) {
	limit = a.cfg.FreePoolMonthlyPoolSeconds()
	if a.store == nil {
		return 0, limit, false, nil
	}
	used, err = a.store.FreePoolMonthSeconds(ctx)
	if err != nil {
		return 0, limit, false, err
	}
	return used, limit, used >= limit, nil
}

// maxLaunchClaimAge is the widest claim age across providers, used when
// sweeping claims without knowing which provider owns each row.
func (a *API) maxLaunchClaimAge() time.Duration {
	age := a.launchClaimAge(config.ProviderFlyPaid)
	if northflankAge := a.launchClaimAge(config.ProviderNorthflank); northflankAge > age {
		age = northflankAge
	}
	return age
}

type labSessionPayload struct {
	Session              store.LabSession `json:"session"`
	Queued               bool             `json:"queued"`
	EstimatedWaitSeconds int              `json:"estimatedWaitSeconds,omitempty"`
}

// handleCreateLabSession leases a slot (or queues the request), generates a
// fresh proof, creates one container, waits for it to start, and returns the
// session target. Paying accounts and event overrides run on the SkelerSecurity
// paid Fly pool with a VPN. Free accounts play browser Web labs on the personal
// free Fly pool over a public HTTPS link and get an upgrade prompt for other
// labs. The raw flag is never returned to the client or stored in Postgres.
func (a *API) handleCreateLabSession(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	if user.EmailVerifiedAt == nil && user.Role != "admin" {
		writeError(w, http.StatusForbidden, "email_verification_required",
			"Verify your email before starting a lab. Use the link on your account page to resend it.")
		return
	}
	// Every account proves a phone number once before its first machine. Admins
	// are exempt so the operator can still run a lab while debugging.
	if a.cfg.RequirePhoneVerification && user.Role != "admin" && !user.PhoneVerified {
		writeError(w, http.StatusForbidden, "phone_verification_required",
			"Verify your phone number with a one-time code before starting your first machine.")
		return
	}

	slug := r.PathValue("slug")
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid lab slug.")
		return
	}

	if ok, retry := a.limiter.allow("lab-session:"+user.ID, 6, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"You are starting labs too quickly. Wait a moment and try again.")
		return
	}

	now := time.Now().UTC()
	premium := user.Tier(now) != "free"
	admin := user.Role == "admin"
	// Paying accounts run on the SkelerSecurity paid Fly pool. Free accounts get
	// the personal free pool for browser Web labs, or the paid pool while an
	// admin-enabled event override is active and unexpired; a failed override
	// read fails closed.
	eventOverride := false
	if !premium && !admin && a.store != nil {
		until, err := a.store.EventPaidOverrideUntil(r.Context())
		if err != nil {
			slog.Error("read event paid override", "err", err)
		} else if until.After(now) {
			eventOverride = true
		}
	}

	lab, err := a.store.GetLab(r.Context(), slug, user.ClientID, admin)
	if err != nil {
		a.fail(w, err)
		return
	}
	var huntSeat store.HuntSeat
	huntSeatActive := false
	if !admin {
		if seat, ok, err := a.store.ActiveHuntSeatForLab(r.Context(), user.ID, slug); err != nil {
			slog.Error("read active hunt seat", "user", user.ID, "slug", slug, "err", err)
		} else if ok {
			huntSeat = seat
			huntSeatActive = true
		}
	}
	plan := planFor(user, now)
	if huntSeatActive {
		// An approved Machine Hunt seat opens the event's lab ahead of plan
		// gating and schedule previews for the duration of the hunt.
		lab.ApplyAccess(now, "advance", true)
	} else {
		lab.ApplyAccess(now, plan, admin)
	}
	if lab.Access == nil || lab.Access.State != "open" {
		writeError(w, http.StatusForbidden, "lab_locked",
			"This lab is not available on your current plan. Upgrade to continue.")
		return
	}
	if !lab.SupportsSessions() {
		writeError(w, http.StatusBadRequest, "lab_not_runnable",
			"This lab is not a disposable hosted environment.")
		return
	}

	freeWeb := lab.FreeWebPlayable()
	provider := a.cfg.LabProviderForLab(premium || huntSeatActive, admin, eventOverride, freeWeb)
	if provider == "" {
		if huntSeatActive {
			writeError(w, http.StatusServiceUnavailable, "lab_hosting_unavailable",
				"Paid lab hosting is not configured on this deployment yet.")
			return
		}
		if !premium && !admin && !eventOverride {
			if freeWeb {
				writeError(w, http.StatusServiceUnavailable, "free_lab_hosting_unavailable",
					"Free web lab hosting is not configured on this deployment yet.")
				return
			}
			writeError(w, http.StatusForbidden, "upgrade_required",
				"Dedicated lab containers are part of the paid plan. Upgrade to start this lab.")
			return
		}
		writeError(w, http.StatusServiceUnavailable, "lab_hosting_unavailable",
			"Paid lab hosting is not configured on this deployment yet.")
		return
	}
	pool, poolOK := a.cfg.FlyPool(provider)
	client := a.flyClient(provider)
	if !poolOK || client == nil || !client.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "lab_hosting_unavailable",
			"Lab hosting is not configured on this deployment yet.")
		return
	}
	// VPN labs are clients of the shared hub in the SkelerSecurity org. Free Web
	// labs are plain HTTPS and never join the tunnel, so they need no hub.
	if provider == config.ProviderFlyPaid &&
		(a.vpnHub == nil || !a.vpnHub.Enabled() || !a.cfg.VPNHubEnabled()) {
		writeError(w, http.StatusServiceUnavailable, "vpn_hub_unavailable",
			"VPN lab hosting is not configured on this deployment yet.")
		return
	}

	// A launch can take longer than an ordinary request. Keep the request
	// context independent so a browser refresh does not abort a container that
	// is already being created, but still enforce a hard ceiling.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()),
		a.launchBudget(provider))
	defer cancel()

	if provider == config.ProviderFlyPaid {
		usedPool, limitPool, reached, err := a.paidPoolBudget(ctx)
		if err != nil {
			slog.Error("read paid pool monthly usage", "err", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not check paid lab capacity.")
			return
		}
		if reached {
			slog.Error("paid pool monthly budget reached",
				"used_seconds", usedPool, "limit_seconds", limitPool)
			writeError(w, http.StatusServiceUnavailable, "paid_pool_budget_reached",
				"Paid lab capacity has reached its monthly safety budget. Try again next month or contact the operator.")
			return
		}
	} else {
		usedPool, limitPool, reached, err := a.freePoolBudget(ctx)
		if err != nil {
			slog.Error("read free pool monthly usage", "err", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not check free lab capacity.")
			return
		}
		if reached {
			slog.Warn("free pool monthly budget reached",
				"used_seconds", usedPool, "limit_seconds", limitPool)
			writeError(w, http.StatusServiceUnavailable, "free_pool_budget_reached",
				"Free web lab capacity has reached its monthly limit. Try again next month or upgrade for dedicated labs.")
			return
		}
	}

	ttl := pool.TTL
	if huntSeatActive {
		ttl = time.Duration(huntSeat.DurationMinutes) * time.Minute
	}
	region := pool.Region
	slots := pool.Slots
	if provider == config.ProviderFlyPaid && !admin && !huntSeatActive {
		// Fair-use ceiling for the paid pool. Admins are exempt so the operator
		// can always run a lab while debugging.
		used, err := a.store.MonthlyLabSeconds(ctx, user.ID)
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			slog.Error("read monthly lab usage", "user", user.ID, "err", err)
			writeError(w, http.StatusInternalServerError, "internal_error", "Could not check your lab usage.")
			return
		}
		if used >= a.cfg.MonthlyLabQuotaSeconds {
			writeError(w, http.StatusForbidden, "quota_exceeded", fmt.Sprintf(
				"Monthly lab quota reached: %s of %s used. It resets on %s.",
				hoursLabel(used), hoursLabel(a.cfg.MonthlyLabQuotaSeconds), quotaResetLabel(now)))
			return
		}
	}

	session, err := a.store.LeaseLabSession(ctx, store.LabSessionInput{
		UserID:   user.ID,
		LabID:    lab.ID,
		Slug:     lab.Slug,
		Provider: provider,
		Region:   region,
		TTL:      ttl,
		Priority: premium || admin || huntSeatActive,
	}, slots)
	if errors.Is(err, store.ErrSessionAlreadyActive) {
		message := "You already have a live lab session. Stop that session before starting another lab."
		if session.Slug != "" {
			message = fmt.Sprintf("You already have a live session for %q. Stop it before starting another lab.", session.Slug)
		}
		writeError(w, http.StatusConflict, "session_already_running", message)
		return
	}
	if err != nil {
		slog.Error("lease lab session", "user", user.ID, "slug", slug, "provider", provider, "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not reserve a lab slot.")
		return
	}
	if huntSeatActive {
		if _, err := a.store.ClaimHuntSeatSession(ctx, huntSeat.ID, session.ID); err != nil {
			slog.Error("claim hunt seat session", "seat", huntSeat.ID, "session", session.ID, "err", err)
		}
	}

	// Record the requesting network operator (ASN/org only, never the IP) so
	// we can eventually choose UDP or TCP relay per network.
	a.logVPNNetwork("vpn_launch", session.ID, diagnosticClientIP(r))

	// Every leased session needs the worker on the five-minute sweep cadence,
	// including a direct launch right after a restart while the worker was idle.
	a.wakeLabWorkers()
	if session.Status == "starting" && !session.Launched() {
		// Provision in the background and answer immediately. A Northflank
		// deployment can take up to two minutes, which is longer than the
		// server's write timeout; holding the request would blank the response
		// for every user in an event room. The client polls the session row
		// until it is running. The launch claim is atomic, so a double-click or
		// a second API instance cannot create two services.
		a.launchSessionAsync(session, a.labImage(provider, lab))
	}

	a.writeLabSession(w, session)
}

// launchSessionAsync runs one provider launch outside the request lifecycle.
// The context survives a browser refresh or a closed tab, and its deadline
// exceeds the provider start timeout plus a margin.
func (a *API) launchSessionAsync(session store.LabSession, image string) {
	timeout := a.launchBudget(session.Provider)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	go func() {
		defer cancel()
		if _, err := a.launchSession(ctx, session, image); err != nil {
			slog.Error("async lab launch failed",
				"session", session.ID, "provider", session.Provider, "err", err)
		}
	}()
}

// handleGetLabSession is the polling endpoint for the frontend. It also lets a
// queued request discover that its slot was promoted.
func (a *API) handleGetLabSession(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid session id.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	session, err := a.store.LabSessionByID(ctx, id, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	// The reaper sweeps every five minutes, so a poller can still read a
	// running row past its TTL. End it here instead of handing out a URL to a
	// container that is already due for teardown.
	if session.Live() && !session.ExpiresAt.After(time.Now().UTC()) {
		session.Status = "expired"
		session.PublicURL = ""
		session.VPNConf = ""
		cleanupCtx, cleanupCancel := context.WithTimeout(context.WithoutCancel(r.Context()), 20*time.Second)
		if err := a.destroySession(cleanupCtx, session); err != nil {
			slog.Error("expire lab session", "session", session.ID, "provider", session.Provider, "err", err)
		} else if err := a.store.CloseLabSession(cleanupCtx, session.ID, "expired"); err != nil {
			slog.Error("close expired lab session", "session", session.ID, "err", err)
		} else {
			a.wakeLabWorkers()
		}
		cleanupCancel()
	}
	if session.Status == "running" && session.Provider == config.ProviderFlyPaid && session.VPNConf != "" {
		a.attachVPNHealth(ctx, &session)
	}
	a.writeLabSession(w, session)
}

// handleStopLabSession destroys the container and releases the slot
// immediately. It is idempotent so the frontend can call it when the user
// closes the lab.
func (a *API) handleStopLabSession(w http.ResponseWriter, r *http.Request) {
	user := userFrom(r)
	if user == nil {
		writeError(w, http.StatusUnauthorized, "unauthorized", "Sign in to continue.")
		return
	}
	id := r.PathValue("id")
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid session id.")
		return
	}

	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 25*time.Second)
	defer cancel()

	session, err := a.store.LabSessionByID(ctx, id, user.ID)
	if err != nil {
		a.fail(w, err)
		return
	}
	if !session.Live() {
		session.PublicURL = ""
		session.VPNConf = ""
		session.Transport = ""
		session.VPNRelay = nil
		session.VPNHealth = nil
		session.InternalIP = ""
		session.PrettyHost = ""
		writeJSON(w, http.StatusOK, labSessionPayload{Session: session})
		return
	}

	if err := a.destroySession(ctx, session); err != nil {
		slog.Error("stop lab session", "session", session.ID, "provider", session.Provider, "err", err)
		writeError(w, http.StatusBadGateway, "lab_stop_failed",
			"Could not stop the lab environment. It will still expire automatically.")
		return
	}
	if err := a.store.CloseLabSession(ctx, session.ID, "stopped"); err != nil {
		slog.Error("close lab session", "session", session.ID, "err", err)
		writeError(w, http.StatusInternalServerError, "internal_error", "Could not close the lab session.")
		return
	}
	session.Status = "stopped"
	session.PublicURL = ""
	session.VPNConf = ""
	session.Transport = ""
	session.VPNRelay = nil
	session.VPNHealth = nil
	session.InternalIP = ""
	session.PrettyHost = ""
	a.wakeLabWorkers()
	writeJSON(w, http.StatusOK, labSessionPayload{Session: session})
}

// presentLabSession renders the player-facing fields for one session. A
// terminal session's slot URL points at whatever machine occupies that slot
// next, so it is never handed back once the session is over. The pretty
// hostname is derived from the session id, so it stays stable while live.
func (a *API) presentLabSession(session store.LabSession) store.LabSession {
	if session.Live() {
		if session.Provider == config.ProviderFly {
			// Free Web labs play directly over the slot app's public HTTPS link.
			// They never expose VPN fields or a target IP card; the URL is only
			// published once the machine is actually running.
			if session.Status == "running" {
				if session.PublicURL == "" && session.SlotApp != "" {
					session.PublicURL = a.slotURL(session.SlotApp)
				}
			} else {
				session.PublicURL = ""
			}
			session.VPNConf = ""
			session.VPNRelayConf = ""
			session.VPNRelayEndpoint = ""
			session.VPNRelayToken = ""
			session.Transport = ""
			session.VPNRelay = nil
			session.VPNHealth = nil
			session.InternalIP = ""
			session.PrettyHost = ""
		} else {
			session.InternalIP = sessionInternalIP(session.ID)
			if session.Provider != config.ProviderNorthflank {
				// Every VPN Fly lab is reached through the hub at the lab's slot
				// address, never through the slot app's public HTTPS URL.
				session.PublicURL = ""
				if ip, _, ok := openlinevpn.Addresses(a.cfg.AllFlySlots(), session.SlotApp); ok {
					session.InternalIP = ip
				}
				if session.Status == "running" {
					a.decorateVPNTransport(&session)
				} else {
					session.VPNConf = ""
					session.Transport = ""
					session.VPNRelay = nil
					session.VPNHealth = nil
				}
			}
			session.PrettyHost = sslipHost(session.InternalIP)
		}
	} else {
		session.PublicURL = ""
		session.VPNConf = ""
		session.VPNRelayConf = ""
		session.VPNRelayEndpoint = ""
		session.VPNRelayToken = ""
		session.Transport = ""
		session.VPNRelay = nil
		session.VPNHealth = nil
		session.InternalIP = ""
		session.PrettyHost = ""
	}
	return session
}

func (a *API) writeLabSession(w http.ResponseWriter, session store.LabSession) {
	session = a.presentLabSession(session)
	status := http.StatusOK
	payload := labSessionPayload{Session: session}
	switch session.Status {
	case "queued":
		status = http.StatusAccepted
		payload.Queued = true
		payload.EstimatedWaitSeconds = queueEstimate(session.QueuePosition, a.cfg.FlyQueueEstimate)
	case "starting":
		status = http.StatusAccepted
		payload.EstimatedWaitSeconds = int(a.cfg.LabStartTimeout(session.Provider) / time.Second)
	case "failed":
		// A failed session is terminal, not a transport error. Polling clients
		// need the session row so they can show the reason and offer a retry.
		status = http.StatusOK
	}
	writeJSON(w, status, payload)
}

// decorateVPNTransport renders the player-facing relay payload for a running
// VPN session and defaults the recommended transport to UDP. A health check
// run before this may already have switched the transport to tcp_relay.
func (a *API) decorateVPNTransport(session *store.LabSession) {
	if session.VPNConf == "" {
		session.Transport = ""
		session.VPNRelay = nil
		return
	}
	if session.Transport == "" {
		session.Transport = "udp"
	}
	if session.VPNRelayConf != "" && session.VPNRelayEndpoint != "" && session.VPNRelayToken != "" {
		session.VPNRelay = &store.VPNRelayPayload{
			SessionID: session.ID,
			Endpoint:  session.VPNRelayEndpoint,
			Token:     session.VPNRelayToken,
			LocalPort: vpnhub.RelayLocalPort,
			Config:    session.VPNRelayConf,
		}
		return
	}
	session.VPNRelay = nil
	if session.Transport == "tcp_relay" {
		session.Transport = "udp"
	}
}

const vpnStatusTimeout = 3 * time.Second

// attachVPNHealth fills the player-visible tunnel health from the hub. The
// player plane is the account's persistent OpenVPN client, so the hub reports
// connected as soon as that client appears in either OpenVPN server's status.
func (a *API) attachVPNHealth(ctx context.Context, session *store.LabSession) {
	if a.vpnHub == nil || !a.vpnHub.Enabled() {
		return
	}
	statusCtx, cancel := context.WithTimeout(ctx, vpnStatusTimeout)
	defer cancel()
	status, err := a.vpnHub.SessionStatus(statusCtx, session.ID)
	session.VPNHealth = vpnHealthFromStatus(status, err)
}

// vpnHealthFromStatus maps hub status into the health payload the player UI
// renders. "connected" means the account's OpenVPN client is attached to the
// hub; "waiting" means it is not connected yet; "unknown" means the hub could
// not be reached.
func vpnHealthFromStatus(status vpnhub.Status, err error) *store.VPNHealthPayload {
	if err != nil || !status.Active {
		return &store.VPNHealthPayload{State: "unknown", PeerLastRxSeconds: -1}
	}
	health := &store.VPNHealthPayload{
		State:             "waiting",
		PeerSeen:          status.PeerSeen || status.PeerHandshake,
		PeerAlive:         status.PeerAlive,
		PeerLastRxSeconds: status.PeerLastRxSeconds,
		BytesUsed:         status.BytesUsed,
		QuotaBytes:        status.QuotaBytes,
		QuotaExceeded:     status.QuotaExceeded,
	}
	if status.PeerAlive {
		health.State = "connected"
	}
	return health
}

// hoursLabel renders a duration in seconds as whole or one-decimal hours for
// the quota message.
func hoursLabel(seconds int) string {
	if seconds%3600 == 0 {
		return fmt.Sprintf("%d hours", seconds/3600)
	}
	return fmt.Sprintf("%.1f hours", float64(seconds)/3600)
}

// quotaResetLabel is the first day of the next calendar month, when the fair-use
// counter starts over.
func quotaResetLabel(now time.Time) string {
	reset := time.Date(now.Year(), now.Month()+1, 1, 0, 0, 0, 0, time.UTC)
	return reset.Format("2 Jan 2006")
}

// launchSession dispatches to the provider recorded on the leased row. The
// provider never comes from the request, so a client cannot choose where a
// container runs.
func (a *API) launchSession(ctx context.Context, session store.LabSession, image string) (store.LabSession, error) {
	if session.Provider == config.ProviderNorthflank {
		return a.launchNorthflankLabSession(ctx, session, image)
	}
	return a.launchFlyLabSession(ctx, session, image)
}

// labImage resolves the container image for a provider. A lab-specific runtime
// image is honoured on either Fly pool as-is. Legacy Northflank needs a
// publicly pullable image, so a Fly-registry override is ignored in favour of
// NORTHFLANK_LAB_IMAGE.
func (a *API) labImage(provider string, lab store.Lab) string {
	image := lab.RuntimeImage()
	if provider == config.ProviderNorthflank {
		if image != "" && !strings.HasPrefix(image, "registry.fly.io/") {
			return image
		}
		return a.cfg.NorthflankLabImage
	}
	if image != "" {
		return image
	}
	if pool, ok := a.cfg.FlyPool(provider); ok {
		return pool.Image
	}
	return ""
}

// flyClient returns the Machines API client for a Fly pool: the personal org
// for free Web labs and the SkelerSecurity org for VPN labs.
func (a *API) flyClient(provider string) *fly.Client {
	switch provider {
	case config.ProviderFly:
		return a.fly
	case config.ProviderFlyPaid:
		return a.flyPaid
	default:
		return nil
	}
}

// launchFlyLabSession is the only place a Fly machine is created. The launch
// claim is an atomic UPDATE, so a double-click, the queue promoter, and a second
// API instance cannot all launch the same session.
func (a *API) launchFlyLabSession(ctx context.Context, session store.LabSession, image string) (store.LabSession, error) {
	provider := session.Provider
	if provider != config.ProviderFly && provider != config.ProviderFlyPaid {
		return session, fmt.Errorf("fly launcher received provider %q", provider)
	}
	pool, ok := a.cfg.FlyPool(provider)
	if !ok {
		return session, fmt.Errorf("fly pool %q is not configured", provider)
	}
	client := a.flyClient(provider)
	if client == nil || !client.Enabled() {
		return session, errors.New("fly client is not configured")
	}
	if session.MachineID != "" {
		return session, nil
	}
	claimed, ok, err := a.launchStore().ClaimLabSessionLaunch(ctx, session.ID, a.launchClaimAge(provider))
	if err != nil {
		return session, err
	}
	if !ok {
		// Someone else owns the launch. Return the freshest state rather than
		// creating a duplicate machine.
		current, err := a.launchStore().LabSessionByID(ctx, session.ID, session.UserID)
		if err != nil {
			return session, err
		}
		return current, nil
	}

	if image == "" {
		image = pool.Image
	}
	// The slot is reserved in Postgres before this point, so any machine still
	// running in the app is stale: a failed create whose response was lost, or
	// a machine whose database update never landed. Removing it first prevents
	// two live machines behind the same slot URL from serving different flags.
	if err := a.clearSlot(ctx, client, claimed.SlotApp); err != nil {
		a.failLaunch(ctx, claimed, "could not clear the lab slot")
		return claimed, err
	}

	flagCount, err := a.launchStore().LabFlagCount(ctx, claimed.Slug)
	if err != nil {
		a.failLaunch(ctx, claimed, "could not resolve the session flag count")
		return claimed, err
	}
	rawFlag, flagHash := newLabFlag(claimed.Slug)
	rawFlag2, flag2Hash := "", ""
	if flagCount >= 2 {
		rawFlag2, flag2Hash = newLabFlag(claimed.Slug)
	}
	if err := a.launchStore().SetLabSessionFlags(ctx, claimed.ID, flagHash, flag2Hash); err != nil {
		a.failLaunch(ctx, claimed, "could not store the session flag")
		return claimed, err
	}

	// Exam machine sessions share the enrollment's fixed deadline, which may be
	// longer than the regular pool TTL. A Machine Hunt seat carries its event
	// duration in ttl_seconds. Everything the launcher configures (container
	// env, hub backstop, Fly auto-destroy) derives from this value.
	ttl := pool.TTL
	if claimed.TTLSeconds > 0 {
		ttl = time.Duration(claimed.TTLSeconds) * time.Second
	}
	if claimed.ExamEnrollmentID != "" {
		ttl = time.Until(claimed.ExpiresAt)
		if ttl <= 0 {
			a.failLaunch(ctx, claimed, "exam time window has ended")
			return claimed, errors.New("exam time window has ended")
		}
	}
	env := labEnvironment(rawFlag, rawFlag2, claimed, ttl)
	spec := fly.MachineSpec{
		App:          claimed.SlotApp,
		Name:         machineName(claimed.ID),
		Region:       claimed.Region,
		Image:        image,
		MemoryMB:     pool.MemoryMB,
		CPUs:         pool.CPUs,
		InternalPort: 8080,
		TTL:          ttl,
		Env:          env,
	}
	if provider == config.ProviderFly {
		// Free Web machines use the image's own entrypoint on 0.0.0.0:8080 and
		// are reached through the slot app's public HTTPS link. They never join
		// the VPN hub, so there is no init override, tunnel wait or hub cleanup.
		machine, err := client.CreateMachine(ctx, spec)
		if err != nil {
			a.failLaunch(ctx, claimed, "machine create failed")
			return claimed, fmt.Errorf("create machine: %w", err)
		}
		if machine.ID == "" {
			a.failLaunch(ctx, claimed, "machine create returned no id")
			return claimed, errors.New("fly returned an empty machine id")
		}
		machine, err = client.WaitForState(ctx, claimed.SlotApp, machine.ID, "started", a.cfg.FlyStartTimeout)
		if err != nil {
			a.destroyFlyMachine(context.WithoutCancel(ctx), provider, claimed.SlotApp, machine.ID)
			a.failLaunch(ctx, claimed, "machine did not reach started")
			return claimed, fmt.Errorf("wait for machine: %w", err)
		}
		publicURL := a.slotURL(claimed.SlotApp)
		running, err := a.launchStore().MarkLabSessionRunning(ctx, claimed.ID, store.RunningLabSession{
			Provider:  provider,
			MachineID: machine.ID,
			PublicURL: publicURL,
		}, ttl)
		if err != nil {
			a.destroyFlyMachine(context.WithoutCancel(ctx), provider, claimed.SlotApp, machine.ID)
			a.failLaunch(ctx, claimed, "could not record the running machine")
			return claimed, err
		}
		slog.Info("free web lab session started",
			"session", running.ID, "user", running.UserID, "slug", running.Slug,
			"provider", running.Provider, "slot", running.SlotApp, "machine", running.MachineID,
			"url", publicURL)
		return running, nil
	}
	var vpnConf string
	launched := false
	// From this point the hub may hold a session for this id, even if the
	// register call timed out after the hub applied it. Revoke on every
	// exit that does not publish a running session.
	defer func() {
		if launched {
			return
		}
		revokeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		if err := a.revokeVPNHub(revokeCtx, claimed.ID); err != nil {
			slog.Warn("revoke vpn hub session after failed launch", "session", claimed.ID, "err", err)
		}
	}()

	vpnSettings, ok := openlinevpn.Spec(claimed.Slug)
	if !ok {
		a.failLaunch(ctx, claimed, "lab has no vpn runtime")
		return claimed, fmt.Errorf("lab %q has no vpn runtime", claimed.Slug)
	}
	if vpnSettings.Image != "" {
		spec.Image = vpnSettings.Image
	}
	if vpnSettings.InternalPort > 0 {
		spec.InternalPort = vpnSettings.InternalPort
	}
	if vpnSettings.MemoryMB > 0 {
		spec.MemoryMB = vpnSettings.MemoryMB
	}
	labIP, peerIP, ok := openlinevpn.Addresses(a.cfg.AllFlySlots(), claimed.SlotApp)
	if !ok {
		a.failLaunch(ctx, claimed, "vpn slot has no wireguard address")
		return claimed, fmt.Errorf("vpn slot %q has no wireguard address", claimed.SlotApp)
	}
	if a.vpnHub == nil || !a.vpnHub.Enabled() || !a.cfg.VPNHubEnabled() {
		a.failLaunch(ctx, claimed, "vpn hub is not configured")
		return claimed, errors.New("vpn hub is not configured")
	}
	hubSession, err := a.vpnHub.RegisterSession(ctx, vpnhub.RegisterRequest{
		SessionID:  claimed.ID,
		Slug:       claimed.Slug,
		LabIP:      labIP,
		PeerIP:     peerIP,
		PlayerID:   claimed.UserID,
		TTLSeconds: int(ttl/time.Second) + vpnHubGraceSeconds,
	})
	if err != nil {
		a.failLaunch(ctx, claimed, "could not register the vpn session")
		return claimed, fmt.Errorf("register vpn hub session: %w", err)
	}
	if hubSession.LabAddress != labIP || hubSession.PeerAddress != peerIP {
		a.failLaunch(ctx, claimed, "vpn hub returned unexpected addresses")
		return claimed, errors.New("vpn hub returned addresses that do not match the slot")
	}
	vpnConf = hubSession.PlayerConfig
	env["LAB_WG_IP"] = labIP
	env["LAB_WG_PEER"] = peerIP
	env["LAB_WG_PRIVATE_KEY"] = hubSession.LabPrivateKey
	env["VPN_HUB_PUBLIC_KEY"] = hubSession.HubPublicKey
	env["LAB_INTERNAL_IP"] = labIP
	env["LAB_PRETTY_HOST"] = sslipHost(labIP)
	env["TTL_SECONDS"] = env["LAB_TTL_SECONDS"]
	// Fly Machines cannot reach another Fly app's public UDP address. Every lab
	// shares the hub's organisation, so it dials the hub's private 6PN address.
	if hubSession.LabPrivateEndpoint == "" {
		a.failLaunch(ctx, claimed, "vpn hub did not report a private endpoint")
		return claimed, errors.New("vpn hub returned no private endpoint")
	}
	env["VPN_HUB_ENDPOINT"] = hubSession.LabPrivateEndpoint
	spec.Init = &fly.MachineInit{
		Entrypoint: []string{"/bin/sh"},
		Cmd:        []string{"-c", vpnSettings.InitScript},
	}

	machine, err := client.CreateMachine(ctx, spec)
	if err != nil {
		a.failLaunch(ctx, claimed, "machine create failed")
		return claimed, fmt.Errorf("create machine: %w", err)
	}
	if machine.ID == "" {
		a.failLaunch(ctx, claimed, "machine create returned no id")
		return claimed, errors.New("fly returned an empty machine id")
	}

	machine, err = client.WaitForState(ctx, claimed.SlotApp, machine.ID, "started", a.cfg.FlyStartTimeout)
	if err != nil {
		// Never leave a half-started machine billing or occupying the slot.
		a.destroyFlyMachine(context.WithoutCancel(ctx), provider, claimed.SlotApp, machine.ID)
		a.failLaunch(ctx, claimed, "machine did not reach started")
		return claimed, fmt.Errorf("wait for machine: %w", err)
	}
	if err := a.waitForVPNHandshake(ctx, claimed.ID); err != nil {
		a.destroyFlyMachine(context.WithoutCancel(ctx), provider, claimed.SlotApp, machine.ID)
		a.failLaunch(ctx, claimed, "vpn tunnel did not become ready")
		return claimed, fmt.Errorf("wait for vpn tunnel: %w", err)
	}

	run := store.RunningLabSession{
		Provider:  provider,
		MachineID: machine.ID,
		PublicURL: "",
		VPNConf:   vpnConf,
	}
	running, err := a.launchStore().MarkLabSessionRunning(ctx, claimed.ID, run, ttl)
	if err != nil {
		a.destroyFlyMachine(context.WithoutCancel(ctx), provider, claimed.SlotApp, machine.ID)
		a.failLaunch(ctx, claimed, "could not record the running machine")
		return claimed, err
	}
	launched = true

	prettyHost := sslipHost(sessionInternalIP(running.ID))
	if ip, _, ok := openlinevpn.Addresses(a.cfg.AllFlySlots(), running.SlotApp); ok {
		prettyHost = sslipHost(ip)
	}
	slog.Info("lab session started",
		"session", running.ID, "user", running.UserID, "slug", running.Slug,
		"provider", running.Provider, "slot", running.SlotApp, "machine", running.MachineID,
		"pretty_host", prettyHost)
	return running, nil
}

// launchNorthflankLabSession creates one dedicated deployment service for a
// paying account. The Fly queue is not involved: the service is provisioned
// immediately and the account's session TTL starts once it is reachable.
func (a *API) launchNorthflankLabSession(ctx context.Context, session store.LabSession, image string) (store.LabSession, error) {
	if session.Provider != config.ProviderNorthflank {
		return session, errors.New("northflank launcher received a non-northflank session")
	}
	if session.NorthflankServiceID != "" {
		return session, nil
	}
	claimed, ok, err := a.store.ClaimLabSessionLaunch(ctx, session.ID, a.launchClaimAge(session.Provider))
	if err != nil {
		return session, err
	}
	if !ok {
		current, err := a.store.LabSessionByID(ctx, session.ID, session.UserID)
		if err != nil {
			return session, err
		}
		return current, nil
	}

	if image == "" {
		image = a.cfg.NorthflankLabImage
	}

	flagCount, err := a.store.LabFlagCount(ctx, claimed.Slug)
	if err != nil {
		a.failLaunch(ctx, claimed, "could not resolve the session flag count")
		return claimed, err
	}
	rawFlag, flagHash := newLabFlag(claimed.Slug)
	rawFlag2, flag2Hash := "", ""
	if flagCount >= 2 {
		rawFlag2, flag2Hash = newLabFlag(claimed.Slug)
	}
	if err := a.store.SetLabSessionFlags(ctx, claimed.ID, flagHash, flag2Hash); err != nil {
		a.failLaunch(ctx, claimed, "could not store the session flag")
		return claimed, err
	}

	deployment, err := a.northflank.CreateDeployment(ctx, northflank.DeploySpec{
		Name:         northflankServiceName(claimed.ID),
		Description:  northflankLabDescription,
		Image:        image,
		Plan:         a.cfg.NorthflankDeploymentPlan,
		Instances:    a.cfg.NorthflankLabInstances,
		InternalPort: 8080,
		PortName:     "web",
		TTL:          config.NorthflankLabTTL,
		Env:          labEnvironment(rawFlag, rawFlag2, claimed, config.NorthflankLabTTL),
	})
	if err != nil {
		a.failLaunch(ctx, claimed, "northflank create failed")
		return claimed, fmt.Errorf("create northflank deployment: %w", err)
	}
	if deployment.ID == "" {
		a.failLaunch(ctx, claimed, "northflank create returned no id")
		return claimed, errors.New("northflank returned an empty service id")
	}

	ready, err := a.northflank.WaitForDeployment(ctx, a.cfg.NorthflankProjectID, deployment.ID, a.cfg.NorthflankStartTimeout)
	if err != nil {
		a.destroyNorthflankService(context.WithoutCancel(ctx), a.cfg.NorthflankProjectID, deployment.ID)
		a.failLaunch(ctx, claimed, "northflank deployment did not become ready")
		return claimed, fmt.Errorf("wait for northflank deployment: %w", err)
	}
	if ready.URL == "" {
		a.destroyNorthflankService(context.WithoutCancel(ctx), a.cfg.NorthflankProjectID, deployment.ID)
		a.failLaunch(ctx, claimed, "northflank deployment returned no public url")
		return claimed, errors.New("northflank returned an empty public url")
	}
	// The internal readiness probe passes before the public edge hostname
	// resolves. Publishing the URL at that point is what showed browsers a
	// "DNS cannot be reached" error, so wait for the edge to answer.
	if err := a.northflank.WaitForPublicURL(ctx, ready.URL); err != nil {
		a.destroyNorthflankService(context.WithoutCancel(ctx), a.cfg.NorthflankProjectID, deployment.ID)
		a.failLaunch(ctx, claimed, "northflank public url did not become reachable")
		return claimed, fmt.Errorf("wait for northflank public url: %w", err)
	}
	serviceID := ready.ID
	if serviceID == "" {
		serviceID = deployment.ID
	}

	running, err := a.store.MarkLabSessionRunning(ctx, claimed.ID, store.RunningLabSession{
		Provider:  config.ProviderNorthflank,
		ServiceID: serviceID,
		ProjectID: a.cfg.NorthflankProjectID,
		PublicURL: ready.URL,
	}, config.NorthflankLabTTL)
	if err != nil {
		a.destroyNorthflankService(context.WithoutCancel(ctx), a.cfg.NorthflankProjectID, serviceID)
		a.failLaunch(ctx, claimed, "could not record the northflank deployment")
		return claimed, err
	}

	slog.Info("lab session started",
		"session", running.ID, "user", running.UserID, "slug", running.Slug,
		"provider", running.Provider, "service", running.NorthflankServiceID,
		"pretty_host", sslipHost(sessionInternalIP(running.ID)))
	return running, nil
}

// clearSlot removes machines left behind by a previous failed launch. The slot
// lease is exclusive at this point, so anything still in the app is orphaned.
// Failing closed is intentional: creating a second machine in a slot that
// still has one would let the Fly proxy mix two sessions behind one URL.
func (a *API) clearSlot(ctx context.Context, client *fly.Client, app string) error {
	machines, err := client.ListMachines(ctx, app)
	if err != nil {
		return fmt.Errorf("list slot machines: %w", err)
	}
	for _, machine := range machines {
		if machine.ID == "" {
			continue
		}
		if err := client.DestroyMachine(ctx, app, machine.ID); err != nil &&
			!errors.Is(err, fly.ErrMachineNotFound) {
			return fmt.Errorf("destroy stale machine %s: %w", machine.ID, err)
		}
		slog.Warn("removed stale slot machine", "app", app, "machine", machine.ID)
	}
	return nil
}

func (a *API) failLaunch(ctx context.Context, session store.LabSession, reason string) {
	if err := a.launchStore().FailLabSession(ctx, session.ID, reason); err != nil {
		slog.Error("mark lab launch failed", "session", session.ID, "err", err)
		return
	}
	a.wakeLabWorkers()
}

// wakeLabWorkers nudges the background worker without blocking. A full buffer
// already means a promote pass is pending.
func (a *API) wakeLabWorkers() {
	if a.labWake == nil {
		return
	}
	select {
	case a.labWake <- struct{}{}:
	default:
	}
}

const (
	// labReapActiveInterval sweeps while any lab session is live. Five minutes
	// keeps a lost Northflank service from billing much past its 35-minute TTL.
	labReapActiveInterval = 5 * time.Minute
	// labReapIdleInterval is the safety-net cadence with nothing running. Managed Postgres
	// bills compute whenever a query wakes it, so an idle platform must not poll
	// the database on a short timer.
	labReapIdleInterval = time.Hour
)

func (a *API) runLabWorkers(ctx context.Context) {
	// Recover after a deploy in the middle of a launch, then sweep once.
	initial := time.NewTimer(30 * time.Second)
	defer initial.Stop()
	reap := time.NewTimer(labReapIdleInterval)
	defer reap.Stop()

	live := false
	schedule := func(isLive bool) {
		live = isLive
		interval := labReapIdleInterval
		if live {
			interval = labReapActiveInterval
		}
		if !reap.Stop() {
			select {
			case <-reap.C:
			default:
			}
		}
		reap.Reset(interval)
	}

	initialized := false
	for {
		select {
		case <-ctx.Done():
			return
		case <-initial.C:
			initialized = true
			remaining := a.reapLabs(ctx)
			promoted := a.promoteQueuedLabs(ctx)
			schedule(remaining || promoted)
		case <-a.labWake:
			a.promoteQueuedLabs(ctx)
			// A session created while idle needs the active sweep cadence so its
			// expiry is still noticed if no browser is polling.
			if initialized && !live {
				schedule(true)
			}
		case <-reap.C:
			remaining := a.reapLabs(ctx)
			promoted := a.promoteQueuedLabs(ctx)
			schedule(remaining || promoted)
		}
	}
}

// promoteQueuedLabs fills free slots in both Fly pools from their own queues.
// It runs in every API instance; the advisory lock in the store makes the
// operation single-writer.
func (a *API) promoteQueuedLabs(ctx context.Context) bool {
	promoted := a.promoteFlyPool(ctx, config.ProviderFly)
	if a.promoteFlyPool(ctx, config.ProviderFlyPaid) {
		promoted = true
	}
	return promoted
}

func (a *API) promoteFlyPool(ctx context.Context, provider string) bool {
	pool, ok := a.cfg.FlyPool(provider)
	if !ok {
		return false
	}
	client := a.flyClient(provider)
	if client == nil || !client.Enabled() {
		return false
	}
	var used, limit int
	var reached bool
	var err error
	if provider == config.ProviderFly {
		used, limit, reached, err = a.freePoolBudget(ctx)
	} else {
		used, limit, reached, err = a.paidPoolBudget(ctx)
	}
	if err != nil {
		slog.Error("promote pool budget check", "provider", provider, "err", err)
		return false
	}
	if reached {
		slog.Warn("pool monthly budget reached; promotion paused",
			"provider", provider, "used_seconds", used, "limit_seconds", limit)
		return false
	}
	promoted := false
	for i := 0; i < len(pool.Slots); i++ {
		session, ok, err := a.store.ClaimNextQueuedLabSession(ctx, provider, pool.Slots, pool.TTL)
		if err != nil {
			slog.Error("promote queued lab", "provider", provider, "err", err)
			return promoted
		}
		if !ok {
			return promoted
		}
		promoted = true

		image, err := a.store.RuntimeImageBySlug(ctx, session.Slug)
		if err != nil && !errors.Is(err, store.ErrNotFound) {
			slog.Error("promoted lab image lookup", "session", session.ID, "err", err)
			a.failLaunch(ctx, session, "could not load the lab image")
			continue
		}
		if image == "" {
			image = pool.Image
		}

		launchTimeout := a.launchBudget(provider)
		launchCtx, cancel := context.WithTimeout(ctx, launchTimeout)
		_, err = a.launchFlyLabSession(launchCtx, session, image)
		cancel()
		if err != nil {
			slog.Error("promoted lab launch failed", "session", session.ID, "provider", provider, "err", err)
		}
	}
	return promoted
}

// reapLabs is the safety net for crashes, lost API responses, and containers
// that outlive their database row. Fly machines are matched against their slot
// app; Northflank services are checked by service ID. Both providers also set a
// hard expiry, so a lost database row cannot run forever.
//
// It reports whether any lab session is still live so the worker can return to
// its slow idle cadence once the last session is gone.
func (a *API) reapLabs(ctx context.Context) bool {
	// A sweep probes every live session's provider resource. Bound the whole
	// pass so a slow provider cannot hold the ticker past its next run.
	ctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()

	// Monthly reset job: accounts that never sign in still get a fresh
	// fair-use allowance on the first sweep of a new calendar month.
	if reset, err := a.store.ResetStaleMonthlyLabUsage(ctx); err != nil {
		slog.Error("reaper reset monthly lab usage", "err", err)
	} else if reset > 0 {
		slog.Info("reset monthly lab usage", "accounts", reset)
	}

	// Exam attempts and their retained artifacts expire on the same sweep, even
	// when hosting is not configured in this process.
	if expired, err := a.store.ExpireExamEnrollments(ctx); err != nil {
		slog.Error("reaper expire exam enrollments", "err", err)
	} else if expired > 0 {
		slog.Info("expired exam enrollments", "count", expired)
	}
	if reports, receipts, err := a.store.PurgeExamArtifacts(ctx); err != nil {
		slog.Error("reaper purge exam artifacts", "err", err)
	} else if reports > 0 || receipts > 0 {
		slog.Info("purged exam artifacts", "reports", reports, "receipts", receipts)
	}

	flyOn := a.fly != nil && a.fly.Enabled()
	flyPaidOn := a.flyPaid != nil && a.flyPaid.Enabled()
	northflankOn := a.northflank != nil && a.northflank.Enabled()
	if !flyOn && !flyPaidOn && !northflankOn {
		return false
	}

	sessions, err := a.store.ListLiveLabSessions(ctx)
	if err != nil {
		slog.Error("reaper list sessions", "err", err)
		return true
	}
	now := time.Now().UTC()

	for _, session := range sessions {
		if session.ExpiresAt.Before(now) {
			if err := a.destroySession(ctx, session); err != nil {
				slog.Error("reaper destroy expired", "session", session.ID,
					"provider", session.Provider, "err", err)
				continue
			}
			if err := a.store.CloseLabSession(ctx, session.ID, "expired"); err != nil {
				slog.Error("reaper close expired", "session", session.ID, "err", err)
			}
			continue
		}
		if session.Status == "starting" && !session.Launched() &&
			session.LaunchClaimedAt != nil &&
			now.Sub(*session.LaunchClaimedAt) > a.launchClaimAge(session.Provider) {
			if session.Provider == config.ProviderFlyPaid {
				if err := a.revokeVPNHub(ctx, session.ID); err != nil {
					slog.Error("reaper revoke stalled vpn launch", "session", session.ID, "err", err)
					continue
				}
			}
			if err := a.store.FailLabSession(ctx, session.ID, "launch timed out"); err != nil {
				slog.Error("reaper fail stalled launch", "session", session.ID, "err", err)
			}
		}
	}

	if _, err := a.store.ResetStaleLaunchClaims(ctx, a.maxLaunchClaimAge()); err != nil {
		slog.Error("reaper reset launch claims", "err", err)
	}
	if _, err := a.store.ExpireStaleQueuedSessions(ctx, 2*time.Hour); err != nil {
		slog.Error("reaper expire queued sessions", "err", err)
	}

	// Refresh after the database expiries above. Only successful API reads are
	// allowed to declare a machine missing.
	sessions, err = a.store.ListLiveLabSessions(ctx)
	if err != nil {
		slog.Error("reaper reload sessions", "err", err)
		return true
	}

	if flyOn {
		a.reapFlyMachines(ctx, sessions, now, config.ProviderFly)
	}
	if flyPaidOn {
		a.reapFlyMachines(ctx, sessions, now, config.ProviderFlyPaid)
	}
	if northflankOn {
		a.reapNorthflankServices(ctx, sessions)
	}
	return len(sessions) > 0
}

func (a *API) reapFlyMachines(ctx context.Context, sessions []store.LabSession, now time.Time, provider string) {
	pool, ok := a.cfg.FlyPool(provider)
	if !ok {
		return
	}
	client := a.flyClient(provider)
	if client == nil || !client.Enabled() {
		return
	}
	activeMachines := map[string]string{}
	examMachines := map[string]bool{}
	for _, session := range sessions {
		if session.Provider != provider || session.MachineID == "" {
			continue
		}
		activeMachines[session.MachineID] = session.SlotApp
		if session.ExamEnrollmentID != "" {
			examMachines[session.MachineID] = true
		}
	}

	seen := map[string]bool{}
	listed := map[string]bool{}
	for _, app := range pool.Slots {
		machines, err := client.ListMachines(ctx, app)
		if err != nil {
			slog.Error("reaper list machines", "provider", provider, "app", app, "err", err)
			continue
		}
		listed[app] = true
		for _, machine := range machines {
			if machine.ID == "" {
				continue
			}
			seen[machine.ID] = true
			age := now.Sub(machine.CreatedAt)
			if machine.CreatedAt.IsZero() {
				age = 0
			}

			if age > pool.TTL && !examMachines[machine.ID] {
				if err := client.DestroyMachine(ctx, app, machine.ID); err != nil &&
					!errors.Is(err, fly.ErrMachineNotFound) {
					slog.Error("reaper destroy old machine", "provider", provider, "app", app, "machine", machine.ID, "err", err)
				} else {
					slog.Warn("reaper destroyed old machine", "provider", provider, "app", app, "machine", machine.ID, "age", age)
				}
				continue
			}
			if _, live := activeMachines[machine.ID]; !live && age > labOrphanGrace {
				if err := client.DestroyMachine(ctx, app, machine.ID); err != nil &&
					!errors.Is(err, fly.ErrMachineNotFound) {
					slog.Error("reaper destroy orphan", "provider", provider, "app", app, "machine", machine.ID, "err", err)
				} else {
					slog.Warn("reaper destroyed orphan machine", "provider", provider, "app", app, "machine", machine.ID)
				}
			}
		}
	}

	// A machine that auto_destroy removed is already gone. Close the database
	// row so the slot can be leased again.
	for _, session := range sessions {
		if session.Provider != provider || session.MachineID == "" {
			continue
		}
		if listed[session.SlotApp] && !seen[session.MachineID] {
			if provider == config.ProviderFlyPaid {
				if err := a.revokeVPNHub(ctx, session.ID); err != nil {
					slog.Error("reaper revoke missing machine vpn", "session", session.ID, "err", err)
					continue
				}
			}
			if err := a.store.CloseLabSession(ctx, session.ID, "expired"); err != nil {
				slog.Error("reaper close missing machine", "session", session.ID, "err", err)
			}
		}
	}
}

func (a *API) reapNorthflankServices(ctx context.Context, sessions []store.LabSession) {
	activeNames := map[string]bool{}
	activeIDs := map[string]bool{}
	sessionByServiceID := map[string]store.LabSession{}
	sessionByName := map[string]store.LabSession{}
	for _, session := range sessions {
		if session.Provider != config.ProviderNorthflank {
			continue
		}
		// The service may not have a recorded ID yet while it is starting, so
		// remember the deterministic name as well. That keeps the orphan sweep
		// from deleting a deployment in the middle of its launch.
		name := northflankServiceName(session.ID)
		activeNames[name] = true
		sessionByName[name] = session
		if session.NorthflankServiceID != "" {
			activeIDs[session.NorthflankServiceID] = true
			sessionByServiceID[session.NorthflankServiceID] = session
		}
	}

	// Probe each recorded service in parallel. During an event there can be
	// dozens; a sequential loop would let one slow API call stall the sweep.
	const probeWorkers = 8
	sem := make(chan struct{}, probeWorkers)
	var probes sync.WaitGroup
	for _, session := range sessions {
		if session.Provider != config.ProviderNorthflank || session.NorthflankServiceID == "" {
			continue
		}
		session := session
		probes.Add(1)
		sem <- struct{}{}
		go func() {
			defer probes.Done()
			defer func() { <-sem }()
			probeCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
			defer cancel()
			_, err := a.northflank.GetDeployment(probeCtx, session.NorthflankProjectID, session.NorthflankServiceID)
			switch {
			case errors.Is(err, northflank.ErrServiceNotFound):
				if err := a.store.CloseLabSession(probeCtx, session.ID, "expired"); err != nil {
					slog.Error("reaper close missing northflank service", "session", session.ID, "err", err)
				}
			case err != nil:
				slog.Error("reaper get northflank service", "session", session.ID, "err", err)
			}
		}()
	}
	probes.Wait()

	// Northflank services deleted by a crash between create and the database
	// update have no session ID to check. List the project and remove only
	// services this API created. The description is a fixed marker; anything
	// else in the project is left alone.
	services, err := a.northflank.ListDeployments(ctx, "")
	if err != nil {
		slog.Error("reaper list northflank services", "err", err)
		return
	}
	now := time.Now().UTC()
	activeCount := 0
	for _, service := range services {
		if service.Description != northflankLabDescription {
			continue
		}
		active := activeIDs[service.ID] || activeNames[service.Name] || activeNames[service.ID]
		hasAge := !service.CreatedAt.IsZero()
		age := time.Duration(0)
		if hasAge {
			age = now.Sub(service.CreatedAt)
		}

		// Hard TTL backstop. The provider expiry normally removes a service at
		// 35 minutes; this closes the database row too if anything slipped
		// through, so a dead URL is never left in the running state.
		if active && hasAge && age > config.NorthflankLabTTL {
			if err := a.northflank.DeleteDeployment(ctx, "", service.ID); err != nil &&
				!errors.Is(err, northflank.ErrServiceNotFound) {
				slog.Error("reaper destroy expired northflank service",
					"service", service.ID, "err", err)
				continue
			}
			session, ok := sessionByServiceID[service.ID]
			if !ok {
				session, ok = sessionByName[service.Name]
			}
			if ok {
				if err := a.store.CloseLabSession(ctx, session.ID, "expired"); err != nil {
					slog.Error("reaper close expired northflank session", "session", session.ID, "err", err)
				}
			}
			slog.Warn("reaper destroyed expired northflank service",
				"service", service.ID, "name", service.Name, "age", age.Round(time.Second))
			continue
		}
		if active {
			activeCount++
			continue
		}
		// A service created seconds ago may still be waiting for its database
		// update. Leave it for the next sweep.
		if hasAge && age < labOrphanGrace {
			continue
		}
		if err := a.northflank.DeleteDeployment(ctx, "", service.ID); err != nil &&
			!errors.Is(err, northflank.ErrServiceNotFound) {
			slog.Error("reaper destroy orphan northflank service",
				"service", service.ID, "name", service.Name, "err", err)
			continue
		}
		slog.Warn("reaper destroyed orphan northflank service",
			"service", service.ID, "name", service.Name)
	}
	slog.Info("reaper northflank sweep", "active", activeCount, "listed", len(services))
}

// destroySession tears down the provider resource for one session. It is
// idempotent: an already-gone container is success.
func (a *API) destroySession(ctx context.Context, session store.LabSession) error {
	if session.Provider == config.ProviderFlyPaid {
		// Revoke first: if the hub call fails the session stays live and the
		// caller retries, rather than orphaning a hub peer that would collide
		// with the slot's next session.
		if err := a.revokeVPNHub(ctx, session.ID); err != nil {
			return err
		}
	}
	if session.Provider == config.ProviderNorthflank {
		if session.NorthflankServiceID == "" {
			return nil
		}
		if a.northflank == nil || !a.northflank.Enabled() {
			return errors.New("northflank is not configured")
		}
		err := a.northflank.DeleteDeployment(ctx, session.NorthflankProjectID, session.NorthflankServiceID)
		if errors.Is(err, northflank.ErrServiceNotFound) {
			return nil
		}
		return err
	}

	if session.MachineID == "" {
		return nil
	}
	// Historical rows from providers that are no longer configured have no
	// remaining credentials and are already torn down.
	if session.Provider != config.ProviderFly && session.Provider != config.ProviderFlyPaid {
		return nil
	}
	client := a.flyClient(session.Provider)
	if client == nil || !client.Enabled() {
		return errors.New("fly is not configured")
	}
	err := client.DestroyMachine(ctx, session.SlotApp, session.MachineID)
	if errors.Is(err, fly.ErrMachineNotFound) {
		return nil
	}
	return err
}

func (a *API) destroyFlyMachine(ctx context.Context, provider, app, machineID string) {
	client := a.flyClient(provider)
	if client == nil || !client.Enabled() || machineID == "" {
		return
	}
	if err := client.DestroyMachine(ctx, app, machineID); err != nil &&
		!errors.Is(err, fly.ErrMachineNotFound) {
		slog.Error("cleanup fly machine", "provider", provider, "app", app, "machine", machineID, "err", err)
	}
}

func (a *API) destroyNorthflankService(ctx context.Context, projectID, serviceID string) {
	if a.northflank == nil || !a.northflank.Enabled() || serviceID == "" {
		return
	}
	if err := a.northflank.DeleteDeployment(ctx, projectID, serviceID); err != nil &&
		!errors.Is(err, northflank.ErrServiceNotFound) {
		slog.Error("cleanup northflank service", "service", serviceID, "err", err)
	}
}

func labEnvironment(rawFlag, rawFlag2 string, session store.LabSession, ttl time.Duration) map[string]string {
	internalIP := sessionInternalIP(session.ID)
	env := map[string]string{
		"LAB_FLAG":        rawFlag,
		"LAB_TTL_SECONDS": strconv.Itoa(int(ttl / time.Second)),
		"LAB_SESSION":     session.ID,
		"LAB_USER":        session.UserID,
		"LAB_SLUG":        session.Slug,
		"LAB_INTERNAL_IP": internalIP,
		"LAB_PRETTY_HOST": sslipHost(internalIP),
	}
	if rawFlag2 != "" {
		env["LAB_FLAG_2"] = rawFlag2
	}
	return env
}

// sessionInternalIP derives a stable RFC1918 address for a session from its id.
// The lab container maps the matching sslip.io hostname to loopback, so the
// same address and hostname are shown to the student and used inside the shell.
func sessionInternalIP(sessionID string) string {
	sum := sha256.Sum256([]byte("skeler-lab-ip:" + sessionID))
	return fmt.Sprintf("10.20.%d.%d", int(sum[0])%254+1, int(sum[1])%254+1)
}

// sslipHost turns an IP into its sslip.io hostname (10.20.1.15 ->
// 10-20-1-15.sslip.io).
func sslipHost(ip string) string {
	host := strings.NewReplacer(".", "-", ":", "-").Replace(strings.ToLower(strings.TrimSpace(ip)))
	if host == "" {
		return ""
	}
	return host + ".sslip.io"
}

func newLabFlag(slug string) (string, string) {
	buf := make([]byte, 12)
	if _, err := rand.Read(buf); err != nil {
		// crypto/rand failure means the process cannot make safe per-session
		// secrets. Panicking is safer than reusing a predictable flag.
		panic("lab flag generation: " + err.Error())
	}
	flag := "SKLER{" + labFlagPrefix(slug) + "_" + hex.EncodeToString(buf) + "}"
	sum := sha256.Sum256([]byte(flag))
	return flag, hex.EncodeToString(sum[:])
}

// labFlagPrefix turns a slug into a short fragment so a leaked flag points at
// the lab it came from. Generated flags only allow letters, digits, braces,
// underscores and hyphens; dropping the slug's hyphens keeps the prefix tidy.
func labFlagPrefix(slug string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(slug) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	prefix := b.String()
	if prefix == "" {
		prefix = "lab"
	}
	if len(prefix) > 12 {
		prefix = prefix[:12]
	}
	return prefix
}

func machineName(sessionID string) string {
	clean := strings.ReplaceAll(sessionID, "-", "")
	if len(clean) > 12 {
		clean = clean[:12]
	}
	return "lab-" + clean
}

// northflankServiceName satisfies Northflank's service-name rules and stays
// short enough to read in the dashboard.
func northflankServiceName(sessionID string) string {
	return machineName(sessionID)
}

// slotURL maps a free slot app to its public HTTPS URL. A custom hostname from
// FLY_LAB_SLOT_HOSTS (such as an sslip.io host with a configured certificate)
// wins; otherwise the app's default Fly hostname is used.
func (a *API) slotURL(app string) string {
	app = strings.TrimSpace(app)
	if host := a.cfg.FlyLabSlotHosts[app]; host != "" {
		return "https://" + host
	}
	return slotURL(app)
}

// slotURL builds the default public HTTPS link for a free slot app. It uses
// Fly's built-in per-app hostname so a newly created slot works without a
// custom certificate.
func slotURL(app string) string {
	app = strings.TrimSpace(app)
	return "https://" + app + ".fly.dev"
}

// revokeVPNHub removes a session's peers and firewall rules from the shared
// hub. It is idempotent: revoking an absent session succeeds. A nil or disabled
// client is a no-op so non-VPN deployments and legacy rows still tear down.
func (a *API) revokeVPNHub(ctx context.Context, sessionID string) error {
	if a.vpnHub == nil || !a.vpnHub.Enabled() || sessionID == "" {
		return nil
	}
	if err := a.vpnHub.RevokeSession(ctx, sessionID); err != nil {
		return fmt.Errorf("revoke vpn hub session: %w", err)
	}
	return nil
}

// waitForVPNHandshake polls the hub until the lab machine completes its first
// WireGuard handshake. The bootstraps add the hub peer only after the lab
// service is listening and the nftables firewall is loaded, so this handshake
// is the readiness gate: it cannot happen while the lab is still starting.
func (a *API) waitForVPNHandshake(ctx context.Context, sessionID string) error {
	deadline := time.Now().Add(vpnReadyTimeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	last := "no handshake yet"
	for {
		status, err := a.vpnHub.SessionStatus(ctx, sessionID)
		if err == nil {
			if status.Active && status.LabHandshake {
				return nil
			}
			if !status.Active {
				last = "hub session is not active"
			} else {
				last = "waiting for the lab handshake"
			}
		} else {
			last = err.Error()
		}
		if !time.Now().Before(deadline) {
			return fmt.Errorf("vpn handshake did not complete: %s", last)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(vpnHandshakePollInterval):
		}
	}
}

func queueEstimate(position int, perSession time.Duration) int {
	if position <= 0 {
		return 0
	}
	if perSession <= 0 {
		perSession = 5 * time.Minute
	}
	return int(time.Duration(position) * perSession / time.Second)
}
