package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// settingsCacheTTL bounds how long an instance may serve a stale event-mode
// value after another instance flips it. Five seconds is short enough that a
// switch flipped right before a demo reaches every instance, while keeping the
// per-launch read off the database in the common case.
const settingsCacheTTL = 5 * time.Second

// systemSettingsCache holds the force_northflank_labs value in memory. Reads
// take only the read lock; refreshMu makes sure an expired cache triggers one
// database read instead of one per waiting launch.
type systemSettingsCache struct {
	mu        sync.RWMutex
	forced    bool
	loadedAt  time.Time
	refreshMu sync.Mutex
}

// read returns the cached value and whether it is still fresh.
func (c *systemSettingsCache) read(now time.Time) (bool, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.loadedAt.IsZero() || now.Sub(c.loadedAt) > settingsCacheTTL {
		return c.forced, false
	}
	return c.forced, true
}

// value returns the last known value without checking freshness.
func (c *systemSettingsCache) value() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.forced
}

// store records a value and restarts the freshness window.
func (c *systemSettingsCache) store(forced bool) {
	c.mu.Lock()
	c.forced = forced
	c.loadedAt = time.Now()
	c.mu.Unlock()
}

// forceNorthflankLabs reports the admin portal's event-mode switch. A database
// failure keeps the last known value so a transient outage cannot silently drop
// event routing in the middle of a launch window.
func (a *API) forceNorthflankLabs(ctx context.Context) bool {
	if forced, fresh := a.settings.read(time.Now()); fresh {
		return forced
	}
	a.settings.refreshMu.Lock()
	defer a.settings.refreshMu.Unlock()
	// Another request may have refreshed while this one waited.
	if forced, fresh := a.settings.read(time.Now()); fresh {
		return forced
	}

	raw, err := a.store.SystemSetting(ctx, store.SettingForceNorthflankLabs)
	if err != nil {
		if !errors.Is(err, store.ErrNotFound) {
			slog.Error("read event mode setting", "err", err)
		}
		return a.settings.value()
	}
	forced := strings.EqualFold(strings.TrimSpace(raw), "true")
	a.settings.store(forced)
	return forced
}

type adminSettingsPayload struct {
	Settings             map[string]bool `json:"settings"`
	NorthflankConfigured bool            `json:"northflankConfigured"`
	FlyConfigured        bool            `json:"flyConfigured"`
}

func (a *API) settingsPayload(values map[string]string) adminSettingsPayload {
	return adminSettingsPayload{
		Settings: map[string]bool{
			store.SettingForceNorthflankLabs: strings.EqualFold(values[store.SettingForceNorthflankLabs], "true"),
		},
		NorthflankConfigured: a.cfg.NorthflankLabsEnabled(),
		FlyConfigured:        a.cfg.FlyLabsEnabled(),
	}
}

// handleAdminSettings returns the runtime switches the portal can toggle.
func (a *API) handleAdminSettings(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	values, err := a.store.SystemSettings(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, a.settingsPayload(values))
}

// handleAdminUpdateSettings flips one switch. The key is allowlisted so this
// endpoint cannot be used to write arbitrary settings.
func (a *API) handleAdminUpdateSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Key   string `json:"key"`
		Value bool   `json:"value"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a JSON object with key and value.")
		return
	}
	key := strings.TrimSpace(body.Key)
	if key != store.SettingForceNorthflankLabs {
		writeError(w, http.StatusBadRequest, "unknown_setting", "That setting cannot be changed here.")
		return
	}
	if body.Value && !a.cfg.NorthflankLabsEnabled() {
		writeError(w, http.StatusConflict, "northflank_unconfigured",
			"Northflank is not configured on this API, so event mode cannot route labs there.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	value := "false"
	if body.Value {
		value = "true"
	}
	if err := a.store.SetSystemSetting(ctx, key, value); err != nil {
		a.fail(w, err)
		return
	}
	a.settings.store(body.Value)
	slog.Warn("system setting changed", "key", key, "value", value)

	values, err := a.store.SystemSettings(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, a.settingsPayload(values))
}
