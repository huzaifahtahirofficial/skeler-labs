package httpapi

import (
	"testing"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/config"
)

func TestSettingsPayloadReportsPaidPool(t *testing.T) {
	api := &API{cfg: config.Config{
		FlyAPIToken:               "free-token",
		FlyLabImage:               "ghcr.io/example/web:latest",
		FlyLabSlots:               []string{"skeler-lab-slot-1", "skeler-lab-slot-2", "skeler-lab-slot-3"},
		FlyLabMonthlyPoolHours:    100,
		FlyPaidAPIToken:           "paid-token",
		FlyPaidLabImage:           "registry.fly.io/paid:latest",
		FlyPaidLabSlots:           []string{"paid-1", "paid-2"},
		FlyPaidMonthlyPoolHours:   25,
		EventOverrideMaxMinutes:   90,
		PaidMaxConcurrentSessions: 40,
		NorthflankAPIKey:          "nf-token",
		NorthflankProjectID:       "project-1",
		NorthflankLabImage:        "ghcr.io/example/lab:latest",
	}}
	payload := api.settingsPayload()
	if !payload.FlyConfigured {
		t.Fatal("free web pool should be reported configured")
	}
	if payload.FreePoolSlots != 3 {
		t.Fatalf("free pool slots = %d, want 3", payload.FreePoolSlots)
	}
	if payload.FreePoolMonthlySeconds != 100*3600 {
		t.Fatalf("free pool monthly seconds = %d, want %d", payload.FreePoolMonthlySeconds, 100*3600)
	}
	if !payload.FlyPaidConfigured {
		t.Fatal("paid pool should be reported configured")
	}
	if payload.PaidPoolSlots != 2 {
		t.Fatalf("paid pool slots = %d, want 2", payload.PaidPoolSlots)
	}
	if payload.PaidPoolMonthlySeconds != 25*3600 {
		t.Fatalf("paid pool monthly seconds = %d, want %d", payload.PaidPoolMonthlySeconds, 25*3600)
	}
	if payload.EventOverrideMaxMinutes != 90 {
		t.Fatalf("event override max minutes = %d, want 90", payload.EventOverrideMaxMinutes)
	}
	if payload.PaidMaxConcurrentSessions != 40 {
		t.Fatalf("paid max concurrent = %d, want 40", payload.PaidMaxConcurrentSessions)
	}

	empty := (&API{}).settingsPayload()
	if empty.FlyConfigured {
		t.Fatalf("empty config reported the free pool live: %+v", empty)
	}
	if empty.FreePoolSlots != 0 {
		t.Fatalf("empty free pool slots = %+v", empty)
	}
	if empty.FreePoolMonthlySeconds != (config.Config{}).FreePoolMonthlyPoolSeconds() {
		t.Fatalf("empty free pool budget = %d, want default %d",
			empty.FreePoolMonthlySeconds, (config.Config{}).FreePoolMonthlyPoolSeconds())
	}
	if empty.FlyPaidConfigured {
		t.Fatalf("empty config reported the paid pool live: %+v", empty)
	}
	if empty.PaidPoolSlots != 0 {
		t.Fatalf("empty pool slots = %+v", empty)
	}
	if empty.PaidPoolMonthlySeconds != (config.Config{}).PaidPoolMonthlyPoolSeconds() {
		t.Fatalf("empty paid pool budget = %d, want default %d",
			empty.PaidPoolMonthlySeconds, (config.Config{}).PaidPoolMonthlyPoolSeconds())
	}
	if empty.EventOverrideMaxMinutes != int((8*time.Hour)/time.Minute) {
		t.Fatalf("empty event override max = %d, want 480", empty.EventOverrideMaxMinutes)
	}
	if empty.PaidMaxConcurrentSessions != 23 {
		t.Fatalf("empty paid max concurrent = %d, want 23", empty.PaidMaxConcurrentSessions)
	}
}

func TestAdminSettingsWithNilStoreReportsConfigGuard(t *testing.T) {
	api := &API{cfg: config.Config{
		FlyAPIToken:             "free-token",
		FlyLabImage:             "ghcr.io/example/web:latest",
		FlyLabSlots:             []string{"skeler-lab-slot-1", "skeler-lab-slot-2"},
		FlyLabMonthlyPoolHours:  50,
		FlyPaidAPIToken:         "paid-token",
		FlyPaidLabImage:         "registry.fly.io/paid:latest",
		FlyPaidLabSlots:         []string{"paid-1"},
		FlyPaidMonthlyPoolHours: 10,
	}}
	payload := api.adminSettings(t.Context())
	if !payload.FlyConfigured {
		t.Fatal("free web pool should be reported configured")
	}
	if payload.FreePoolSlots != 2 {
		t.Fatalf("free pool slots = %d, want 2", payload.FreePoolSlots)
	}
	if payload.FreePoolMonthlySeconds != 50*3600 {
		t.Fatalf("free pool monthly seconds = %d, want %d", payload.FreePoolMonthlySeconds, 50*3600)
	}
	if payload.FreeLiveSessions != 0 {
		t.Fatalf("nil-store free live sessions = %d, want 0", payload.FreeLiveSessions)
	}
	if payload.FreePoolBudgetReached {
		t.Fatal("free pool budget must not be reached without usage")
	}
	if !payload.FlyPaidConfigured {
		t.Fatal("paid pool should be reported configured")
	}
	if payload.PaidPoolMonthlySeconds != 10*3600 {
		t.Fatalf("paid pool monthly seconds = %d, want %d", payload.PaidPoolMonthlySeconds, 10*3600)
	}
	if payload.PaidMaxConcurrentSessions != 23 {
		t.Fatalf("default paid max concurrent = %d, want 23", payload.PaidMaxConcurrentSessions)
	}
	if payload.PaidLiveSessions != 0 {
		t.Fatalf("nil-store live sessions = %d, want 0", payload.PaidLiveSessions)
	}
	if payload.EventOverrideActive {
		t.Fatal("override must be off without a stored expiry")
	}
	if payload.ServerTime == "" {
		t.Fatal("server time should be populated")
	}
}
