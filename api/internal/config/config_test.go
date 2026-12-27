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

func TestFlyPaidLabSlotsAreDedupedAndCapped(t *testing.T) {
	raw := ""
	for i := 0; i < maxFlyPaidLabSlots+10; i++ {
		if raw != "" {
			raw += ","
		}
		raw += "paid-slot-" + itoa(i)
	}
	raw = "paid-slot-0," + raw
	got := flyPaidLabSlots(raw)
	if len(got) != maxFlyPaidLabSlots {
		t.Fatalf("paid slots = %d, want %d", len(got), maxFlyPaidLabSlots)
	}
	seen := map[string]bool{}
	for _, slot := range got {
		if seen[slot] {
			t.Fatalf("duplicate paid slot %q", slot)
		}
		seen[slot] = true
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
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

func TestFlyPaidLabsEnabledRequiresAllConfig(t *testing.T) {
	base := Config{
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabImage: "registry.fly.io/paid-lab:latest",
		FlyPaidLabSlots: []string{"paid-slot-1"},
	}
	if !base.FlyPaidLabsEnabled() {
		t.Fatal("complete paid config should be enabled")
	}

	missingToken := base
	missingToken.FlyPaidAPIToken = ""
	if missingToken.FlyPaidLabsEnabled() {
		t.Fatal("missing token should disable the paid pool")
	}

	missingImage := base
	missingImage.FlyPaidLabImage = ""
	if missingImage.FlyPaidLabsEnabled() {
		t.Fatal("missing image should disable the paid pool")
	}

	missingSlots := base
	missingSlots.FlyPaidLabSlots = nil
	if missingSlots.FlyPaidLabsEnabled() {
		t.Fatal("missing slots should disable the paid pool")
	}

	// The shared lab image is a valid fallback for the paid pool.
	fallback := Config{
		FlyLabImage:     "registry.fly.io/lab:latest",
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabSlots: []string{"paid-slot-1"},
	}
	if !fallback.FlyPaidLabsEnabled() {
		t.Fatal("shared FlyLabImage should enable the paid pool")
	}
	if fallback.FlyPaidImage() != "registry.fly.io/lab:latest" {
		t.Fatalf("FlyPaidImage fallback = %q", fallback.FlyPaidImage())
	}
	if base.FlyPaidImage() != "registry.fly.io/paid-lab:latest" {
		t.Fatalf("FlyPaidImage override = %q", base.FlyPaidImage())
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
		t.Fatal("missing API key should disable the legacy path")
	}

	missingProject := base
	missingProject.NorthflankProjectID = ""
	if missingProject.NorthflankLabsEnabled() {
		t.Fatal("missing project should disable the legacy path")
	}

	missingImage := base
	missingImage.NorthflankLabImage = ""
	if missingImage.NorthflankLabsEnabled() {
		t.Fatal("missing image should disable the legacy path")
	}
}

func TestLabProviderForRoutesByTier(t *testing.T) {
	both := Config{
		AppTier:             "free",
		FlyAPIToken:         "fly-token",
		FlyLabImage:         "registry.fly.io/lab:latest",
		FlyLabSlots:         []string{"slot-1"},
		FlyPaidAPIToken:     "paid-token",
		FlyPaidLabSlots:     []string{"paid-slot-1"},
		NorthflankAPIKey:    "nf-token",
		NorthflankProjectID: "project-1",
		NorthflankLabImage:  "ghcr.io/example/lab:latest",
	}
	freeOnly := Config{
		AppTier:     "free",
		FlyAPIToken: "fly-token",
		FlyLabImage: "registry.fly.io/lab:latest",
		FlyLabSlots: []string{"slot-1"},
	}
	paidOnly := Config{
		AppTier:         "free",
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabSlots: []string{"paid-slot-1"},
		FlyLabImage:     "registry.fly.io/lab:latest",
	}

	tests := []struct {
		name    string
		cfg     Config
		premium bool
		admin   bool
		want    string
	}{
		{name: "free account uses the free pool", cfg: both, want: ProviderFly},
		{name: "paying account uses the paid org pool", cfg: both, premium: true, want: ProviderFlyPaid},
		{name: "admin uses the paid org pool", cfg: both, admin: true, want: ProviderFlyPaid},
		{name: "paid account fails closed without a paid pool", cfg: freeOnly, premium: true, want: ""},
		{name: "admin fails closed without a paid pool", cfg: freeOnly, admin: true, want: ""},
		{name: "free account fails closed without a free pool", cfg: paidOnly, want: ""},
		{name: "paid-only tier rejects free accounts", cfg: paidOnly, want: ""},
		{
			name: "paid-only tier routes paying accounts to the paid pool",
			cfg: Config{
				AppTier:         "paid",
				FlyPaidAPIToken: "paid-token",
				FlyPaidLabSlots: []string{"paid-slot-1"},
				FlyLabImage:     "registry.fly.io/lab:latest",
			},
			premium: true,
			want:    ProviderFlyPaid,
		},
		{
			name: "legacy Northflank config never receives new sessions",
			cfg: Config{
				AppTier:             "free",
				NorthflankAPIKey:    "nf-token",
				NorthflankProjectID: "project-1",
				NorthflankLabImage:  "ghcr.io/example/lab:latest",
			},
			premium: true,
			want:    "",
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

func TestEventOverrideAndPoolBudgetDefaults(t *testing.T) {
	zero := Config{}
	if defaultFlyPaidMonthlyPoolHours != 200 {
		t.Fatalf("default pool hours = %d, want 200", defaultFlyPaidMonthlyPoolHours)
	}
	if got := zero.PaidPoolMonthlyPoolSeconds(); got != 200*3600 {
		t.Fatalf("default paid pool budget = %d, want %d", got, 200*3600)
	}
	if got := zero.EventOverrideMaxDuration(); got != defaultEventOverrideMaxMinutes*time.Minute {
		t.Fatalf("default event override = %s, want %s", got, defaultEventOverrideMaxMinutes*time.Minute)
	}

	custom := Config{FlyPaidMonthlyPoolHours: 25, EventOverrideMaxMinutes: 90}
	if got := custom.PaidPoolMonthlyPoolSeconds(); got != 25*3600 {
		t.Fatalf("custom paid pool budget = %d, want %d", got, 25*3600)
	}
	if got := custom.EventOverrideMaxDuration(); got != 90*time.Minute {
		t.Fatalf("custom event override = %s, want %s", got, 90*time.Minute)
	}

	invalid := Config{FlyPaidMonthlyPoolHours: -5, EventOverrideMaxMinutes: -1}
	if got := invalid.PaidPoolMonthlyPoolSeconds(); got != defaultFlyPaidMonthlyPoolHours*3600 {
		t.Fatalf("negative paid pool budget = %d, want default", got)
	}
	if got := invalid.EventOverrideMaxDuration(); got != defaultEventOverrideMaxMinutes*time.Minute {
		t.Fatalf("negative event override = %s, want default", got)
	}
}

func TestLabProviderForEventOverride(t *testing.T) {
	both := Config{
		AppTier:             "free",
		FlyAPIToken:         "fly-token",
		FlyLabImage:         "registry.fly.io/lab:latest",
		FlyLabSlots:         []string{"slot-1"},
		FlyPaidAPIToken:     "paid-token",
		FlyPaidLabSlots:     []string{"paid-slot-1"},
		NorthflankAPIKey:    "nf-token",
		NorthflankProjectID: "project-1",
		NorthflankLabImage:  "ghcr.io/example/lab:latest",
	}

	// Without an override a free account stays on the personal free org.
	if got := both.LabProviderForEvent(false, false, false); got != ProviderFly {
		t.Fatalf("unforced free provider = %q, want %q", got, ProviderFly)
	}
	// An active admin event override routes free accounts to the paid pool.
	if got := both.LabProviderForEvent(false, false, true); got != ProviderFlyPaid {
		t.Fatalf("override free provider = %q, want %q", got, ProviderFlyPaid)
	}
	// Paying accounts use the paid pool either way.
	if got := both.LabProviderForEvent(true, false, true); got != ProviderFlyPaid {
		t.Fatalf("override paid provider = %q, want %q", got, ProviderFlyPaid)
	}
	// Without a configured paid pool the override falls back to the free pool.
	freeOnly := Config{
		AppTier:     "free",
		FlyAPIToken: "fly-token",
		FlyLabImage: "registry.fly.io/lab:latest",
		FlyLabSlots: []string{"slot-1"},
	}
	if got := freeOnly.LabProviderForEvent(false, false, true); got != ProviderFly {
		t.Fatalf("override without paid pool = %q, want %q", got, ProviderFly)
	}
	// The override never bypasses the paid-only deployment gate.
	paidOnly := Config{
		AppTier:         "paid",
		FlyAPIToken:     "fly-token",
		FlyLabImage:     "registry.fly.io/lab:latest",
		FlyLabSlots:     []string{"slot-1"},
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabSlots: []string{"paid-slot-1"},
	}
	if got := paidOnly.LabProviderForEvent(false, false, true); got != "" {
		t.Fatalf("paid-only tier override free provider = %q, want empty", got)
	}
}

func TestFlyPoolSeparatesOrganisations(t *testing.T) {
	cfg := Config{
		FlyAPIToken:        "free-token",
		FlyLabImage:        "registry.fly.io/free:latest",
		FlyLabSlots:        []string{"free-1", "free-2", "free-3"},
		FlyLabRegion:       "sin",
		FlyLabMemoryMB:     256,
		FlyLabCPUs:         1,
		FlyLabTTL:          35 * time.Minute,
		FlyPaidAPIToken:    "paid-token",
		FlyPaidLabImage:    "registry.fly.io/paid:latest",
		FlyPaidLabSlots:    []string{"paid-1", "paid-2"},
		FlyPaidLabRegion:   "fra",
		FlyPaidLabMemoryMB: 512,
		FlyPaidLabCPUs:     1,
		FlyPaidLabTTL:      90 * time.Minute,
	}

	free, ok := cfg.FlyPool(ProviderFly)
	if !ok || free.Provider != ProviderFly || len(free.Slots) != 3 || free.Slots[0] != "free-1" ||
		free.Region != "sin" || free.MemoryMB != 256 || free.TTL != 35*time.Minute ||
		free.Image != "registry.fly.io/free:latest" {
		t.Fatalf("free pool = %+v (ok=%v)", free, ok)
	}
	paid, ok := cfg.FlyPool(ProviderFlyPaid)
	if !ok || paid.Provider != ProviderFlyPaid || len(paid.Slots) != 2 || paid.Slots[0] != "paid-1" ||
		paid.Region != "fra" || paid.MemoryMB != 512 || paid.TTL != 90*time.Minute ||
		paid.Image != "registry.fly.io/paid:latest" {
		t.Fatalf("paid pool = %+v (ok=%v)", paid, ok)
	}
	if _, ok := cfg.FlyPool(ProviderNorthflank); ok {
		t.Fatal("northflank must not be a Fly pool")
	}

	all := cfg.AllFlySlots()
	want := []string{"free-1", "free-2", "free-3", "paid-1", "paid-2"}
	if len(all) != len(want) {
		t.Fatalf("AllFlySlots = %v, want %v", all, want)
	}
	for i := range want {
		if all[i] != want[i] {
			t.Fatalf("AllFlySlots = %v, want %v", all, want)
		}
	}
}

func TestVPNHubEnabledRequiresURLAndToken(t *testing.T) {
	base := Config{VPNHubURL: "https://skeler-vpn-hub.fly.dev", VPNHubControlToken: "0123456789abcdef"}
	if !base.VPNHubEnabled() {
		t.Fatal("complete hub config should be enabled")
	}
	noURL := base
	noURL.VPNHubURL = ""
	if noURL.VPNHubEnabled() {
		t.Fatal("missing URL should disable the hub")
	}
	noToken := base
	noToken.VPNHubControlToken = ""
	if noToken.VPNHubEnabled() {
		t.Fatal("missing token should disable the hub")
	}
	shortToken := base
	shortToken.VPNHubControlToken = "too-short"
	if shortToken.VPNHubEnabled() {
		t.Fatal("short token should disable the hub")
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
	if got := cfg.LabStartTimeout(ProviderFlyPaid); got != 90*time.Second {
		t.Fatalf("fly_paid timeout = %s", got)
	}
	if got := cfg.LabStartTimeout(ProviderNorthflank); got != 120*time.Second {
		t.Fatalf("northflank timeout = %s", got)
	}
}
