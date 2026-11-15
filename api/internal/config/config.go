// Package config loads runtime configuration from the environment.
package config

import (
	"bufio"
	"os"
	"strings"
)

// Config is the complete runtime configuration for the API.
type Config struct {
	Addr           string
	Environment    string
	DatabaseURL    string
	AllowedOrigins []string
	AutoMigrate    bool
	Version        string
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
}

// Load reads configuration from the process environment, falling back to a
// local .env file when one exists. Existing environment variables always win.
func Load() Config {
	loadDotEnv(".env")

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
	}
}

func env(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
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
