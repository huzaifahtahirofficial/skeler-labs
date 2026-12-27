package config

import (
	"testing"
	"time"
)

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

	if base.FlyPaidImage() != "registry.fly.io/paid-lab:latest" {
		t.Fatalf("FlyPaidImage = %q", base.FlyPaidImage())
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

func TestLabProviderForRoutesOnlyPaidAccountsToPaidPool(t *testing.T) {
	paid := Config{
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabImage: "registry.fly.io/paid-lab:latest",
		FlyPaidLabSlots: []string{"paid-slot-1"},
	}
	legacyNorthflank := Config{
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
		{name: "free account gets no provider", cfg: paid, want: ""},
		{name: "paying account uses the paid org pool", cfg: paid, premium: true, want: ProviderFlyPaid},
		{name: "admin uses the paid org pool", cfg: paid, admin: true, want: ProviderFlyPaid},
		{name: "paid account fails closed without a paid pool", cfg: Config{}, premium: true, want: ""},
		{name: "admin fails closed without a paid pool", cfg: Config{}, admin: true, want: ""},
		{name: "legacy Northflank config never receives new sessions", cfg: legacyNorthflank, premium: true, want: ""},
		{name: "free account never reaches Northflank", cfg: legacyNorthflank, want: ""},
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
	paid := Config{
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabImage: "registry.fly.io/paid-lab:latest",
		FlyPaidLabSlots: []string{"paid-slot-1"},
	}

	// Without an override a free account gets no hosted machine.
	if got := paid.LabProviderForEvent(false, false, false); got != "" {
		t.Fatalf("unforced free provider = %q, want empty", got)
	}
	// An active admin event override routes free accounts to the paid pool.
	if got := paid.LabProviderForEvent(false, false, true); got != ProviderFlyPaid {
		t.Fatalf("override free provider = %q, want %q", got, ProviderFlyPaid)
	}
	// Paying accounts use the paid pool either way.
	if got := paid.LabProviderForEvent(true, false, true); got != ProviderFlyPaid {
		t.Fatalf("override paid provider = %q, want %q", got, ProviderFlyPaid)
	}
	// Without a configured paid pool the override fails closed.
	if got := (Config{}).LabProviderForEvent(false, false, true); got != "" {
		t.Fatalf("override without paid pool = %q, want empty", got)
	}
	// The override never routes anyone to legacy Northflank.
	legacy := Config{
		NorthflankAPIKey:    "nf-token",
		NorthflankProjectID: "project-1",
		NorthflankLabImage:  "ghcr.io/example/lab:latest",
	}
	if got := legacy.LabProviderForEvent(false, false, true); got != "" {
		t.Fatalf("override with legacy northflank = %q, want empty", got)
	}
}

func TestFlyPoolIsPaidOrgOnly(t *testing.T) {
	cfg := Config{
		FlyPaidAPIToken:    "paid-token",
		FlyPaidLabImage:    "registry.fly.io/paid:latest",
		FlyPaidLabSlots:    []string{"paid-1", "paid-2"},
		FlyPaidLabRegion:   "fra",
		FlyPaidLabMemoryMB: 512,
		FlyPaidLabCPUs:     1,
		FlyPaidLabTTL:      90 * time.Minute,
	}

	paid, ok := cfg.FlyPool(ProviderFlyPaid)
	if !ok || paid.Provider != ProviderFlyPaid || len(paid.Slots) != 2 || paid.Slots[0] != "paid-1" ||
		paid.Region != "fra" || paid.MemoryMB != 512 || paid.TTL != 90*time.Minute ||
		paid.Image != "registry.fly.io/paid:latest" {
		t.Fatalf("paid pool = %+v (ok=%v)", paid, ok)
	}
	if _, ok := cfg.FlyPool(ProviderFly); ok {
		t.Fatal("the retired personal free pool must not resolve")
	}
	if _, ok := cfg.FlyPool(ProviderNorthflank); ok {
		t.Fatal("northflank must not be a Fly pool")
	}

	all := cfg.AllFlySlots()
	want := []string{"paid-1", "paid-2"}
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
	if got := cfg.LabStartTimeout(ProviderFlyPaid); got != 90*time.Second {
		t.Fatalf("fly_paid timeout = %s", got)
	}
	if got := cfg.LabStartTimeout(ProviderNorthflank); got != 120*time.Second {
		t.Fatalf("northflank timeout = %s", got)
	}
}

func TestPaidConcurrencyCapDefaults(t *testing.T) {
	if defaultPaidMaxConcurrentSessions != 23 {
		t.Fatalf("default paid concurrency cap = %d, want 23", defaultPaidMaxConcurrentSessions)
	}
	if got := (Config{}).PaidConcurrencyCap(); got != 23 {
		t.Fatalf("zero config cap = %d, want 23", got)
	}
	if got := (Config{PaidMaxConcurrentSessions: 40}).PaidConcurrencyCap(); got != 40 {
		t.Fatalf("custom cap = %d, want 40", got)
	}
	if got := (Config{PaidMaxConcurrentSessions: -5}).PaidConcurrencyCap(); got != 23 {
		t.Fatalf("negative cap = %d, want 23", got)
	}
	if got := (Config{PaidMaxConcurrentSessions: maxFlyPaidLabSlots + 50}).PaidConcurrencyCap(); got != maxFlyPaidLabSlots {
		t.Fatalf("oversized cap = %d, want %d", got, maxFlyPaidLabSlots)
	}

	t.Setenv("PAID_MAX_CONCURRENT_SESSIONS", "31")
	if got := Load().PaidConcurrencyCap(); got != 31 {
		t.Fatalf("loaded cap = %d, want 31", got)
	}
	t.Setenv("PAID_MAX_CONCURRENT_SESSIONS", "999")
	if got := Load().PaidConcurrencyCap(); got != maxFlyPaidLabSlots {
		t.Fatalf("loaded oversized cap = %d, want %d", got, maxFlyPaidLabSlots)
	}
}
