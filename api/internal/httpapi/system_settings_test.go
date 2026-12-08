package httpapi

import (
	"testing"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
	"github.com/skelersecurity/skeler-labs/internal/store"
)

func TestSettingsCacheServesFreshValuesUntilTTL(t *testing.T) {
	var cache systemSettingsCache
	now := time.Now()
	if _, fresh := cache.read(now); fresh {
		t.Fatal("empty cache must not report a fresh value")
	}

	cache.store(true)
	if v, fresh := cache.read(now); !fresh || !v {
		t.Fatalf("fresh cache = (%v, %v), want (true, true)", v, fresh)
	}

	// A stale entry still returns the last known value, flagged as stale so the
	// caller refreshes it from the database.
	if v, fresh := cache.read(now.Add(settingsCacheTTL + time.Second)); fresh || !v {
		t.Fatalf("expired cache = (%v, %v), want (true, false)", v, fresh)
	}

	cache.store(false)
	if v, fresh := cache.read(time.Now()); !fresh || v {
		t.Fatalf("refreshed cache = (%v, %v), want (false, true)", v, fresh)
	}
}

func TestSettingsPayloadParsesForceFlag(t *testing.T) {
	api := &API{cfg: config.Config{
		FlyAPIToken:         "fly-token",
		FlyLabImage:         "registry.fly.io/lab:latest",
		FlyLabSlots:         []string{"slot-1"},
		NorthflankAPIKey:    "nf-token",
		NorthflankProjectID: "project-1",
		NorthflankLabImage:  "ghcr.io/example/lab:latest",
	}}
	payload := api.settingsPayload(map[string]string{
		store.SettingForceNorthflankLabs: "TRUE",
	})
	if !payload.Settings[store.SettingForceNorthflankLabs] {
		t.Fatal("force flag should parse case-insensitively")
	}
	if !payload.NorthflankConfigured || !payload.FlyConfigured {
		t.Fatalf("configured flags = (%v, %v), want both true",
			payload.NorthflankConfigured, payload.FlyConfigured)
	}

	empty := api.settingsPayload(nil)
	if empty.Settings[store.SettingForceNorthflankLabs] {
		t.Fatal("missing setting must default to false")
	}
}
