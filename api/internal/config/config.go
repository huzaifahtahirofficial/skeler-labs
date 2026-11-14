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
	// BootstrapAdminEmail/BootstrapAdminPassword create the initial
	// administrator on startup when the account does not exist yet. The
	// password is only used at creation time and is never reset on restart.
	BootstrapAdminEmail    string
	BootstrapAdminPassword string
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
		AutoMigrate: env("AUTO_MIGRATE", "true") == "true",
		Version:     version,
		AdminToken:  strings.TrimSpace(os.Getenv("ADMIN_TOKEN")),
		// Bootstrap credentials must come from the environment; never bake a
		// real account into the repository. Empty values simply skip seeding.
		BootstrapAdminEmail:    strings.TrimSpace(os.Getenv("BOOTSTRAP_ADMIN_EMAIL")),
		BootstrapAdminPassword: strings.TrimSpace(os.Getenv("BOOTSTRAP_ADMIN_PASSWORD")),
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
