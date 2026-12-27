package httpapi

import (
	"testing"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
)

func TestSettingsPayloadReportsFlyPools(t *testing.T) {
	api := &API{cfg: config.Config{
		FlyAPIToken:             "fly-token",
		FlyLabImage:             "registry.fly.io/lab:latest",
		FlyLabSlots:             []string{"slot-1", "slot-2", "slot-3"},
		FlyPaidAPIToken:         "paid-token",
		FlyPaidLabSlots:         []string{"paid-1", "paid-2"},
		FlyPaidMonthlyPoolHours: 25,
		EventOverrideMaxMinutes: 90,
		NorthflankAPIKey:        "nf-token",
		NorthflankProjectID:     "project-1",
		NorthflankLabImage:      "ghcr.io/example/lab:latest",
	}}
	payload := api.settingsPayload()
	if !payload.FlyConfigured || !payload.FlyPaidConfigured {
		t.Fatalf("configured flags = (%v, %v), want both true",
			payload.FlyConfigured, payload.FlyPaidConfigured)
	}
	if payload.FreePoolSlots != 3 || payload.PaidPoolSlots != 2 {
		t.Fatalf("pool slots = (%d, %d), want (3, 2)",
			payload.FreePoolSlots, payload.PaidPoolSlots)
	}
	if payload.PaidPoolMonthlySeconds != 25*3600 {
		t.Fatalf("paid pool monthly seconds = %d, want %d", payload.PaidPoolMonthlySeconds, 25*3600)
	}
	if payload.EventOverrideMaxMinutes != 90 {
		t.Fatalf("event override max minutes = %d, want 90", payload.EventOverrideMaxMinutes)
	}

	empty := (&API{}).settingsPayload()
	if empty.FlyConfigured || empty.FlyPaidConfigured {
		t.Fatalf("empty config reported pools live: %+v", empty)
	}
	if empty.FreePoolSlots != 0 || empty.PaidPoolSlots != 0 {
		t.Fatalf("empty pool slots = %+v", empty)
	}
	if empty.PaidPoolMonthlySeconds != (config.Config{}).PaidPoolMonthlyPoolSeconds() {
		t.Fatalf("empty paid pool budget = %d, want default %d",
			empty.PaidPoolMonthlySeconds, (config.Config{}).PaidPoolMonthlyPoolSeconds())
	}
	if empty.EventOverrideMaxMinutes != int((8*time.Hour)/time.Minute) {
		t.Fatalf("empty event override max = %d, want 480", empty.EventOverrideMaxMinutes)
	}
}

func TestAdminSettingsWithNilStoreReportsConfigGuard(t *testing.T) {
	api := &API{cfg: config.Config{
		FlyPaidAPIToken:         "paid-token",
		FlyPaidLabImage:         "registry.fly.io/paid:latest",
		FlyPaidLabSlots:         []string{"paid-1"},
		FlyPaidMonthlyPoolHours: 10,
	}}
	payload := api.adminSettings(t.Context())
	if !payload.FlyPaidConfigured {
		t.Fatal("paid pool should be reported configured")
	}
	if payload.PaidPoolMonthlySeconds != 10*3600 {
		t.Fatalf("paid pool monthly seconds = %d, want %d", payload.PaidPoolMonthlySeconds, 10*3600)
	}
	if payload.EventOverrideActive {
		t.Fatal("override must be off without a stored expiry")
	}
	if payload.ServerTime == "" {
		t.Fatal("server time should be populated")
	}
}
