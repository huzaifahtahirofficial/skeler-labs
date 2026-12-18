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
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/fly"
	"github.com/skelersecurity/skeler-labs/internal/northflank"
	"github.com/skelersecurity/skeler-labs/internal/store"
)

const (
	// launchExtraBudget keeps the launch context alive through the public
	// edge wait (up to 90s) plus a margin for bookkeeping.
	launchExtraBudget = 2 * time.Minute
	// launchClaimMargin keeps a launch claim held past its own context deadline
	// so the reaper or a second request never races an in-flight launch.
	launchClaimMargin = time.Minute
	// labOrphanGrace prevents the reaper from deleting a machine that was
	// created seconds ago but whose database update has not landed yet.
	labOrphanGrace = 5 * time.Minute
	// northflankLabDescription marks services created by this API so the
	// orphan sweep never touches anything else in the project.
	northflankLabDescription = "Skeler Labs disposable lab session"
)

// launchBudget is the hard ceiling for one provider launch.
func (a *API) launchBudget(provider string) time.Duration {
	return a.cfg.LabStartTimeout(provider) + launchExtraBudget
}

// launchClaimAge is how long a session launch claim is honoured before the
// reaper or another request may take it over. It always exceeds launchBudget.
func (a *API) launchClaimAge(provider string) time.Duration {
	return a.launchBudget(provider) + launchClaimMargin
}

// maxLaunchClaimAge is the widest claim age across providers, used when
// sweeping claims without knowing which provider owns each row.
func (a *API) maxLaunchClaimAge() time.Duration {
	age := a.launchClaimAge(config.ProviderFly)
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
// public URL. Free accounts use Fly slots; paying accounts bypass the queue and
// get a dedicated Northflank deployment when that path is configured. The raw
// flag is never returned to the client or stored in Postgres.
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

	now := time.Now().UTC()
	premium := user.Premium(now)
	admin := user.Role == "admin"
	// Event mode is a database switch read through a short-lived cache. When
	// the operator turns it on, every account launches on Northflank and the
	// Fly queue is bypassed without restarting the API.
	forcedNorthflank := a.forceNorthflankLabs(r.Context())
	provider := a.cfg.LabProviderForMode(premium, admin, forcedNorthflank)
	if provider == "" {
		if a.cfg.PaidTier() && !premium && !admin {
			writeError(w, http.StatusForbidden, "upgrade_required",
				"Dedicated lab containers are part of the paid plan. Upgrade to start this lab.")
			return
		}
		writeError(w, http.StatusServiceUnavailable, "lab_hosting_unavailable",
			"Lab hosting is not configured on this deployment yet.")
		return
	}
	if provider == config.ProviderNorthflank {
		if a.northflank == nil || !a.northflank.Enabled() {
			writeError(w, http.StatusServiceUnavailable, "lab_hosting_unavailable",
				"Paid lab hosting is not configured on this deployment yet.")
			return
		}
	} else if a.fly == nil || !a.fly.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "lab_hosting_unavailable",
			"Lab hosting is not configured on this deployment yet.")
		return
	}

	if ok, retry := a.limiter.allow("lab-session:"+user.ID, 6, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(retry.Seconds())+1))
		writeError(w, http.StatusTooManyRequests, "rate_limited",
			"You are starting labs too quickly. Wait a moment and try again.")
		return
	}

	slug := r.PathValue("slug")
	if !slugPattern.MatchString(slug) {
		writeError(w, http.StatusBadRequest, "invalid_slug", "Invalid lab slug.")
		return
	}

	// A launch can take longer than an ordinary request. Keep the request
	// context independent so a browser refresh does not abort a container that
	// is already being created, but still enforce a hard ceiling.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()),
		a.launchBudget(provider))
	defer cancel()

	lab, err := a.store.GetLab(ctx, slug, user.ClientID, admin)
	if err != nil {
		a.fail(w, err)
		return
	}
	plan := planFor(user, now)
	lab.ApplyAccess(now, plan, admin)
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

	ttl := a.cfg.FlyLabTTL
	region := a.cfg.FlyLabRegion
	slots := a.cfg.FlyLabSlots
	if provider == config.ProviderNorthflank {
		// Northflank picks the project's region; no per-service region is set.
		ttl = config.NorthflankLabTTL
		region = ""
		slots = nil

		// Fair-use ceiling for the paid path. Admins are exempt so the
		// operator can always run a lab while debugging.
		if !admin {
			used, err := a.store.MonthlyLabSeconds(ctx, user.ID)
			if err != nil && !errors.Is(err, store.ErrNotFound) {
				slog.Error("read monthly lab usage", "user", user.ID, "err", err)
				writeError(w, http.StatusInternalServerError, "internal_error", "Could not check your lab usage.")
				return
			}
			if used >= a.cfg.MonthlyLabQuotaSeconds {
				writeError(w, http.StatusForbidden, "quota_exceeded", fmt.Sprintf(
					"Monthly lab quota reached: %s of %s used. It resets on %s. Upgrade or wait for the reset to start another paid lab.",
					hoursLabel(used), hoursLabel(a.cfg.MonthlyLabQuotaSeconds), quotaResetLabel(now)))
				return
			}
		}
	}

	session, err := a.store.LeaseLabSession(ctx, store.LabSessionInput{
		UserID:   user.ID,
		LabID:    lab.ID,
		Slug:     lab.Slug,
		Provider: provider,
		Region:   region,
		TTL:      ttl,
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

	if session.Status == "starting" && !session.Launched() {
		// Provision in the background and answer immediately. A Northflank
		// deployment can take up to two minutes, which is longer than the
		// server's write timeout; holding the request would blank the response
		// for every user in an event room. The client polls the session row
		// until it is running. The launch claim is atomic, so a double-click or
		// a second API instance cannot create two services.
		a.launchSessionAsync(session, a.labImage(provider, lab))
	} else if session.Status == "queued" {
		a.wakeLabWorkers()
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
	a.wakeLabWorkers()
	writeJSON(w, http.StatusOK, labSessionPayload{Session: session})
}

func (a *API) writeLabSession(w http.ResponseWriter, session store.LabSession) {
	// A terminal session's slot URL points at whatever machine occupies that
	// slot next, so never hand it back once the session is over.
	if !session.Live() {
		session.PublicURL = ""
	}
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
// image is honoured on Fly as-is. Northflank needs a publicly pullable image, so
// a Fly-registry override is ignored in favour of NORTHFLANK_LAB_IMAGE.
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
	return a.cfg.FlyLabImage
}

// launchFlyLabSession is the only place a Fly machine is created. The launch
// claim is an atomic UPDATE, so a double-click, the queue promoter, and a second
// API instance cannot all launch the same session.
func (a *API) launchFlyLabSession(ctx context.Context, session store.LabSession, image string) (store.LabSession, error) {
	if session.Provider != "" && session.Provider != config.ProviderFly {
		return session, errors.New("fly launcher received a non-fly session")
	}
	if session.MachineID != "" {
		return session, nil
	}
	claimed, ok, err := a.store.ClaimLabSessionLaunch(ctx, session.ID, a.launchClaimAge(session.Provider))
	if err != nil {
		return session, err
	}
	if !ok {
		// Someone else owns the launch. Return the freshest state rather than
		// creating a duplicate machine.
		current, err := a.store.LabSessionByID(ctx, session.ID, session.UserID)
		if err != nil {
			return session, err
		}
		return current, nil
	}

	if image == "" {
		image = a.cfg.FlyLabImage
	}
	accessToken, err := a.sessionAccessToken(ctx, claimed)
	if err != nil {
		a.failLaunch(ctx, claimed, "could not prepare the session access token")
		return claimed, err
	}
	// The slot is reserved in Postgres before this point, so any machine still
	// running in the app is stale: a failed create whose response was lost, or
	// a machine whose database update never landed. Removing it first prevents
	// two live machines behind the same slot URL from serving different flags.
	if err := a.clearSlot(ctx, claimed.SlotApp); err != nil {
		a.failLaunch(ctx, claimed, "could not clear the lab slot")
		return claimed, err
	}

	rawFlag, flagHash := newLabFlag(claimed.Slug)
	if err := a.store.SetLabSessionFlag(ctx, claimed.ID, flagHash); err != nil {
		a.failLaunch(ctx, claimed, "could not store the session flag")
		return claimed, err
	}

	spec := fly.MachineSpec{
		App:          claimed.SlotApp,
		Name:         machineName(claimed.ID),
		Region:       claimed.Region,
		Image:        image,
		MemoryMB:     a.cfg.FlyLabMemoryMB,
		CPUs:         a.cfg.FlyLabCPUs,
		InternalPort: 8080,
		TTL:          a.cfg.FlyLabTTL,
		Env:          labEnvironment(rawFlag, accessToken, claimed, a.cfg.FlyLabTTL),
	}

	machine, err := a.fly.CreateMachine(ctx, spec)
	if err != nil {
		a.failLaunch(ctx, claimed, "machine create failed")
		return claimed, fmt.Errorf("create machine: %w", err)
	}
	if machine.ID == "" {
		a.failLaunch(ctx, claimed, "machine create returned no id")
		return claimed, errors.New("fly returned an empty machine id")
	}

	machine, err = a.fly.WaitForState(ctx, claimed.SlotApp, machine.ID, "started", a.cfg.FlyStartTimeout)
	if err != nil {
		// Never leave a half-started machine billing or occupying the slot.
		a.destroyFlyMachine(context.WithoutCancel(ctx), claimed.SlotApp, machine.ID)
		a.failLaunch(ctx, claimed, "machine did not reach started")
		return claimed, fmt.Errorf("wait for machine: %w", err)
	}

	publicURL := sessionURL(slotURL(claimed.SlotApp), claimed, accessToken)
	running, err := a.store.MarkLabSessionRunning(ctx, claimed.ID, store.RunningLabSession{
		Provider:  config.ProviderFly,
		MachineID: machine.ID,
		PublicURL: publicURL,
	}, a.cfg.FlyLabTTL)
	if err != nil {
		a.destroyFlyMachine(context.WithoutCancel(ctx), claimed.SlotApp, machine.ID)
		a.failLaunch(ctx, claimed, "could not record the running machine")
		return claimed, err
	}

	slog.Info("lab session started",
		"session", running.ID, "user", running.UserID, "slug", running.Slug,
		"provider", running.Provider, "slot", running.SlotApp, "machine", running.MachineID)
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

	accessToken, err := a.sessionAccessToken(ctx, claimed)
	if err != nil {
		a.failLaunch(ctx, claimed, "could not prepare the session access token")
		return claimed, err
	}

	rawFlag, flagHash := newLabFlag(claimed.Slug)
	if err := a.store.SetLabSessionFlag(ctx, claimed.ID, flagHash); err != nil {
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
		Env:          labEnvironment(rawFlag, accessToken, claimed, config.NorthflankLabTTL),
		HealthPath:   readinessPathFor(accessToken),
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
		PublicURL: sessionURL(ready.URL, claimed, accessToken),
	}, config.NorthflankLabTTL)
	if err != nil {
		a.destroyNorthflankService(context.WithoutCancel(ctx), a.cfg.NorthflankProjectID, serviceID)
		a.failLaunch(ctx, claimed, "could not record the northflank deployment")
		return claimed, err
	}

	slog.Info("lab session started",
		"session", running.ID, "user", running.UserID, "slug", running.Slug,
		"provider", running.Provider, "service", running.NorthflankServiceID)
	return running, nil
}

// clearSlot removes machines left behind by a previous failed launch. The slot
// lease is exclusive at this point, so anything still in the app is orphaned.
// Failing closed is intentional: creating a second machine in a slot that
// still has one would let the Fly proxy mix two sessions behind one URL.
func (a *API) clearSlot(ctx context.Context, app string) error {
	machines, err := a.fly.ListMachines(ctx, app)
	if err != nil {
		return fmt.Errorf("list slot machines: %w", err)
	}
	for _, machine := range machines {
		if machine.ID == "" {
			continue
		}
		if err := a.fly.DestroyMachine(ctx, app, machine.ID); err != nil &&
			!errors.Is(err, fly.ErrMachineNotFound) {
			return fmt.Errorf("destroy stale machine %s: %w", machine.ID, err)
		}
		slog.Warn("removed stale slot machine", "app", app, "machine", machine.ID)
	}
	return nil
}

func (a *API) failLaunch(ctx context.Context, session store.LabSession, reason string) {
	if err := a.store.FailLabSession(ctx, session.ID, reason); err != nil {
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

// promoteQueuedLabs fills free Fly slots from the queue. Northflank sessions
// never queue, so this loop is intentionally Fly-only. It runs in every API
// instance; the advisory lock in the store makes the operation single-writer.
func (a *API) promoteQueuedLabs(ctx context.Context) bool {
	if !a.cfg.FlyLabsEnabled() || a.fly == nil || !a.fly.Enabled() {
		return false
	}
	promoted := false
	for i := 0; i < len(a.cfg.FlyLabSlots); i++ {
		session, ok, err := a.store.ClaimNextQueuedLabSession(ctx, a.cfg.FlyLabSlots, a.cfg.FlyLabTTL)
		if err != nil {
			slog.Error("promote queued lab", "err", err)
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
			image = a.cfg.FlyLabImage
		}

		launchCtx, cancel := context.WithTimeout(ctx, a.cfg.FlyStartTimeout+30*time.Second)
		_, err = a.launchFlyLabSession(launchCtx, session, image)
		cancel()
		if err != nil {
			slog.Error("promoted lab launch failed", "session", session.ID, "err", err)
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

	flyOn := a.fly != nil && a.fly.Enabled()
	northflankOn := a.northflank != nil && a.northflank.Enabled()
	if !flyOn && !northflankOn {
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
		a.reapFlyMachines(ctx, sessions, now)
	}
	if northflankOn {
		a.reapNorthflankServices(ctx, sessions)
	}
	return len(sessions) > 0
}

func (a *API) reapFlyMachines(ctx context.Context, sessions []store.LabSession, now time.Time) {
	activeMachines := map[string]string{}
	for _, session := range sessions {
		if session.Provider == config.ProviderNorthflank || session.MachineID == "" {
			continue
		}
		activeMachines[session.MachineID] = session.SlotApp
	}

	seen := map[string]bool{}
	listed := map[string]bool{}
	for _, app := range a.cfg.FlyLabSlots {
		machines, err := a.fly.ListMachines(ctx, app)
		if err != nil {
			slog.Error("reaper list machines", "app", app, "err", err)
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

			if age > a.cfg.FlyLabTTL {
				if err := a.fly.DestroyMachine(ctx, app, machine.ID); err != nil &&
					!errors.Is(err, fly.ErrMachineNotFound) {
					slog.Error("reaper destroy old machine", "app", app, "machine", machine.ID, "err", err)
				} else {
					slog.Warn("reaper destroyed old machine", "app", app, "machine", machine.ID, "age", age)
				}
				continue
			}
			if _, live := activeMachines[machine.ID]; !live && age > labOrphanGrace {
				if err := a.fly.DestroyMachine(ctx, app, machine.ID); err != nil &&
					!errors.Is(err, fly.ErrMachineNotFound) {
					slog.Error("reaper destroy orphan", "app", app, "machine", machine.ID, "err", err)
				} else {
					slog.Warn("reaper destroyed orphan machine", "app", app, "machine", machine.ID)
				}
			}
		}
	}

	// A machine that auto_destroy removed is already gone. Close the database
	// row so the slot can be leased again.
	for _, session := range sessions {
		if session.Provider == config.ProviderNorthflank || session.MachineID == "" {
			continue
		}
		if listed[session.SlotApp] && !seen[session.MachineID] {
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
	if a.fly == nil || !a.fly.Enabled() {
		return errors.New("fly is not configured")
	}
	err := a.fly.DestroyMachine(ctx, session.SlotApp, session.MachineID)
	if errors.Is(err, fly.ErrMachineNotFound) {
		return nil
	}
	return err
}

func (a *API) destroyFlyMachine(ctx context.Context, app, machineID string) {
	if a.fly == nil || !a.fly.Enabled() || machineID == "" {
		return
	}
	if err := a.fly.DestroyMachine(ctx, app, machineID); err != nil &&
		!errors.Is(err, fly.ErrMachineNotFound) {
		slog.Error("cleanup fly machine", "app", app, "machine", machineID, "err", err)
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

func labEnvironment(rawFlag, accessToken string, session store.LabSession, ttl time.Duration) map[string]string {
	env := map[string]string{
		"LAB_FLAG":        rawFlag,
		"LAB_TTL_SECONDS": strconv.Itoa(int(ttl / time.Second)),
		"LAB_SESSION":     session.ID,
		"LAB_USER":        session.UserID,
		"LAB_SLUG":        session.Slug,
	}
	if accessToken != "" {
		env["LAB_TOKEN"] = accessToken
	}
	return env
}

// sessionAccessToken returns the per-session URL token for terminal wrapper
// labs. The empty string means the lab is an ordinary HTTP lab with no gate.
func (a *API) sessionAccessToken(ctx context.Context, session store.LabSession) (string, error) {
	required, err := a.store.RuntimeTokenRequiredBySlug(ctx, session.Slug)
	if err != nil {
		return "", fmt.Errorf("access token requirement: %w", err)
	}
	if !required {
		return "", nil
	}
	return newLabAccessToken()
}

// newLabAccessToken returns a 32-character hex token. It is handed to the
// container as LAB_TOKEN and appended to the public URL; only the container
// and the operator's own session URL ever see it.
func newLabAccessToken() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// withAccessToken appends the wrapper token to a lab URL. The image's gate
// rejects any request that does not carry it.
func withAccessToken(rawURL, token string) string {
	if token == "" {
		return rawURL
	}
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return rawURL
	}
	query := parsed.Query()
	query.Set("token", token)
	parsed.RawQuery = query.Encode()
	return parsed.String()
}

// sessionURL stamps a lab URL with the session and lab identity. Every free
// session in a slot shares one hostname, so without this an old tab, bookmark
// or cached URL can reopen whichever lab ran there before. The lab images
// ignore the extra query parameters.
func sessionURL(rawURL string, session store.LabSession, token string) string {
	withToken := withAccessToken(rawURL, token)
	parsed, err := url.Parse(withToken)
	if err != nil {
		return withToken
	}
	query := parsed.Query()
	query.Set("lab", session.Slug)
	query.Set("session", session.ID)
	parsed.RawQuery = query.Encode()
	return parsed.String()
}

// readinessPathFor picks the Northflank probe path. A wrapper lab answers 403
// on "/" without the session token, so the probe must use the open /healthz
// route or the deployment never reports ready.
func readinessPathFor(accessToken string) string {
	if accessToken == "" {
		return ""
	}
	return "/healthz"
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

func slotURL(app string) string {
	return "https://" + strings.TrimSpace(app) + ".fly.dev"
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
