// Command migrate applies every pending SQL migration and exits. Useful for CI
// or for seeding a fresh Neon branch without starting the API.
package main

import (
	"context"
	"log/slog"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/migrate"
)

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stdout, nil)))

	cfg := config.Load()
	if cfg.DatabaseURL == "" {
		slog.Error("DATABASE_URL is required")
		os.Exit(1)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	pool, err := pgxpool.New(ctx, cfg.DatabaseURL)
	if err != nil {
		slog.Error("database pool", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	if err := pool.Ping(ctx); err != nil {
		slog.Error("database unreachable", "err", err)
		os.Exit(1)
	}

	applied, err := migrate.Apply(ctx, pool)
	if err != nil {
		slog.Error("migration failed", "err", err)
		os.Exit(1)
	}
	if len(applied) == 0 {
		slog.Info("no pending migrations")
		return
	}
	for _, name := range applied {
		slog.Info("applied", "migration", name)
	}
}
