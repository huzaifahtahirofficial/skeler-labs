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

// Lab is the public representation of a catalog entry.
type Lab struct {
	ID          string  `json:"-"`
	Slug        string  `json:"slug"`
	Title       string  `json:"title"`
	Tagline     string  `json:"tagline"`
	Description string  `json:"description,omitempty"`
	LabType     string  `json:"labType"`
	Difficulty  string  `json:"difficulty"`
	OS          string  `json:"os"`
	Category    string  `json:"category"`
	Points      int     `json:"points"`
	Rating      float64 `json:"rating"`
	Solves      int     `json:"solves"`
	Likes       int     `json:"likes"`
	Badge       string  `json:"badge,omitempty"`
	ReleaseDate string  `json:"releaseDate"`
	Featured    bool    `json:"featured"`
	IsDemo      bool    `json:"isDemo"`
	Solved      bool    `json:"solved"`

	Download  *DownloadInfo  `json:"download,omitempty"`
	Hosted    *HostedInfo    `json:"hosted,omitempty"`
	Challenge *ChallengeInfo `json:"challenge,omitempty"`
	Hints     []Hint         `json:"hints,omitempty"`
	Tracks    []TrackRef     `json:"tracks,omitempty"`

	dlURL          string
	dlFormat       string
	dlSizeMB       int
	dlSHA          string
	hostedURL      string
	hostedProvider string
	hintCount      int
	hasFlag        bool
}

func (l *Lab) derive() {
	switch l.LabType {
	case "download":
		l.Download = &DownloadInfo{
			Format:      l.dlFormat,
			SizeMB:      l.dlSizeMB,
			SHA256:      l.dlSHA,
			URL:         l.dlURL,
			Placeholder: l.dlURL == "" || strings.HasPrefix(l.dlURL, "demo:"),
		}
	case "hosted":
		l.Hosted = &HostedInfo{URL: l.hostedURL, Provider: l.hostedProvider}
	case "challenge":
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
	Icon        string     `json:"icon"`
	Accent      string     `json:"accent"`
	LabCount    int        `json:"labCount"`
	SolvedCount int        `json:"solvedCount"`
	Labs        []TrackLab `json:"labs"`
}

type Solve struct {
	Slug     string    `json:"slug"`
	Title    string    `json:"title"`
	LabType  string    `json:"labType"`
	Points   int       `json:"points"`
	SolvedAt time.Time `json:"solvedAt"`
}

type Profile struct {
	ClientID    string  `json:"clientId"`
	Handle      string  `json:"handle"`
	XP          int     `json:"xp"`
	Level       int     `json:"level"`
	Rank        string  `json:"rank"`
	XPIntoLevel int     `json:"xpIntoLevel"`
	XPForNext   int     `json:"xpForNext"`
	LevelStart  int     `json:"levelStart"`
	LevelEnd    int     `json:"levelEnd"`
	Solves      int     `json:"solves"`
	StreakWeeks int     `json:"streakWeeks"`
	Downloads   int     `json:"downloads"`
	Hosted      int     `json:"hosted"`
	Challenge   int     `json:"challenges"`
	SolvedLabs  []Solve `json:"solvedLabs"`
}

type LeaderRow struct {
	Rank    int    `json:"rank"`
	Handle  string `json:"handle"`
	Country string `json:"country"`
	XP      int    `json:"xp"`
	You     bool   `json:"you"`
}

type LeaderYou struct {
	Handle string `json:"handle"`
	XP     int    `json:"xp"`
	Rank   int    `json:"rank"`
}

type Leaderboard struct {
	Leaders []LeaderRow `json:"leaders"`
	You     *LeaderYou  `json:"you,omitempty"`
}

type SubmitResult struct {
	Correct       bool `json:"correct"`
	PointsAwarded int  `json:"pointsAwarded"`
	XP            int  `json:"xp"`
}

type CompleteResult struct {
	XP int `json:"xp"`
}
