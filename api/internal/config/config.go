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

	// AppTier selects which hosting path this deployment serves. "free" (the
	// default) keeps free accounts on the Fly slot queue and, when Northflank
	// is configured, gives paying accounts a dedicated Northflank container.
	// "paid" turns the deployment into a paid-only host: only premium accounts
	// (and admins) may start sessions, and every session uses Northflank.
	AppTier string

	// Fly hosts the disposable lab Machines. Lab hosting is disabled unless
	// both FlyAPIToken and FlyLabImage are set and at least one slot app is
	// configured. Slots are pre-created apps with shared IPv4/IPv6, never apps
	// created per session.
	FlyAPIToken     string
	FlyAPIBaseURL   string
	FlyLabImage     string
	FlyLabSlots     []string
	FlyLabRegion    string
	FlyLabMemoryMB  int
	FlyLabCPUs      int
	FlyLabTTL       time.Duration
	FlyStartTimeout time.Duration
	// FlyQueueEstimate is the advertised wait per queued session. It is only a
	// hint; the allocator still hands out real slots as they free up.
	FlyQueueEstimate time.Duration

	// Northflank hosts dedicated paid labs. Each session becomes one short
	// lived deployment service created from a public image. It is disabled
	// unless the API key, project and image are all configured.
	NorthflankAPIKey         string
	NorthflankAPIBaseURL     string
	NorthflankProjectID      string
	NorthflankLabImage       string
	NorthflankDeploymentPlan string
	NorthflankLabInstances   int
	NorthflankStartTimeout   time.Duration

	// MonthlyLabQuotaSeconds is the fair-use ceiling for paid lab time in one
	// calendar month. Accounts that reach it are refused new Northflank
	// sessions until the counter resets, so a single account cannot drain the
	// hosting credits.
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

// NorthflankLabTTL is the hard lifetime of a paid lab container. It is fixed in
// code rather than read from the environment: a fair-use cap only means
// something if a misconfigured deployment cannot extend it.
const NorthflankLabTTL = 35 * time.Minute

// Hosting providers used by lab_sessions.provider and the routing helpers.
const (
	ProviderFly        = "fly"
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

		FlyAPIToken:      strings.TrimSpace(os.Getenv("FLY_API_TOKEN")),
		FlyAPIBaseURL:    env("FLY_API_BASE_URL", "https://api.machines.dev/v1"),
		FlyLabImage:      strings.TrimSpace(os.Getenv("FLY_LAB_IMAGE")),
		FlyLabSlots:      flyLabSlots(os.Getenv("FLY_LAB_SLOTS")),
		FlyLabRegion:     env("FLY_LAB_REGION", "sin"),
		FlyLabMemoryMB:   envInt("FLY_LAB_MEMORY_MB", 256),
		FlyLabCPUs:       envInt("FLY_LAB_CPUS", 1),
		FlyLabTTL:        time.Duration(envInt("FLY_LAB_TTL_SECONDS", 2100)) * time.Second,
		FlyStartTimeout:  time.Duration(envInt("FLY_LAB_START_TIMEOUT_SECONDS", 90)) * time.Second,
		FlyQueueEstimate: time.Duration(envInt("FLY_LAB_QUEUE_ESTIMATE_SECONDS", 300)) * time.Second,

		AppTier:                  strings.ToLower(env("APP_TIER", "free")),
		NorthflankAPIKey:         firstEnv("NORTHFLANK_API_KEY", "NPRTHFLANK_API", "NOTHFLANK_API"),
		NorthflankAPIBaseURL:     env("NORTHFLANK_API_BASE_URL", "https://api.northflank.com/v1"),
		NorthflankProjectID:      strings.TrimSpace(os.Getenv("NORTHFLANK_PROJECT_ID")),
		NorthflankLabImage:       strings.TrimSpace(os.Getenv("NORTHFLANK_LAB_IMAGE")),
		NorthflankDeploymentPlan: env("NORTHFLANK_DEPLOYMENT_PLAN", "nf-compute-20"),
		NorthflankLabInstances:   envInt("NORTHFLANK_LAB_INSTANCES", 1),
		NorthflankStartTimeout:   time.Duration(envInt("NORTHFLANK_START_TIMEOUT_SECONDS", 120)) * time.Second,

		MonthlyLabQuotaSeconds: envInt("MONTHLY_LAB_QUOTA_SECONDS", 180000),

		PingramAPIKey:            strings.TrimSpace(os.Getenv("PINGRAM_API_KEY")),
		PingramAPIBaseURL:        env("PINGRAM_API_BASE_URL", "https://api.pingram.io"),
		PingramOTPType:           env("PINGRAM_OTP_TYPE", "otp"),
		PingramSender:            strings.TrimSpace(os.Getenv("PINGRAM_SENDER")),
		RequirePhoneVerification: env("PHONE_VERIFICATION_REQUIRED", "false") == "true",
	}
}

// FlyLabsEnabled reports whether the API can create and manage lab machines.
func (c Config) FlyLabsEnabled() bool {
	return c.FlyAPIToken != "" && c.FlyLabImage != "" && len(c.FlyLabSlots) > 0
}

// NorthflankLabsEnabled reports whether paid, dedicated lab containers can be
// created. An empty project or image keeps the paid path disabled instead of
// failing every launch.
func (c Config) NorthflankLabsEnabled() bool {
	return c.NorthflankAPIKey != "" &&
		c.NorthflankProjectID != "" &&
		c.NorthflankLabImage != ""
}

// PaidTier reports whether this deployment is a paid-only host. Free accounts
// are then rejected with an upgrade message instead of being placed on the Fly
// queue.
func (c Config) PaidTier() bool {
	return c.AppTier == "paid"
}

// LabProviderFor chooses the hosting provider for one account. On the default
// free tier, paying accounts bypass the Fly queue and get a dedicated
// Northflank container when the paid path is configured; everyone else uses a
// Fly slot. On a paid-only deployment, only premium accounts and admins are
// routed, and always to Northflank.
func (c Config) LabProviderFor(premium, admin bool) string {
	return c.LabProviderForMode(premium, admin, false)
}

// LabProviderForMode is LabProviderFor with the admin portal's event-mode
// switch. forceNorthflank is read from system_settings and cached by the API,
// so flipping it takes effect without a restart. When it is on and Northflank
// is configured, every account is routed there and Fly is bypassed entirely.
func (c Config) LabProviderForMode(premium, admin, forceNorthflank bool) string {
	paid := premium || admin
	northflank := c.NorthflankLabsEnabled()

	if forceNorthflank {
		// Event mode must never fall back to Fly. If Northflank is not
		// configured the launch is refused rather than silently routed to the
		// queue the operator asked to bypass. The admin endpoint already
		// refuses to enable the switch in that state.
		if northflank {
			return ProviderNorthflank
		}
		return ""
	}

	if c.PaidTier() {
		if paid && northflank {
			return ProviderNorthflank
		}
		return ""
	}

	if paid && northflank {
		return ProviderNorthflank
	}
	if c.FlyLabsEnabled() {
		return ProviderFly
	}
	return ""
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

// maxFlyLabSlots is a hard safety cap, not just a default. The Fly Free plan
// only includes three concurrent Machines; a fourth launch can start billing
// the whole account. Keep the cap in code so a misconfigured environment
// cannot exceed the free allowance.
const maxFlyLabSlots = 3

func flyLabSlots(raw string) []string {
	parts := splitList(raw)
	out := make([]string, 0, min(len(parts), maxFlyLabSlots))
	seen := map[string]bool{}
	for _, slot := range parts {
		if seen[slot] {
			continue
		}
		seen[slot] = true
		out = append(out, slot)
		if len(out) == maxFlyLabSlots {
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
