package store

import (
	"strings"
	"time"
)

// Stats is the public catalog summary used by the dashboard and sidebar.
type Stats struct {
	Total           int `json:"total"`
	Downloads       int `json:"downloads"`
	Hosted          int `json:"hosted"`
	Challenges      int `json:"challenges"`
	PointsAvailable int `json:"pointsAvailable"`
}

type DownloadInfo struct {
	Format      string `json:"format"`
	SizeMB      int    `json:"sizeMb"`
	SHA256      string `json:"sha256,omitempty"`
	URL         string `json:"url,omitempty"`
	Placeholder bool   `json:"placeholder"`
}

type HostedInfo struct {
	URL      string `json:"url"`
	Provider string `json:"provider"`
}

type ChallengeInfo struct {
	HasFlag bool `json:"hasFlag"`
	Hints   int  `json:"hints"`
}

// Plan is a purchasable subscription tier. Billing stays manual; the plan row
// only carries the public price, period and benefits.
type Plan struct {
	Slug        string   `json:"slug"`
	Name        string   `json:"name"`
	Tagline     string   `json:"tagline"`
	PricePKR    int      `json:"pricePkr"`
	PriceUSD    int      `json:"priceUsd"`
	PeriodDays  int      `json:"periodDays"`
	Features    []string `json:"features"`
	PaymentTill string   `json:"paymentTill,omitempty"`
	PaymentQR   string   `json:"paymentQr,omitempty"`
	PaymentNote string   `json:"paymentNote,omitempty"`
	IsActive    bool     `json:"isActive"`
}

// PlanInput is the validated payload for editing a plan.
type PlanInput struct {
	Name        string
	Tagline     string
	PricePKR    int
	PriceUSD    int
	PeriodDays  int
	Features    []string
	PaymentTill string
	PaymentQR   string
	PaymentNote string
	IsActive    bool
}

// LabAccess is the viewer-specific access verdict for one lab.
type LabAccess struct {
	State   string     `json:"state"`
	Tier    string     `json:"tier"`
	OpensAt *time.Time `json:"opensAt,omitempty"`
}

// Lab is the public representation of a catalog entry.
type Lab struct {
	ID          string    `json:"-"`
	Slug        string    `json:"slug"`
	Title       string    `json:"title"`
	Tagline     string    `json:"tagline"`
	Description string    `json:"description,omitempty"`
	Narrative   string    `json:"narrative,omitempty"`
	Objective   string    `json:"objective,omitempty"`
	Thumbnail   string    `json:"thumbnail,omitempty"`
	LabType     string    `json:"labType"`
	Difficulty  string    `json:"difficulty"`
	OS          string    `json:"os"`
	Category    string    `json:"category"`
	Points      int       `json:"points"`
	Rating      float64   `json:"rating"`
	RatingCount int       `json:"ratingCount"`
	MyRating    int       `json:"myRating,omitempty"`
	Solves      int       `json:"solves"`
	Likes       int       `json:"likes"`
	Badge       string    `json:"badge,omitempty"`
	ReleaseDate string    `json:"releaseDate"`
	ReleaseAt   time.Time `json:"releaseAt"`
	// Month is the UTC calendar month a machine belongs to ("2026-12"), and
	// DropWeek is its ISO week inside that month. The roadmap chains machines
	// weekly without a separate chapters table.
	Month      string `json:"month"`
	MonthLabel string `json:"monthLabel"`
	DropWeek   int    `json:"dropWeek"`
	Featured   bool   `json:"featured"`
	IsDemo     bool   `json:"isDemo"`
	PublicOpen bool   `json:"publicOpen"`
	Solved     bool   `json:"solved"`
	UserSolved bool   `json:"userSolved"`
	RootSolved bool   `json:"rootSolved"`
	FlagMode   string `json:"flagMode"`
	FlagsReady bool   `json:"flagsReady"`
	// Runnable marks a lab that gets a disposable container per session. The
	// frontend uses it to show the start/poll controls instead of a static link.
	Runnable   bool       `json:"runnable,omitempty"`
	AccessTier string     `json:"accessTier"`
	Access     *LabAccess `json:"access,omitempty"`

	Download  *DownloadInfo  `json:"download,omitempty"`
	Hosted    *HostedInfo    `json:"hosted,omitempty"`
	Challenge *ChallengeInfo `json:"challenge,omitempty"`
	Hints     []Hint         `json:"hints,omitempty"`
	Tracks    []TrackRef     `json:"tracks,omitempty"`

	dlURL          string
	dlFormat       string
	dlSizeMB       int
	dlSHA          string
	dlKey          string
	hostedURL      string
	hostedProvider string
	runtimeImage   string
	hintCount      int
	hasFlag        bool
	flagsReady     bool
	// examExclusive labs only ever launch through an approved exam machine and
	// are hidden from every public catalogue surface.
	examExclusive bool
}

// isAdvanceCategory reports whether a category belongs to the separate
// Advance Labs subscription. Enterprise Environments rebuilds big-tech
// architectures and is bundled into the same paid tier.
func isAdvanceCategory(category string) bool {
	return category == "Advance Labs" || category == "Enterprise Environments"
}

// PubliclyOpen reports whether the lab is downloadable without credentials.
// Premium labs never are: they always need a signed ticket, even when the
// operator has opened them early for subscribers.
func (l *Lab) PubliclyOpen(now time.Time) bool {
	if l.AccessTier == "premium" || isAdvanceCategory(l.Category) {
		return false
	}
	if l.PublicOpen {
		return true
	}
	if l.ReleaseAt.IsZero() {
		return true
	}
	return !now.Before(l.FreeOpensAt())
}

// weeklyDropWeekday is the day free accounts receive new machines. Subscribers
// get a lab on its release day; everyone else waits for the next Monday so
// public releases land once a week instead of trickling out mid-week.
const weeklyDropWeekday = time.Monday

// FreeOpensAt is the first weekly drop on or after the fixed seven-day
// early-access window, so a free account never unlocks on a subscriber's day.
func (l *Lab) FreeOpensAt() time.Time {
	at := l.ReleaseAt.AddDate(0, 0, 7)
	delta := (int(weeklyDropWeekday) - int(at.Weekday()) + 7) % 7
	return at.AddDate(0, 0, delta)
}

// ApplyAccess resolves the access state for one viewer and redacts anything
// that would let a locked or early viewer bypass the gate. The API always
// calls this before serialising a lab; the client never decides access.
func (l *Lab) ApplyAccess(now time.Time, plan string, admin bool) {
	tier := l.AccessTier
	if tier != "premium" {
		tier = "free"
	}
	advanceLabs := isAdvanceCategory(l.Category)
	if advanceLabs {
		tier = "advance"
	}
	// Advance Labs is a separate subscription: only the advance tier (or an
	// admin) opens it. Pro, Squad and the legacy premium flag open ordinary
	// premium labs but never Advance Labs.
	paidPro := admin || plan == "pro" || plan == "squad" || plan == "premium"
	paidAdvance := admin || plan == "advance"
	entitled := paidPro
	if advanceLabs {
		entitled = paidAdvance
	}
	// Advance Labs is exclusive to its own catalogue and heavy VPN labs. An
	// advance account is not Pro, so ordinary labs still follow the free
	// Monday-drop window.
	paid := paidPro

	release := l.ReleaseAt
	state := "open"
	var opensAt *time.Time

	switch {
	// The premium gate is absolute: an "open now" override releases a premium
	// lab to subscribers ahead of schedule, but free accounts stay locked until
	// the operator switches the lab's access tier to free.
	case advanceLabs && !entitled:
		state = "locked"
	case tier == "premium" && !entitled:
		state = "locked"
	case l.PublicOpen:
		state = "open"
	case !admin && !release.IsZero() && now.Before(release):
		state = "scheduled"
		opensAt = &release
	case tier == "free" && !paid && !release.IsZero():
		publicAt := l.FreeOpensAt()
		if now.Before(publicAt) {
			state = "early"
			opensAt = &publicAt
		}
	}

	l.Access = &LabAccess{State: state, Tier: tier, OpensAt: opensAt}
	if state == "open" {
		return
	}
	l.Hints = nil
	if l.Download != nil {
		l.Download.URL = ""
	}
	if l.Hosted != nil {
		l.Hosted.URL = ""
	}
}

// StoredDownloadKey is the private R2 object key for this lab's payload. It is
// never serialised; the API trades it for a presigned GET after the access
// checks pass.
func (l *Lab) StoredDownloadKey() string {
	return l.dlKey
}

// RuntimeImage is the container image used for a runnable lab. It is empty for
// catalogue-only labs whose content is hosted elsewhere.
func (l *Lab) RuntimeImage() string {
	return l.runtimeImage
}

// RunsOnFly reports whether this lab is started through the Fly slot
// orchestrator. hosted_provider="fly" is the seed marker; runtime_image lets a
// specific lab override the deployment-wide image.
func (l *Lab) RunsOnFly() bool {
	return l.runtimeImage != "" || l.hostedProvider == "fly"
}

// SupportsSessions reports whether this lab can be launched as a disposable
// container on any provider. The provider is chosen by the caller, not stored
// on the lab, so the same catalogue entry works on Fly and Northflank.
func (l *Lab) SupportsSessions() bool {
	return l.runtimeImage != "" || l.hostedProvider == "fly" || l.hostedProvider == "northflank"
}

// FreeWebPlayable reports whether a free account can play this lab in the
// browser without a VPN. Only browser Web labs qualify; their images serve the
// HTTP app directly and do not need the shared WireGuard hub.
func (l *Lab) FreeWebPlayable() bool {
	return l.SupportsSessions() &&
		strings.EqualFold(strings.TrimSpace(l.Category), "Web") &&
		strings.EqualFold(strings.TrimSpace(l.OS), "web")
}

func (l *Lab) derive() {
	utc := l.ReleaseAt.UTC()
	l.Month = utc.Format("2006-01")
	l.MonthLabel = utc.Format("January 2006")
	_, l.DropWeek = utc.ISOWeek()
	l.FlagMode = "dual"
	l.FlagsReady = l.flagsReady
	l.Runnable = l.SupportsSessions()
	switch l.LabType {
	case "download":
		l.Download = &DownloadInfo{
			Format:      l.dlFormat,
			SizeMB:      l.dlSizeMB,
			SHA256:      l.dlSHA,
			URL:         l.dlURL,
			Placeholder: (l.dlURL == "" && l.dlKey == "") || strings.HasPrefix(l.dlURL, "demo:"),
		}
	case "hosted":
		l.Hosted = &HostedInfo{URL: l.hostedURL, Provider: l.hostedProvider}
	case "challenge":
		l.FlagMode = "single"
		l.FlagsReady = l.hasFlag
		l.Challenge = &ChallengeInfo{HasFlag: l.hasFlag, Hints: l.hintCount}
	}
}

// Hint is a progressive clue attached to a challenge.
type Hint struct {
	Position int    `json:"position"`
	Body     string `json:"body"`
}

type TrackRef struct {
	Slug  string `json:"slug"`
	Title string `json:"title"`
}

type TrackLab struct {
	Slug       string `json:"slug"`
	Title      string `json:"title"`
	Difficulty string `json:"difficulty"`
	LabType    string `json:"labType"`
	Points     int    `json:"points"`
	Solved     bool   `json:"solved"`
}

type Track struct {
	Slug        string     `json:"slug"`
	Title       string     `json:"title"`
	Tagline     string     `json:"tagline"`
	Description string     `json:"description"`
	Difficulty  string     `json:"difficulty"`
	Image       string     `json:"image"`
	Icon        string     `json:"icon"`
	Accent      string     `json:"accent"`
	LabCount    int        `json:"labCount"`
	SolvedCount int        `json:"solvedCount"`
	Likes       int        `json:"likes"`
	Liked       bool       `json:"liked"`
	Enrolled    bool       `json:"enrolled"`
	Labs        []TrackLab `json:"labs"`
}

// LabPathLab is one entry in a learning path. It mirrors TrackLab but carries
// the canonical category so the curriculum can label each step.
type LabPathLab struct {
	Slug       string `json:"slug"`
	Title      string `json:"title"`
	Difficulty string `json:"difficulty"`
	Category   string `json:"category"`
	LabType    string `json:"labType"`
	Points     int    `json:"points"`
	Solved     bool   `json:"solved"`
}

// LabPath is an ordered curriculum over the catalog.
type LabPath struct {
	Slug        string       `json:"slug"`
	Title       string       `json:"title"`
	Tagline     string       `json:"tagline"`
	Description string       `json:"description"`
	Difficulty  string       `json:"difficulty"`
	Image       string       `json:"image"`
	Icon        string       `json:"icon"`
	Accent      string       `json:"accent"`
	LabCount    int          `json:"labCount"`
	SolvedCount int          `json:"solvedCount"`
	Likes       int          `json:"likes"`
	Liked       bool         `json:"liked"`
	Enrolled    bool         `json:"enrolled"`
	Labs        []LabPathLab `json:"labs"`
}

// AdminCollection is a fully editable track or learning path. The admin portal
// shares one editor for both, so the shape is identical apart from the table it
// reads from.
type AdminCollection struct {
	ID          string   `json:"id"`
	Slug        string   `json:"slug"`
	Title       string   `json:"title"`
	Tagline     string   `json:"tagline"`
	Description string   `json:"description"`
	Difficulty  string   `json:"difficulty"`
	Image       string   `json:"image"`
	Icon        string   `json:"icon"`
	Accent      string   `json:"accent"`
	SortOrder   int      `json:"sortOrder"`
	LabIDs      []string `json:"labIds"`
	LabCount    int      `json:"labCount"`
}

// AdminCollectionInput is the validated payload for creating or updating a
// track or learning path.
type AdminCollectionInput struct {
	Slug        string
	Title       string
	Tagline     string
	Description string
	Difficulty  string
	Image       string
	Icon        string
	Accent      string
	SortOrder   int
	LabIDs      []string
}

// RecommendedSlide is one banner in the dashboard recommendation carousel.
type RecommendedSlide struct {
	ID        string    `json:"id"`
	Position  int       `json:"position"`
	LabSlug   string    `json:"labSlug"`
	Eyebrow   string    `json:"eyebrow"`
	Title     string    `json:"title"`
	Body      string    `json:"body"`
	ImageURL  string    `json:"imageUrl"`
	ImageAlt  string    `json:"imageAlt"`
	CTALabel  string    `json:"ctaLabel"`
	IsActive  bool      `json:"isActive"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// RecommendedSlideInput is the validated admin payload for a slider banner.
type RecommendedSlideInput struct {
	Position *int
	LabSlug  string
	Eyebrow  string
	Title    string
	Body     string
	ImageURL string
	ImageAlt string
	CTALabel string
	IsActive bool
}

// Organization is a university or company that holds a block of seats. Member
// count and respects are derived from the email domains at read time.
type Organization struct {
	ID             string        `json:"id"`
	Slug           string        `json:"slug"`
	Name           string        `json:"name"`
	Kind           string        `json:"kind"`
	Country        string        `json:"country"`
	WebsiteURL     string        `json:"websiteUrl,omitempty"`
	LogoURL        string        `json:"logoUrl,omitempty"`
	About          string        `json:"about,omitempty"`
	Seats          int           `json:"seats"`
	SeatPricePKR   int           `json:"seatPricePkr"`
	SeatPeriodDays int           `json:"seatPeriodDays"`
	BillingEmail   string        `json:"billingEmail,omitempty"`
	IsPublic       bool          `json:"isPublic"`
	IsActive       bool          `json:"isActive"`
	Domains        []string      `json:"domains"`
	Members        int           `json:"members"`
	Respects       int           `json:"respects"`
	Staff          []StaffMember `json:"staff,omitempty"`
	Classes        int           `json:"classes"`
	CreatedAt      time.Time     `json:"createdAt"`
}

// OrganizationInput is the validated admin payload for an organization.
type OrganizationInput struct {
	Slug           string
	Name           string
	Kind           string
	Country        string
	WebsiteURL     string
	LogoURL        string
	About          string
	Seats          int
	SeatPricePKR   int
	SeatPeriodDays int
	BillingEmail   string
	IsPublic       bool
	IsActive       bool
	Domains        []string
}

// University is the public, privacy-safe directory row.
type University struct {
	Slug       string `json:"slug"`
	Name       string `json:"name"`
	Kind       string `json:"kind"`
	Country    string `json:"country"`
	WebsiteURL string `json:"websiteUrl,omitempty"`
	LogoURL    string `json:"logoUrl,omitempty"`
	About      string `json:"about,omitempty"`
	Members    int    `json:"members"`
	Respects   int    `json:"respects"`
}

// PublicBoards separates the university and corporate rankings so the two
// audiences are never ranked against each other.
type PublicBoards struct {
	Universities []University `json:"universities"`
	Companies    []University `json:"companies"`
	Total        int          `json:"total"`
}

// OrganizationApplication is an inbound seat request from a university or
// company. It is only visible in the admin portal.
type OrganizationApplication struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	Kind         string    `json:"kind"`
	Country      string    `json:"country"`
	Domain       string    `json:"domain"`
	ContactName  string    `json:"contactName"`
	ContactEmail string    `json:"contactEmail"`
	Seats        int       `json:"seats"`
	Message      string    `json:"message"`
	Status       string    `json:"status"`
	CreatedAt    time.Time `json:"createdAt"`
	UpdatedAt    time.Time `json:"updatedAt"`
}

// OrganizationApplicationInput is the validated public seat request.
type OrganizationApplicationInput struct {
	Name         string
	Kind         string
	Country      string
	Domain       string
	ContactName  string
	ContactEmail string
	Seats        int
	Message      string
}

// ProfileOrganization is the affiliation badge returned with a profile.
type ProfileOrganization struct {
	Slug string `json:"slug"`
	Name string `json:"name"`
	Kind string `json:"kind"`
}

type Solve struct {
	Slug      string    `json:"slug"`
	Title     string    `json:"title"`
	LabType   string    `json:"labType"`
	Thumbnail string    `json:"thumbnail,omitempty"`
	Points    int       `json:"points"`
	SolvedAt  time.Time `json:"solvedAt"`
}

// AvatarOption is one portrait in the admin-curated avatar library.
type AvatarOption struct {
	ID        string `json:"id"`
	Slug      string `json:"slug"`
	Name      string `json:"name"`
	ImageURL  string `json:"imageUrl"`
	SortOrder int    `json:"sortOrder"`
	IsActive  bool   `json:"isActive"`
	Usage     int    `json:"usage"`
}

// AvatarInput is the validated payload for admin avatar create/update.
type AvatarInput struct {
	Slug      string
	Name      string
	ImageURL  string
	SortOrder int
	IsActive  bool
}

type Profile struct {
	ClientID     string               `json:"clientId"`
	Handle       string               `json:"handle"`
	AvatarID     string               `json:"avatarId,omitempty"`
	AvatarName   string               `json:"avatarName,omitempty"`
	AvatarURL    string               `json:"avatarUrl,omitempty"`
	XP           int                  `json:"xp"`
	Level        int                  `json:"level"`
	Rank         string               `json:"rank"`
	RankGrade    string               `json:"rankGrade"`
	RankLabel    string               `json:"rankLabel"`
	RankIcon     string               `json:"rankIcon,omitempty"`
	RankPosition int                  `json:"rankPosition,omitempty"`
	XPIntoLevel  int                  `json:"xpIntoLevel"`
	XPForNext    int                  `json:"xpForNext"`
	LevelStart   int                  `json:"levelStart"`
	LevelEnd     int                  `json:"levelEnd"`
	Solves       int                  `json:"solves"`
	InviteCode   string               `json:"inviteCode,omitempty"`
	Invites      int                  `json:"invites"`
	StreakWeeks  int                  `json:"streakWeeks"`
	Downloads    int                  `json:"downloads"`
	Hosted       int                  `json:"hosted"`
	Challenge    int                  `json:"challenges"`
	SolvedLabs   []Solve              `json:"solvedLabs"`
	Organization *ProfileOrganization `json:"organization,omitempty"`
}

// PublicProfile is the shareable, signed-out view of an operator. It carries
// progress only: never email, client id or invite code.
type PublicProfile struct {
	Handle       string               `json:"handle"`
	AvatarName   string               `json:"avatarName,omitempty"`
	AvatarURL    string               `json:"avatarUrl,omitempty"`
	XP           int                  `json:"xp"`
	Level        int                  `json:"level"`
	Rank         string               `json:"rank"`
	RankGrade    string               `json:"rankGrade"`
	RankLabel    string               `json:"rankLabel"`
	RankIcon     string               `json:"rankIcon,omitempty"`
	RankPosition int                  `json:"rankPosition,omitempty"`
	XPIntoLevel  int                  `json:"xpIntoLevel"`
	XPForNext    int                  `json:"xpForNext"`
	LevelStart   int                  `json:"levelStart"`
	LevelEnd     int                  `json:"levelEnd"`
	Solves       int                  `json:"solves"`
	StreakWeeks  int                  `json:"streakWeeks"`
	Downloads    int                  `json:"downloads"`
	Hosted       int                  `json:"hosted"`
	Challenge    int                  `json:"challenges"`
	MemberSince  time.Time            `json:"memberSince"`
	SolvedLabs   []Solve              `json:"solvedLabs"`
	Organization *ProfileOrganization `json:"organization,omitempty"`
}

type LeaderRow struct {
	Rank      int    `json:"rank"`
	Handle    string `json:"handle"`
	Country   string `json:"country"`
	XP        int    `json:"xp"`
	Level     int    `json:"level"`
	RankName  string `json:"rankName"`
	RankGrade string `json:"rankGrade"`
	RankLabel string `json:"rankLabel"`
	RankIcon  string `json:"rankIcon,omitempty"`
	You       bool   `json:"you"`
}

type LeaderYou struct {
	Handle    string `json:"handle"`
	Country   string `json:"country,omitempty"`
	XP        int    `json:"xp"`
	Rank      int    `json:"rank"`
	Level     int    `json:"level"`
	RankName  string `json:"rankName"`
	RankGrade string `json:"rankGrade"`
	RankLabel string `json:"rankLabel"`
	RankIcon  string `json:"rankIcon,omitempty"`
}

// UniversityBoardRow ranks listed universities by the XP their students earned.
type UniversityBoardRow struct {
	Rank     int    `json:"rank"`
	Slug     string `json:"slug"`
	Name     string `json:"name"`
	Country  string `json:"country"`
	Students int    `json:"students"`
	XP       int    `json:"xp"`
	You      bool   `json:"you,omitempty"`
}

// CountryBoardRow ranks countries by the combined XP of their operators.
type CountryBoardRow struct {
	Rank      int    `json:"rank"`
	Country   string `json:"country"`
	Operators int    `json:"operators"`
	XP        int    `json:"xp"`
	You       bool   `json:"you"`
}

type Leaderboard struct {
	Leaders      []LeaderRow          `json:"leaders"`
	You          *LeaderYou           `json:"you,omitempty"`
	Universities []UniversityBoardRow `json:"universities"`
	Countries    []CountryBoardRow    `json:"countries"`
}

type SubmitResult struct {
	Correct       bool   `json:"correct"`
	Stage         string `json:"stage,omitempty"`
	Completed     bool   `json:"completed"`
	Already       bool   `json:"already,omitempty"`
	PointsAwarded int    `json:"pointsAwarded"`
	XP            int    `json:"xp"`
}

// AdminLab is the full, unfiltered representation of a catalog row used by the// admin portal. Unlike Lab it includes inactive entries and never exposes the
// flag hash, only whether one is set.
type AdminLab struct {
	ID          string    `json:"id"`
	Slug        string    `json:"slug"`
	Title       string    `json:"title"`
	Tagline     string    `json:"tagline"`
	Description string    `json:"description"`
	Narrative   string    `json:"narrative"`
	Objective   string    `json:"objective"`
	Thumbnail   string    `json:"thumbnail"`
	LabType     string    `json:"labType"`
	Difficulty  string    `json:"difficulty"`
	OS          string    `json:"os"`
	Category    string    `json:"category"`
	Points      int       `json:"points"`
	Rating      float64   `json:"rating"`
	Badge       string    `json:"badge"`
	ReleaseDate string    `json:"releaseDate"`
	ReleaseAt   time.Time `json:"releaseAt"`
	AccessTier  string    `json:"accessTier"`
	Featured    bool      `json:"featured"`
	IsDemo      bool      `json:"isDemo"`
	IsActive    bool      `json:"isActive"`
	PublicOpen  bool      `json:"publicOpen"`

	DownloadURL    string `json:"downloadUrl"`
	DownloadFormat string `json:"downloadFormat"`
	DownloadSizeMB int    `json:"downloadSizeMb"`
	DownloadSHA256 string `json:"downloadSha256"`
	DownloadKey    string `json:"downloadKey"`

	HostedURL      string `json:"hostedUrl"`
	HostedProvider string `json:"hostedProvider"`

	FlagSet     bool     `json:"flagSet"`
	UserFlagSet bool     `json:"userFlagSet"`
	RootFlagSet bool     `json:"rootFlagSet"`
	Hints       []string `json:"hints"`
	Tracks      []string `json:"tracks"`
	Solves      int      `json:"solves"`

	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// AdminTrack is the lightweight track descriptor used to build membership
// checkboxes in the admin portal.
type AdminTrack struct {
	ID       string `json:"id"`
	Slug     string `json:"slug"`
	Title    string `json:"title"`
	LabCount int    `json:"labCount"`
}

// AdminOverview summarises the whole catalog, including drafts.
type AdminOverview struct {
	Total           int `json:"total"`
	Active          int `json:"active"`
	Drafts          int `json:"drafts"`
	Challenges      int `json:"challenges"`
	Solves          int `json:"solves"`
	PointsAvailable int `json:"pointsAvailable"`
}

// AdminLabInput is the validated payload accepted by the admin create/update
// endpoints. FlagHash is already computed; an empty value keeps the stored
// challenge hash on update.
type AdminLabInput struct {
	Slug        string
	Title       string
	Tagline     string
	Description string
	Narrative   string
	Objective   string
	Thumbnail   string
	LabType     string
	Difficulty  string
	OS          string
	Category    string
	Points      int
	Rating      float64
	Badge       string
	ReleaseDate string
	ReleaseAt   time.Time
	AccessTier  string
	Featured    bool
	IsActive    bool
	IsDemo      bool
	PublicOpen  bool

	DownloadURL    string
	DownloadFormat string
	DownloadSizeMB int
	DownloadSHA256 string
	DownloadKey    string

	HostedURL      string
	HostedProvider string

	FlagHash     string
	UserFlagHash string
	RootFlagHash string
	Hints        []string
	Tracks       []string
}
