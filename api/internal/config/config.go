// Package config loads runtime configuration from the environment.
package config

import (
	"bufio"
	"os"
	"strconv"
	"strings"
	"time"
)

// Config is the complete runtime configuration for the API.
type Config struct {
	Addr           string
	Environment    string
	DatabaseURL    string
	AllowedOrigins []string
	AutoMigrate    bool
	Version        string
	// DBMaxConns caps the pgx pool. Event launches fan out many short queries
	// at once, so the ceiling is configurable instead of a fixed small number.
	DBMaxConns int
	// AdminToken guards every /api/admin route for automation. Accounts with
	// the admin role can also use the portal through their session.
	AdminToken string
	// MaintenanceToken is a narrower credential for the scheduled jobs that
	// purge receipts and flush the mail outbox. It is accepted only on those
	// two endpoints, so leaking it cannot reach the rest of the admin portal.
	MaintenanceToken string
	// BootstrapAdminEmail/BootstrapAdminPassword create the initial
	// administrator on startup when the account does not exist yet. The
	// password is only used at creation time and is never reset on restart.
	BootstrapAdminEmail    string
	BootstrapAdminPassword string

	// PublicWebURL builds the links inside transactional email. It is the
	// public frontend, not the API host.
	PublicWebURL string
	// MailFrom is the envelope sender shown in inboxes. MailAdmin receives the
	// new-receipt alerts.
	MailFrom  string
	MailAdmin string
	// MailRelayURL points at the Vercel mail function. Render's free web
	// services cannot open outbound SMTP connections, so production posts the
	// message over HTTPS; the function talks SMTP to the mailbox.
	MailRelayURL    string
	MailRelaySecret string
	// SMTP settings are the local/dev fallback, or the direct path when the API
	// runs somewhere that allows outbound submission.
	SMTPHost string
	SMTPPort string
	SMTPUser string
	SMTPPass string

	// R2 is the private object store for lab payloads. The four credential
	// values are required together; leaving them empty disables uploads and
	// presigned downloads while keeping externally hosted download_url entries
	// working. Jurisdiction is optional: set it to "eu" or "fedramp" when the
	// bucket was created in that Cloudflare jurisdiction.
	R2AccountID       string
	R2AccessKeyID     string
	R2SecretAccessKey string
	R2Bucket          string
	R2Jurisdiction    string

	// FlyStartTimeout bounds how long a paid Fly Machine may take to reach the
	// started state. FlyQueueEstimate is the advertised wait per queued session;
	// it is only a hint, the allocator still hands out real slots as they free up.
	FlyStartTimeout  time.Duration
	FlyQueueEstimate time.Duration

	// FlyPaid hosts every VPN lab Machine in the SkelerSecurity organisation.
	// Paying accounts (premium or admin) are routed here, plus free accounts
	// during an admin-enabled event override, so VPN usage cost is billed to
	// that org only. It has its own token, slot apps and TTL, and is disabled
	// unless the token, an image and at least one slot app are configured.
	FlyPaidAPIToken    string
	FlyPaidAPIBaseURL  string
	FlyPaidLabImage    string
	FlyPaidLabSlots    []string
	FlyPaidLabRegion   string
	FlyPaidLabMemoryMB int
	FlyPaidLabCPUs     int
	FlyPaidLabTTL      time.Duration

	// Fly is the personal-org pool that hosts free Web labs. Those labs run
	// entirely in the browser over a public HTTPS sslip.io link and never join
	// the WireGuard hub, so their cost is capped separately by
	// FLY_LAB_MONTHLY_POOL_HOURS to stay inside Fly's included usage.
	FlyAPIToken            string
	FlyAPIBaseURL          string
	FlyLabImage            string
	FlyLabSlots            []string
	FlyLabSlotHosts        map[string]string
	FlyLabRegion           string
	FlyLabMemoryMB         int
	FlyLabCPUs             int
	FlyLabTTL              time.Duration
	FlyLabMonthlyPoolHours int

	// EventOverrideMaxMinutes caps a temporary event window that routes free
	// accounts to the paid Fly pool for a demo or workshop. The override is
	// off by default, stored in Postgres with an expiry timestamp and can only
	// be set from the admin portal.
	EventOverrideMaxMinutes int

	// FlyPaidMonthlyPoolHours is an aggregate safety ceiling on machine uptime
	// billed to the SkelerSecurity org in one calendar month. Per-account fair
	// use still applies; this guard caps total paid-pool spend if a reaper or
	// queue fails, and refuses new paid launches once reached.
	FlyPaidMonthlyPoolHours int

	// PaidMaxConcurrentSessions bounds how many paid Fly lab sessions may be
	// starting or running at once. Fly's org machine limit stopped launches at
	// 23 live lab machines plus the hub even though 50 slot apps exist, so
	// launches queue at this cap instead of failing with a Fly 422.
	PaidMaxConcurrentSessions int

	// VPNHubURL is the base HTTPS URL of the shared WireGuard hub in the
	// SkelerSecurity org (for example https://skeler-vpn-hub.fly.dev:8443) and
	// VPNHubControlToken authenticates the control API. Lab launches fail
	// closed unless both are configured.
	VPNHubURL          string
	VPNHubControlToken string

	// Northflank is legacy: plan v7 drops it from new-session routing. The
	// credentials and client stay so sessions created before the cutover can
	// still be reaped and destroyed.
	NorthflankAPIKey         string
	NorthflankAPIBaseURL     string
	NorthflankProjectID      string
	NorthflankLabImage       string
	NorthflankDeploymentPlan string
	NorthflankLabInstances   int
	NorthflankStartTimeout   time.Duration

	// MonthlyLabQuotaSeconds is the fair-use ceiling for paid lab time in one
	// calendar month. Accounts that reach it are refused new paid sessions
	// until the counter resets, so a single account cannot drain the hosting
	// credits. Plan v7 caps included lab hours at 40h per month.
	MonthlyLabQuotaSeconds int

	// Pingram delivers phone one-time codes. The notification type is a
	// category created in the Pingram dashboard; an empty API key disables SMS
	// and leaves phone verification unavailable rather than silently letting
	// accounts through.
	PingramAPIKey     string
	PingramAPIBaseURL string
	PingramOTPType    string
	PingramSender     string
	// RequirePhoneVerification gates lab launches on a verified phone number.
	// It is off by default: verifying a US/Canada number is an optional perk
	// that adds a free week of Pro, not a launch requirement. The variable was
	// renamed from REQUIRE_PHONE_VERIFICATION so an old "true" left in a
	// dashboard cannot silently bring the mandatory gate back.
	RequirePhoneVerification bool
}

// NorthflankLabTTL is the hard lifetime of a legacy Northflank lab container.
// It is fixed in code rather than read from the environment: a fair-use cap
// only means something if a misconfigured deployment cannot extend it.
const NorthflankLabTTL = 35 * time.Minute

// Hosting providers used by lab_sessions.provider and the routing helpers.
// ProviderFly is the personal-org pool for free browser Web labs; ProviderFlyPaid
// is the SkelerSecurity org pool used for VPN labs.
const (
	ProviderFly        = "fly"
	ProviderFlyPaid    = "fly_paid"
	ProviderNorthflank = "northflank"
)

// Load reads configuration from the process environment, falling back to
// .env.local and then .env when they exist. Existing environment variables
// always win, and .env.local takes precedence over .env. Parent-directory
// candidates keep a repository-root .env.local working when the API is started
// from the api directory.
func Load() Config {
	loadDotEnv(".env.local")
	loadDotEnv("../.env.local")
	loadDotEnv(".env")
	loadDotEnv("../.env")

	version := os.Getenv("APP_VERSION")
	if version == "" {
		version = "1.0.0"
	}

	return Config{
		Addr:        ":" + env("PORT", "8080"),
		Environment: env("APP_ENV", "development"),
		DatabaseURL: os.Getenv("DATABASE_URL"),
		AllowedOrigins: splitList(env(
			"ALLOWED_ORIGINS",
			"http://localhost:3000,http://127.0.0.1:3000,http://localhost:5500,http://127.0.0.1:5500",
		)),
		AutoMigrate:      env("AUTO_MIGRATE", "true") == "true",
		Version:          version,
		DBMaxConns:       clampInt(envInt("DB_MAX_CONNS", 20), 4, 60),
		AdminToken:       strings.TrimSpace(os.Getenv("ADMIN_TOKEN")),
		MaintenanceToken: strings.TrimSpace(os.Getenv("MAINTENANCE_TOKEN")),
		// Bootstrap credentials must come from the environment; never bake a
		// real account into the repository. Empty values simply skip seeding.
		BootstrapAdminEmail:    strings.TrimSpace(os.Getenv("BOOTSTRAP_ADMIN_EMAIL")),
		BootstrapAdminPassword: strings.TrimSpace(os.Getenv("BOOTSTRAP_ADMIN_PASSWORD")),

		PublicWebURL:    strings.TrimRight(env("PUBLIC_WEB_URL", "https://skelerlabs.vercel.app"), "/"),
		MailFrom:        env("MAIL_FROM", "Skeler Labs <skelerlabs@skelersecurity.com>"),
		MailAdmin:       env("MAIL_ADMIN", "skelerlabs@skelersecurity.com"),
		MailRelayURL:    strings.TrimSpace(os.Getenv("MAIL_RELAY_URL")),
		MailRelaySecret: strings.TrimSpace(os.Getenv("MAIL_RELAY_SECRET")),
		SMTPHost:        strings.TrimSpace(os.Getenv("SMTP_HOST")),
		SMTPPort:        env("SMTP_PORT", "465"),
		SMTPUser:        strings.TrimSpace(os.Getenv("SMTP_USER")),
		SMTPPass:        os.Getenv("SMTP_PASS"),

		R2AccountID:       strings.TrimSpace(os.Getenv("R2_ACCOUNT_ID")),
		R2AccessKeyID:     strings.TrimSpace(os.Getenv("R2_ACCESS_KEY_ID")),
		R2SecretAccessKey: strings.TrimSpace(os.Getenv("R2_SECRET_ACCESS_KEY")),
		R2Bucket:          strings.TrimSpace(os.Getenv("R2_BUCKET")),
		R2Jurisdiction:    strings.TrimSpace(os.Getenv("R2_JURISDICTION")),

		FlyStartTimeout:  time.Duration(envInt("FLY_LAB_START_TIMEOUT_SECONDS", 90)) * time.Second,
		FlyQueueEstimate: time.Duration(envInt("FLY_LAB_QUEUE_ESTIMATE_SECONDS", 300)) * time.Second,

		FlyAPIToken:            strings.TrimSpace(os.Getenv("FLY_API_TOKEN")),
		FlyAPIBaseURL:          env("FLY_API_BASE_URL", "https://api.machines.dev/v1"),
		FlyLabImage:            strings.TrimSpace(os.Getenv("FLY_LAB_IMAGE")),
		FlyLabSlots:            flyLabSlots(os.Getenv("FLY_LAB_SLOTS")),
		FlyLabSlotHosts:        parseLabSlotHosts(os.Getenv("FLY_LAB_SLOT_HOSTS")),
		FlyLabRegion:           env("FLY_LAB_REGION", defaultFlyLabRegion),
		FlyLabMemoryMB:         envInt("FLY_LAB_MEMORY_MB", defaultFlyLabMemoryMB),
		FlyLabCPUs:             envInt("FLY_LAB_CPUS", defaultFlyLabCPUs),
		FlyLabTTL:              time.Duration(envInt("FLY_LAB_TTL_SECONDS", int(defaultFlyLabTTL/time.Second))) * time.Second,
		FlyLabMonthlyPoolHours: envInt("FLY_LAB_MONTHLY_POOL_HOURS", defaultFlyLabMonthlyPoolHours),

		FlyPaidAPIToken:    strings.TrimSpace(os.Getenv("FLY_PAID_API_TOKEN")),
		FlyPaidAPIBaseURL:  env("FLY_PAID_API_BASE_URL", "https://api.machines.dev/v1"),
		FlyPaidLabImage:    strings.TrimSpace(os.Getenv("FLY_PAID_LAB_IMAGE")),
		FlyPaidLabSlots:    flyPaidLabSlots(os.Getenv("FLY_PAID_LAB_SLOTS")),
		FlyPaidLabRegion:   env("FLY_PAID_LAB_REGION", "fra"),
		FlyPaidLabMemoryMB: envInt("FLY_PAID_LAB_MEMORY_MB", 512),
		FlyPaidLabCPUs:     envInt("FLY_PAID_LAB_CPUS", 1),
		FlyPaidLabTTL:      time.Duration(envInt("FLY_PAID_LAB_TTL_SECONDS", 5400)) * time.Second,

		EventOverrideMaxMinutes: envInt("EVENT_PAID_OVERRIDE_MAX_MINUTES", 480),
		FlyPaidMonthlyPoolHours: envInt("FLY_PAID_MONTHLY_POOL_HOURS", defaultFlyPaidMonthlyPoolHours),
		PaidMaxConcurrentSessions: clampInt(
			envInt("PAID_MAX_CONCURRENT_SESSIONS", defaultPaidMaxConcurrentSessions),
			1, maxFlyPaidLabSlots),

		VPNHubURL:          strings.TrimRight(strings.TrimSpace(os.Getenv("VPN_HUB_URL")), "/"),
		VPNHubControlToken: strings.TrimSpace(os.Getenv("VPN_HUB_CONTROL_TOKEN")),

		NorthflankAPIKey:         firstEnv("NORTHFLANK_API_KEY", "NPRTHFLANK_API", "NOTHFLANK_API"),
		NorthflankAPIBaseURL:     env("NORTHFLANK_API_BASE_URL", "https://api.northflank.com/v1"),
		NorthflankProjectID:      strings.TrimSpace(os.Getenv("NORTHFLANK_PROJECT_ID")),
		NorthflankLabImage:       strings.TrimSpace(os.Getenv("NORTHFLANK_LAB_IMAGE")),
		NorthflankDeploymentPlan: env("NORTHFLANK_DEPLOYMENT_PLAN", "nf-compute-20"),
		NorthflankLabInstances:   envInt("NORTHFLANK_LAB_INSTANCES", 1),
		NorthflankStartTimeout:   time.Duration(envInt("NORTHFLANK_START_TIMEOUT_SECONDS", 120)) * time.Second,

		MonthlyLabQuotaSeconds: envInt("MONTHLY_LAB_QUOTA_SECONDS", 144000),

		PingramAPIKey:            strings.TrimSpace(os.Getenv("PINGRAM_API_KEY")),
		PingramAPIBaseURL:        env("PINGRAM_API_BASE_URL", "https://api.pingram.io"),
		PingramOTPType:           env("PINGRAM_OTP_TYPE", "otp"),
		PingramSender:            strings.TrimSpace(os.Getenv("PINGRAM_SENDER")),
		RequirePhoneVerification: env("PHONE_VERIFICATION_REQUIRED", "false") == "true",
	}
}

// FlyPaidImage is the image paid-org machines run. A dedicated override is
// preferred because the SkelerSecurity org pulls from its own registry; each
// lab's runtime_image normally wins over this pool default.
func (c Config) FlyPaidImage() string {
	return c.FlyPaidLabImage
}

// FlyLabsEnabled reports whether the personal free Web pool can create
// machines.
func (c Config) FlyLabsEnabled() bool {
	return c.FlyAPIToken != "" && c.FlyLabImage != "" && len(c.FlyLabSlots) > 0
}

// IsFlyProvider reports whether provider is one of the two Fly pools.
func IsFlyProvider(provider string) bool {
	return provider == ProviderFly || provider == ProviderFlyPaid
}

// FlyPaidLabsEnabled reports whether the SkelerSecurity Fly pool can create
// machines.
func (c Config) FlyPaidLabsEnabled() bool {
	return c.FlyPaidAPIToken != "" && c.FlyPaidLabImage != "" && len(c.FlyPaidLabSlots) > 0
}

// VPNHubEnabled reports whether VPN lab launches can register with the shared
// hub. Both the URL and a non-trivial token are required; otherwise VPN labs
// fail closed at launch.
func (c Config) VPNHubEnabled() bool {
	return c.VPNHubURL != "" && len(c.VPNHubControlToken) >= 16
}

// AllFlySlots returns the paid pool slots. VPN addressing indexes this list, so
// every lab address comes from the SkelerSecurity org's slots. Free Web slots
// stay out of it because those labs never join the WireGuard network.
func (c Config) AllFlySlots() []string {
	return c.FlyPaidLabSlots
}

// FlyPool is the per-organisation Fly configuration used by launch, queue
// promotion, the reaper and teardown.
type FlyPool struct {
	Provider string
	Slots    []string
	Region   string
	Image    string
	MemoryMB int
	CPUs     int
	TTL      time.Duration
}

// FlyPool returns the pool for provider and whether it is fully configured.
func (c Config) FlyPool(provider string) (FlyPool, bool) {
	switch provider {
	case ProviderFly:
		if !c.FlyLabsEnabled() {
			return FlyPool{}, false
		}
		return FlyPool{
			Provider: ProviderFly,
			Slots:    c.FlyLabSlots,
			Region:   c.FlyLabRegion,
			Image:    c.FlyLabImage,
			MemoryMB: c.FlyLabMemoryMB,
			CPUs:     c.FlyLabCPUs,
			TTL:      c.FlyLabTTL,
		}, true
	case ProviderFlyPaid:
		if !c.FlyPaidLabsEnabled() {
			return FlyPool{}, false
		}
		return FlyPool{
			Provider: ProviderFlyPaid,
			Slots:    c.FlyPaidLabSlots,
			Region:   c.FlyPaidLabRegion,
			Image:    c.FlyPaidImage(),
			MemoryMB: c.FlyPaidLabMemoryMB,
			CPUs:     c.FlyPaidLabCPUs,
			TTL:      c.FlyPaidLabTTL,
		}, true
	default:
		return FlyPool{}, false
	}
}

// NorthflankLabsEnabled reports whether legacy Northflank services can be
// managed. New sessions never route here; the setting only gates reaping and
// destroying sessions created before the Fly-paid cutover.
func (c Config) NorthflankLabsEnabled() bool {
	return c.NorthflankAPIKey != "" &&
		c.NorthflankProjectID != "" &&
		c.NorthflankLabImage != ""
}

// LabProviderFor chooses the hosting provider for one account. Paying accounts
// (premium or admin) run on the SkelerSecurity paid pool; free accounts get no
// hosted machine unless an admin-enabled event override is active. The pool
// fails closed: when it is not configured nobody gets a host.
func (c Config) LabProviderFor(premium, admin bool) string {
	return c.LabProviderForEvent(premium, admin, false)
}

// LabProviderForEvent adds the temporary event override used for demos and
// workshops. When eventOverride is true and the paid pool is configured, free
// accounts are routed to the paid pool until the stored override expiry passes.
// Paying accounts still fail closed without a paid pool, and the override never
// sends anyone to a free or legacy Northflank host.
func (c Config) LabProviderForEvent(premium, admin, eventOverride bool) string {
	if (premium || admin || eventOverride) && c.FlyPaidLabsEnabled() {
		return ProviderFlyPaid
	}
	return ""
}

// LabProviderForLab routes a launch to a pool. Paying accounts and event
// overrides use the paid VPN pool. Otherwise a free account gets the personal
// free pool only for browser Web labs that play without a VPN; network labs
// stay paid. Both pools fail closed when not configured.
func (c Config) LabProviderForLab(premium, admin, eventOverride, freeWeb bool) string {
	if premium || admin {
		if c.FlyPaidLabsEnabled() {
			return ProviderFlyPaid
		}
		return ""
	}
	if eventOverride && c.FlyPaidLabsEnabled() {
		return ProviderFlyPaid
	}
	if freeWeb && c.FlyLabsEnabled() {
		return ProviderFly
	}
	return ""
}

// FreePoolMonthlyPoolSeconds is the personal-org safety ceiling in seconds for
// free Web machines. A zero/negative value falls back to the default, sized to
// keep usage inside Fly's $5 monthly included credit.
func (c Config) FreePoolMonthlyPoolSeconds() int {
	hours := c.FlyLabMonthlyPoolHours
	if hours <= 0 {
		hours = defaultFlyLabMonthlyPoolHours
	}
	return hours * 3600
}

// PaidPoolMonthlyPoolSeconds is the aggregate paid-pool safety ceiling in
// seconds. A zero/negative value falls back to the default ceiling so a
// misconfigured environment cannot disable the guard.
func (c Config) PaidPoolMonthlyPoolSeconds() int {
	hours := c.FlyPaidMonthlyPoolHours
	if hours <= 0 {
		hours = defaultFlyPaidMonthlyPoolHours
	}
	return hours * 3600
}

// PaidConcurrencyCap is the number of paid Fly lab sessions allowed to be
// starting or running at once. A zero/negative value falls back to the default
// cap so a misconfigured environment cannot disable the guard.
func (c Config) PaidConcurrencyCap() int {
	limit := c.PaidMaxConcurrentSessions
	if limit <= 0 {
		limit = defaultPaidMaxConcurrentSessions
	}
	if limit > maxFlyPaidLabSlots {
		limit = maxFlyPaidLabSlots
	}
	return limit
}

// EventOverrideMaxDuration bounds how long one admin override can route free
// accounts to the paid pool.
func (c Config) EventOverrideMaxDuration() time.Duration {
	minutes := c.EventOverrideMaxMinutes
	if minutes <= 0 {
		minutes = defaultEventOverrideMaxMinutes
	}
	return time.Duration(minutes) * time.Minute
}

// LabStartTimeout is the advertised launch window for the chosen provider.
func (c Config) LabStartTimeout(provider string) time.Duration {
	if provider == ProviderNorthflank {
		return c.NorthflankStartTimeout
	}
	return c.FlyStartTimeout
}

func envInt(key string, fallback int) int {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return fallback
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return fallback
	}
	return n
}

// clampInt keeps a value inside a safe range. Used for pool sizing, where a
// huge typo would exhaust the database's own connection limit.
func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func env(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

// firstEnv returns the first non-empty environment variable among keys. This
// keeps legacy/local aliases working without exposing their values.
func firstEnv(keys ...string) string {
	for _, key := range keys {
		if v := strings.TrimSpace(os.Getenv(key)); v != "" {
			return v
		}
	}
	return ""
}

// maxFlyLabSlots bounds the personal free Web pool. The old free org had three
// slot apps; a typo must not turn it into an unbounded paid-org spend.
const maxFlyLabSlots = 3

// maxFlyPaidLabSlots bounds the paid pool. Paid slot apps are pre-created in
// the SkelerSecurity org, so the ceiling is only a typo guard.
const maxFlyPaidLabSlots = 200

const (
	defaultFlyLabRegion     = "sin"
	defaultFlyLabMemoryMB   = 256
	defaultFlyLabCPUs       = 1
	defaultFlyLabTTL        = 30 * time.Minute
	// 1600h of a 256MB shared-cpu-1x machine is about $4.85 at Fly's $2.19/mo
	// rate, keeping the personal org inside its $5 monthly included credit.
	defaultFlyLabMonthlyPoolHours = 1600
)

// Safety defaults used when the corresponding environment variables are unset
// or invalid.
const (
	defaultEventOverrideMaxMinutes = 480 // 8 hours
	// 200h covers the first event; raise toward ~4,800h for 200 paying users.
	defaultFlyPaidMonthlyPoolHours = 200
	// Fly's Developer org accepted 23 live lab machines plus the hub before
	// returning 422 "organization has reached its machine limit".
	defaultPaidMaxConcurrentSessions = 23
)

func flyLabSlots(raw string) []string {
	return parseLabSlots(raw, maxFlyLabSlots)
}

func flyPaidLabSlots(raw string) []string {
	return parseLabSlots(raw, maxFlyPaidLabSlots)
}

// parseLabSlotHosts reads FLY_LAB_SLOT_HOSTS as comma-separated app=host
// pairs so a rebuilt free slot app can point at its current sslip.io or
// custom hostname without a code change. An app without an entry falls back
// to its default host map or <app>.fly.dev.
func parseLabSlotHosts(raw string) map[string]string {
	hosts := map[string]string{}
	for _, part := range splitList(raw) {
		app, host, ok := strings.Cut(part, "=")
		if !ok {
			continue
		}
		app = strings.TrimSpace(app)
		host = strings.TrimSpace(host)
		host = strings.TrimPrefix(host, "https://")
		host = strings.TrimPrefix(host, "http://")
		host = strings.TrimSuffix(strings.TrimSpace(host), "/")
		if app == "" || host == "" || strings.ContainsAny(host, "/ \t") {
			continue
		}
		hosts[app] = host
	}
	return hosts
}

func parseLabSlots(raw string, limit int) []string {
	parts := splitList(raw)
	out := make([]string, 0, min(len(parts), limit))
	seen := map[string]bool{}
	for _, slot := range parts {
		if seen[slot] {
			continue
		}
		seen[slot] = true
		out = append(out, slot)
		if len(out) == limit {
			break
		}
	}
	return out
}

func splitList(raw string) []string {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// loadDotEnv is a deliberately small .env reader: KEY=VALUE, # comments,
// optional single or double quotes. It never overwrites real env vars.
func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		value = strings.Trim(value, `"'`)
		if key == "" {
			continue
		}
		if _, exists := os.LookupEnv(key); !exists {
			_ = os.Setenv(key, value)
		}
	}
}
