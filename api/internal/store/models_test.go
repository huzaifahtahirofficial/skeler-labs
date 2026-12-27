package store

import (
	"testing"
	"time"
)

// 2024-01-01 is a Monday, which makes the weekly drop arithmetic readable.
var monday2024 = time.Date(2024, time.January, 1, 10, 0, 0, 0, time.UTC)

func TestFreeWebPlayableOnlyQualifiesBrowserWebLabs(t *testing.T) {
	web := Lab{LabType: "hosted", Category: "Web", OS: "web", runtimeImage: "ghcr.io/skeler/web:latest"}
	if !web.FreeWebPlayable() {
		t.Fatal("runnable Web lab on web OS should be free-web playable")
	}

	notRunnable := Lab{LabType: "download", Category: "Web", OS: "web"}
	if notRunnable.FreeWebPlayable() {
		t.Fatal("catalogue-only lab must not be free-web playable")
	}

	network := Lab{LabType: "hosted", Category: "Network", OS: "web", runtimeImage: "ghcr.io/skeler/net:latest"}
	if network.FreeWebPlayable() {
		t.Fatal("network lab must not be free-web playable")
	}

	linux := Lab{LabType: "hosted", Category: "Web", OS: "linux", runtimeImage: "ghcr.io/skeler/web:latest"}
	if linux.FreeWebPlayable() {
		t.Fatal("non-web OS lab must not be free-web playable")
	}

	spaced := Lab{LabType: "challenge", Category: " web ", OS: "WEB", hostedProvider: "fly"}
	if !spaced.FreeWebPlayable() {
		t.Fatal("category and OS matching should ignore case and surrounding spaces")
	}
}

func TestFreeOpensAtKeepsMondayRelease(t *testing.T) {
	lab := Lab{ReleaseAt: monday2024}
	if got := lab.FreeOpensAt(); !got.Equal(monday2024.AddDate(0, 0, 7)) {
		t.Fatalf("FreeOpensAt = %v, want the following Monday", got)
	}
}

func TestFreeOpensAtSnapsMidWeekReleaseToMonday(t *testing.T) {
	release := monday2024.AddDate(0, 0, 1) // Tuesday
	lab := Lab{ReleaseAt: release}
	got := lab.FreeOpensAt()
	if got.Weekday() != time.Monday {
		t.Fatalf("FreeOpensAt weekday = %v, want Monday", got.Weekday())
	}
	if !got.After(release.AddDate(0, 0, 7)) {
		t.Fatalf("FreeOpensAt = %v, want it after the seven-day window", got)
	}
	if got.Sub(release) > 14*24*time.Hour {
		t.Fatalf("FreeOpensAt = %v, snapped more than a full extra week", got)
	}
}

// Free accounts never unlock on the subscriber drop day, even when an operator
// sets the early window to zero.
func TestApplyAccessWaitsForMondayDrop(t *testing.T) {
	release := monday2024
	lab := Lab{AccessTier: "free", ReleaseAt: release}

	lab.ApplyAccess(release, "free", false)
	if lab.Access == nil || lab.Access.State != "early" || lab.Access.OpensAt == nil {
		t.Fatalf("release day should be early for free accounts, got %+v", lab.Access)
	}
	if lab.Access.OpensAt.Weekday() != time.Monday {
		t.Fatalf("opensAt weekday = %v, want Monday", lab.Access.OpensAt.Weekday())
	}

	drop := lab.FreeOpensAt()
	lab.ApplyAccess(drop, "free", false)
	if lab.Access == nil || lab.Access.State != "open" {
		t.Fatalf("lab should open on the Monday drop, got %+v", lab.Access)
	}
	if !lab.PubliclyOpen(drop) {
		t.Fatal("lab should be downloadable on the Monday drop")
	}
}
