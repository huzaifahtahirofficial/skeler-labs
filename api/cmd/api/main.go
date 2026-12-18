package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/httpapi"
	"github.com/skelersecurity/skeler-labs/internal/migrate"
	"github.com/skelersecurity/skeler-labs/internal/store"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	})))

	cfg := config.Load()
	if cfg.DatabaseURL == "" {
		slog.Error("DATABASE_URL is required")
		os.Exit(1)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		slog.Error("invalid DATABASE_URL", "err", err)
		os.Exit(1)
	}
	poolCfg.MaxConns = int32(cfg.DBMaxConns)
	// Keep no idle connections warm: Managed Postgres bills compute while a connection is
	// active, and a pool that reconnects to hold a minimum wakes it on a timer.
	poolCfg.MinConns = 0
	poolCfg.MaxConnIdleTime = 30 * time.Second
	poolCfg.MaxConnLifetime = 30 * time.Minute
	poolCfg.HealthCheckPeriod = time.Minute

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		slog.Error("database pool", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	pingCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := pool.Ping(pingCtx); err != nil {
		slog.Error("database unreachable", "err", err)
		os.Exit(1)
	}
	slog.Info("database connected")

	st := store.New(pool)

	if cfg.AutoMigrate {
		applied, err := migrate.Apply(ctx, pool)
		if err != nil {
			slog.Error("migrations failed", "err", err)
			os.Exit(1)
		}
		if len(applied) == 0 {
			slog.Info("migrations up to date")
		} else {
			slog.Info("migrations applied", "files", applied)
		}
	}

	if err := st.EnsureAdmin(ctx, cfg.BootstrapAdminEmail, cfg.BootstrapAdminPassword); err != nil {
		slog.Error("bootstrap admin failed", "err", err)
	} else {
		slog.Info("bootstrap administrator ready", "email", cfg.BootstrapAdminEmail)
	}

	// Sweep receipts that outlived their retention window. Startup runs the
	// sweep unconditionally; ordinary reads use a throttled variant.
	if removed, err := st.PurgePaymentReceipts(ctx); err != nil {
		slog.Error("payment receipt purge failed", "err", err)
	} else if removed > 0 {
		slog.Info("payment receipts purged", "count", removed)
	}

	srv := &http.Server{
		Addr:              cfg.Addr,
		Handler:           httpapi.New(st, cfg),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	serverErr := make(chan error, 1)
	go func() {
		slog.Info("api listening", "addr", cfg.Addr, "env", cfg.Environment, "version", cfg.Version)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serverErr <- err
		}
	}()

	select {
	case <-ctx.Done():
		slog.Info("shutdown requested")
	case err := <-serverErr:
		slog.Error("server failed", "err", err)
	}

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		slog.Error("graceful shutdown failed", "err", err)
	}
	slog.Info("api stopped")
}
