package config

import (
	"testing"
	"time"
)

func TestFlyLabSlotsAreDedupedAndCapped(t *testing.T) {
	got := flyLabSlots("slot-1, slot-1,slot-2, slot-3, slot-4")
	want := []string{"slot-1", "slot-2", "slot-3"}
	if len(got) != len(want) {
		t.Fatalf("slots = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("slots = %v, want %v", got, want)
		}
	}
}

func TestFlyLabsEnabledRequiresAllConfig(t *testing.T) {
	base := Config{
		FlyAPIToken: "token",
		FlyLabImage: "registry.fly.io/lab:latest",
		FlyLabSlots: []string{"slot-1"},
	}
	if !base.FlyLabsEnabled() {
		t.Fatal("complete config should be enabled")
	}

	missingToken := base
	missingToken.FlyAPIToken = ""
	if missingToken.FlyLabsEnabled() {
		t.Fatal("missing token should disable lab hosting")
	}

	missingImage := base
	missingImage.FlyLabImage = ""
	if missingImage.FlyLabsEnabled() {
		t.Fatal("missing image should disable lab hosting")
	}

	missingSlots := base
	missingSlots.FlyLabSlots = nil
	if missingSlots.FlyLabsEnabled() {
		t.Fatal("missing slots should disable lab hosting")
	}
}

func TestNorthflankLabsEnabledRequiresAllConfig(t *testing.T) {
	base := Config{
		NorthflankAPIKey:    "token",
		NorthflankProjectID: "project-1",
		NorthflankLabImage:  "ghcr.io/example/lab:latest",
	}
	if !base.NorthflankLabsEnabled() {
		t.Fatal("complete config should be enabled")
	}

	missingKey := base
	missingKey.NorthflankAPIKey = ""
	if missingKey.NorthflankLabsEnabled() {
		t.Fatal("missing API key should disable paid hosting")
	}

	missingProject := base
	missingProject.NorthflankProjectID = ""
	if missingProject.NorthflankLabsEnabled() {
		t.Fatal("missing project should disable paid hosting")
	}

	missingImage := base
	missingImage.NorthflankLabImage = ""
	if missingImage.NorthflankLabsEnabled() {
		t.Fatal("missing image should disable paid hosting")
	}
}

func TestLabProviderForRoutesByTier(t *testing.T) {
	both := Config{
		AppTier:             "free",
		FlyAPIToken:         "fly-token",
		FlyLabImage:         "registry.fly.io/lab:latest",
		FlyLabSlots:         []string{"slot-1"},
		NorthflankAPIKey:    "nf-token",
		NorthflankProjectID: "project-1",
		NorthflankLabImage:  "ghcr.io/example/lab:latest",
	}

	tests := []struct {
		name    string
		cfg     Config
		premium bool
		admin   bool
		want    string
	}{
		{name: "free account uses Fly queue", cfg: both, want: ProviderFly},
		{name: "paying account bypasses Fly", cfg: both, premium: true, want: ProviderNorthflank},
		{name: "admin bypasses Fly", cfg: both, admin: true, want: ProviderNorthflank},
		{
			name: "free account falls back to Fly when paid path is absent",
			cfg: Config{
				AppTier:     "free",
				FlyAPIToken: "fly-token",
				FlyLabImage: "registry.fly.io/lab:latest",
				FlyLabSlots: []string{"slot-1"},
			},
			want: ProviderFly,
		},
		{
			name: "paid-only tier rejects free accounts",
			cfg: Config{
				AppTier:             "paid",
				FlyAPIToken:         "fly-token",
				FlyLabImage:         "registry.fly.io/lab:latest",
				FlyLabSlots:         []string{"slot-1"},
				NorthflankAPIKey:    "nf-token",
				NorthflankProjectID: "project-1",
				NorthflankLabImage:  "ghcr.io/example/lab:latest",
			},
			want: "",
		},
		{
			name: "paid-only tier routes paying accounts to Northflank",
			cfg: Config{
				AppTier:             "paid",
				NorthflankAPIKey:    "nf-token",
				NorthflankProjectID: "project-1",
				NorthflankLabImage:  "ghcr.io/example/lab:latest",
			},
			premium: true,
			want:    ProviderNorthflank,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.cfg.LabProviderFor(tt.premium, tt.admin); got != tt.want {
				t.Fatalf("provider = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestFirstEnvUsesStandardNameFirst(t *testing.T) {
	t.Setenv("NORTHFLANK_API_KEY", "")
	t.Setenv("NPRTHFLANK_API", "")
	t.Setenv("NOTHFLANK_API", "local-token")

	if got := firstEnv("NORTHFLANK_API_KEY", "NPRTHFLANK_API", "NOTHFLANK_API"); got != "local-token" {
		t.Fatalf("firstEnv = %q, want local-token", got)
	}

	t.Setenv("NORTHFLANK_API_KEY", "standard-token")
	if got := firstEnv("NORTHFLANK_API_KEY", "NPRTHFLANK_API", "NOTHFLANK_API"); got != "standard-token" {
		t.Fatalf("firstEnv = %q, want standard-token", got)
	}
}

func TestLabStartTimeoutFollowsProvider(t *testing.T) {
	cfg := Config{
		FlyStartTimeout:        90 * time.Second,
		NorthflankStartTimeout: 120 * time.Second,
	}
	if got := cfg.LabStartTimeout(ProviderFly); got != 90*time.Second {
		t.Fatalf("fly timeout = %s", got)
	}
	if got := cfg.LabStartTimeout(ProviderNorthflank); got != 120*time.Second {
		t.Fatalf("northflank timeout = %s", got)
	}
}

func TestLabProviderForModeForcesNorthflank(t *testing.T) {
	both := Config{
		AppTier:             "free",
		FlyAPIToken:         "fly-token",
		FlyLabImage:         "registry.fly.io/lab:latest",
		FlyLabSlots:         []string{"slot-1"},
		NorthflankAPIKey:    "nf-token",
		NorthflankProjectID: "project-1",
		NorthflankLabImage:  "ghcr.io/example/lab:latest",
	}

	// Event mode routes a free account to Northflank instead of the Fly queue.
	if got := both.LabProviderForMode(false, false, true); got != ProviderNorthflank {
		t.Fatalf("forced provider = %q, want %q", got, ProviderNorthflank)
	}

	// Without Northflank configured, forcing must not silently fall back to
	// Fly: the operator asked for event routing, so the launch is refused.
	flyOnly := Config{
		AppTier:     "free",
		FlyAPIToken: "fly-token",
		FlyLabImage: "registry.fly.io/lab:latest",
		FlyLabSlots: []string{"slot-1"},
	}
	if got := flyOnly.LabProviderForMode(false, false, true); got != "" {
		t.Fatalf("forced provider without northflank = %q, want empty", got)
	}

	// The plain helper keeps the pre-event behaviour for existing callers.
	if got := both.LabProviderFor(false, false); got != ProviderFly {
		t.Fatalf("unforced free provider = %q, want %q", got, ProviderFly)
	}
}
