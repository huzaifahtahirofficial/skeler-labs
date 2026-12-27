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

func TestFlyLabsEnabledRequiresAllConfig(t *testing.T) {
	base := Config{
		FlyAPIToken: "free-token",
		FlyLabImage: "ghcr.io/skeler/lab:latest",
		FlyLabSlots: []string{"skeler-lab-slot-1"},
	}
	if !base.FlyLabsEnabled() {
		t.Fatal("complete free web config should be enabled")
	}

	missingToken := base
	missingToken.FlyAPIToken = ""
	if missingToken.FlyLabsEnabled() {
		t.Fatal("missing token should disable the free pool")
	}

	missingImage := base
	missingImage.FlyLabImage = ""
	if missingImage.FlyLabsEnabled() {
		t.Fatal("missing image should disable the free pool")
	}

	missingSlots := base
	missingSlots.FlyLabSlots = nil
	if missingSlots.FlyLabsEnabled() {
		t.Fatal("missing slots should disable the free pool")
	}
}

func TestFlyLabSlotsAreDedupedAndCapped(t *testing.T) {
	got := flyLabSlots("skeler-lab-slot-1,skeler-lab-slot-2,skeler-lab-slot-1,skeler-lab-slot-3,skeler-lab-slot-4")
	if len(got) != maxFlyLabSlots {
		t.Fatalf("free slots = %d, want %d", len(got), maxFlyLabSlots)
	}
	want := []string{"skeler-lab-slot-1", "skeler-lab-slot-2", "skeler-lab-slot-3"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("free slots = %v, want %v", got, want)
		}
	}
}

func TestFlyPersonalPoolResolvesFreeWebConfig(t *testing.T) {
	cfg := Config{
		FlyAPIToken:            "free-token",
		FlyLabImage:            "ghcr.io/skeler/web:latest",
		FlyLabSlots:            []string{"skeler-lab-slot-1", "skeler-lab-slot-2"},
		FlyLabRegion:           "sin",
		FlyLabMemoryMB:         256,
		FlyLabCPUs:             1,
		FlyLabTTL:              30 * time.Minute,
		FlyLabMonthlyPoolHours: 1600,
		// A configured paid pool must not leak into the free pool.
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabImage: "registry.fly.io/paid:latest",
		FlyPaidLabSlots: []string{"paid-1"},
	}

	free, ok := cfg.FlyPool(ProviderFly)
	if !ok || free.Provider != ProviderFly || len(free.Slots) != 2 || free.Slots[0] != "skeler-lab-slot-1" ||
		free.Region != "sin" || free.MemoryMB != 256 || free.CPUs != 1 || free.TTL != 30*time.Minute ||
		free.Image != "ghcr.io/skeler/web:latest" {
		t.Fatalf("free pool = %+v (ok=%v)", free, ok)
	}

	// Free pool slots must stay out of VPN addressing, which is paid-only.
	all := cfg.AllFlySlots()
	if len(all) != 1 || all[0] != "paid-1" {
		t.Fatalf("AllFlySlots = %v, want paid slots only", all)
	}

	// Paid-only config still fails the free pool closed.
	if _, ok := (Config{
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabImage: "registry.fly.io/paid:latest",
		FlyPaidLabSlots: []string{"paid-1"},
	}).FlyPool(ProviderFly); ok {
		t.Fatal("free pool must stay disabled without free credentials")
	}
}

func TestLabProviderForLabRoutesFreeWebToPersonalPool(t *testing.T) {
	both := Config{
		FlyAPIToken:     "free-token",
		FlyLabImage:     "ghcr.io/skeler/web:latest",
		FlyLabSlots:     []string{"skeler-lab-slot-1"},
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabImage: "registry.fly.io/paid:latest",
		FlyPaidLabSlots: []string{"paid-1"},
	}
	freeOnly := Config{
		FlyAPIToken: "free-token",
		FlyLabImage: "ghcr.io/skeler/web:latest",
		FlyLabSlots: []string{"skeler-lab-slot-1"},
	}
	paidOnly := Config{
		FlyPaidAPIToken: "paid-token",
		FlyPaidLabImage: "registry.fly.io/paid:latest",
		FlyPaidLabSlots: []string{"paid-1"},
	}

	tests := []struct {
		name          string
		cfg           Config
		premium       bool
		admin         bool
		eventOverride bool
		freeWeb       bool
		want          string
	}{
		{"free web uses personal pool", both, false, false, false, true, ProviderFly},
		{"free network lab is refused", both, false, false, false, false, ""},
		{"paid web lab uses paid pool", both, true, false, false, true, ProviderFlyPaid},
		{"paid network lab uses paid pool", both, true, false, false, false, ProviderFlyPaid},
		{"admin uses paid pool", both, false, true, false, true, ProviderFlyPaid},
		{"event override sends free web to paid pool", both, false, false, true, true, ProviderFlyPaid},
		{"event override sends free network to paid pool", both, false, false, true, false, ProviderFlyPaid},
		{"free web fails closed without personal pool", paidOnly, false, false, false, true, ""},
		{"free web fails closed without any pool", Config{}, false, false, false, true, ""},
		{"paid fails closed without paid pool", freeOnly, true, false, false, true, ""},
		{"event override falls back to personal pool for free web without paid pool", freeOnly, false, false, true, true, ProviderFly},
		{"event override fails closed for free network without paid pool", freeOnly, false, false, true, false, ""},
		{"free network never falls back to personal pool", freeOnly, false, false, false, false, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.cfg.LabProviderForLab(tt.premium, tt.admin, tt.eventOverride, tt.freeWeb); got != tt.want {
				t.Fatalf("provider = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestFreePoolMonthlyBudgetDefaults(t *testing.T) {
	if defaultFlyLabMonthlyPoolHours != 1600 {
		t.Fatalf("default free pool hours = %d, want 1600", defaultFlyLabMonthlyPoolHours)
	}
	if got := (Config{}).FreePoolMonthlyPoolSeconds(); got != 1600*3600 {
		t.Fatalf("default free pool budget = %d, want %d", got, 1600*3600)
	}
	if got := (Config{FlyLabMonthlyPoolHours: 20}).FreePoolMonthlyPoolSeconds(); got != 20*3600 {
		t.Fatalf("custom free pool budget = %d, want %d", got, 20*3600)
	}
	if got := (Config{FlyLabMonthlyPoolHours: -3}).FreePoolMonthlyPoolSeconds(); got != 1600*3600 {
		t.Fatalf("negative free pool budget = %d, want default", got)
	}
}

func TestParseLabSlotHostsReadsOverrides(t *testing.T) {
	got := parseLabSlotHosts(" skeler-lab-slot-1 = https://a.example.com/ , badpair, skeler-lab-slot-2=b.example.com, =x , skeler-lab-slot-3=c.example.com/extra ")
	if len(got) != 2 || got["skeler-lab-slot-1"] != "a.example.com" || got["skeler-lab-slot-2"] != "b.example.com" {
		t.Fatalf("slot hosts = %v", got)
	}
	if len(parseLabSlotHosts("")) != 0 {
		t.Fatal("empty slot hosts should be empty")
	}
}

func TestLoadReadsFreePoolEnvironment(t *testing.T) {
	t.Setenv("FLY_API_TOKEN", "free-token")
	t.Setenv("FLY_LAB_IMAGE", "ghcr.io/skeler/web:latest")
	t.Setenv("FLY_LAB_SLOTS", "skeler-lab-slot-1, skeler-lab-slot-2, skeler-lab-slot-1")
	t.Setenv("FLY_LAB_REGION", "")
	t.Setenv("FLY_LAB_MEMORY_MB", "")
	t.Setenv("FLY_LAB_CPUS", "")
	t.Setenv("FLY_LAB_TTL_SECONDS", "")
	t.Setenv("FLY_LAB_MONTHLY_POOL_HOURS", "")

	cfg := Load()
	if !cfg.FlyLabsEnabled() {
		t.Fatal("loaded free pool should be enabled")
	}
	if len(cfg.FlyLabSlots) != 2 || cfg.FlyLabSlots[0] != "skeler-lab-slot-1" || cfg.FlyLabSlots[1] != "skeler-lab-slot-2" {
		t.Fatalf("loaded free slots = %v", cfg.FlyLabSlots)
	}
	if cfg.FlyLabRegion != "sin" {
		t.Fatalf("default free region = %q, want sin", cfg.FlyLabRegion)
	}
	if cfg.FlyLabMemoryMB != 256 || cfg.FlyLabCPUs != 1 {
		t.Fatalf("default free guest = %dMB/%dCPU", cfg.FlyLabMemoryMB, cfg.FlyLabCPUs)
	}
	if cfg.FlyLabTTL != 30*time.Minute {
		t.Fatalf("default free ttl = %s, want 30m", cfg.FlyLabTTL)
	}
	if cfg.FreePoolMonthlyPoolSeconds() != 1600*3600 {
		t.Fatalf("default free budget = %d", cfg.FreePoolMonthlyPoolSeconds())
	}

	t.Setenv("FLY_LAB_TTL_SECONDS", "1800")
	t.Setenv("FLY_LAB_MONTHLY_POOL_HOURS", "100")
	t.Setenv("FLY_LAB_MEMORY_MB", "512")
	if cfg := Load(); cfg.FlyLabTTL != 30*time.Minute || cfg.FreePoolMonthlyPoolSeconds() != 100*3600 || cfg.FlyLabMemoryMB != 512 {
		t.Fatalf("loaded overrides = ttl %s, budget %d, mem %d", cfg.FlyLabTTL, cfg.FreePoolMonthlyPoolSeconds(), cfg.FlyLabMemoryMB)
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
	if got := cfg.LabStartTimeout(ProviderFly); got != 90*time.Second {
		t.Fatalf("fly timeout = %s", got)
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
