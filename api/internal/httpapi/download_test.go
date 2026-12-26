package httpapi

import (
	"strings"
	"testing"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

func ticketAPI() *API {
	return &API{ticketKey: []byte("test-ticket-key")}
}

// The download navigation cannot carry a bearer token, so the ticket must
// remember which plan it was issued for. Regression: premium subscribers were
// treated as anonymous and got lab_locked.
func TestDownloadTicketCarriesPlan(t *testing.T) {
	a := ticketAPI()
	expires := time.Now().Add(time.Minute).UTC().Truncate(time.Second)

	ticket := a.signDownloadTicket("bone-vault", "client-123", "premium", false, expires)
	claim, ok := a.readDownloadTicket("bone-vault", ticket)
	if !ok {
		t.Fatal("valid ticket was rejected")
	}
	if claim.Plan != "premium" {
		t.Fatalf("plan = %q, want premium", claim.Plan)
	}
	if claim.Admin {
		t.Fatal("admin flag should be false")
	}
	if claim.ClientID != "client-123" {
		t.Fatalf("client id = %q", claim.ClientID)
	}
	if !claim.Expires.Equal(expires) {
		t.Fatalf("expiry = %v, want %v", claim.Expires, expires)
	}
}

func TestDownloadTicketCarriesAdmin(t *testing.T) {
	a := ticketAPI()
	ticket := a.signDownloadTicket("bone-vault", "", "free", true, time.Now().Add(time.Minute))
	claim, ok := a.readDownloadTicket("bone-vault", ticket)
	if !ok {
		t.Fatal("valid ticket was rejected")
	}
	if !claim.Admin || claim.Plan != "free" {
		t.Fatalf("claim = %+v", claim)
	}
}

func TestDownloadTicketNormalizesUnknownPlan(t *testing.T) {
	a := ticketAPI()
	ticket := a.signDownloadTicket("bone-vault", "", "enterprise", false, time.Now().Add(time.Minute))
	claim, ok := a.readDownloadTicket("bone-vault", ticket)
	if !ok || claim.Plan != "free" {
		t.Fatalf("unknown plan should fall back to free, got %+v ok=%v", claim, ok)
	}
}

// A ticket issued to a premium account must drive the same access decision the
// account would get over an authenticated request.
func TestTicketPlanOpensEarlyLab(t *testing.T) {
	now := time.Now().UTC()
	lab := store.Lab{AccessTier: "free", ReleaseAt: now.Add(-time.Hour)}

	lab.ApplyAccess(now, "premium", false)
	if lab.Access == nil || lab.Access.State != "open" {
		t.Fatalf("premium should open an early lab, got %+v", lab.Access)
	}

	lab.ApplyAccess(now, "free", false)
	if lab.Access == nil || lab.Access.State != "early" {
		t.Fatalf("free should still see the early window, got %+v", lab.Access)
	}
}

// The "open now" override releases a lab ahead of schedule, but it never beats
// the premium gate: free accounts stay locked until the lab is made free.
func TestPublicOpenSkipsScheduleButNotPremium(t *testing.T) {
	now := time.Now().UTC()

	free := store.Lab{AccessTier: "free", ReleaseAt: now.Add(72 * time.Hour), PublicOpen: true}
	free.ApplyAccess(now, "free", false)
	if free.Access == nil || free.Access.State != "open" || free.Access.OpensAt != nil {
		t.Fatalf("open-now free lab should be open, got %+v", free.Access)
	}
	if !free.PubliclyOpen(now) {
		t.Fatal("open-now free lab should be downloadable")
	}

	premium := store.Lab{AccessTier: "premium", ReleaseAt: now.Add(72 * time.Hour), PublicOpen: true}
	premium.ApplyAccess(now, "free", false)
	if premium.Access == nil || premium.Access.State != "locked" {
		t.Fatalf("open-now premium lab must stay locked for free accounts, got %+v", premium.Access)
	}
	premium.ApplyAccess(now, "premium", false)
	if premium.Access == nil || premium.Access.State != "open" {
		t.Fatalf("open-now premium lab should open for subscribers, got %+v", premium.Access)
	}
	premium.ApplyAccess(now, "admin", true)
	if premium.Access == nil || premium.Access.State != "open" {
		t.Fatalf("open-now premium lab should open for admins, got %+v", premium.Access)
	}
	if premium.PubliclyOpen(now) {
		t.Fatal("premium payload must never be downloadable without a ticket")
	}
}

// A premium lab with no override keeps its normal schedule for subscribers and
// stays locked to free accounts forever.
func TestPremiumStaysProOnly(t *testing.T) {
	now := time.Now().UTC()
	lab := store.Lab{AccessTier: "premium", ReleaseAt: now.Add(-time.Hour)}

	lab.ApplyAccess(now, "free", false)
	if lab.Access == nil || lab.Access.State != "locked" {
		t.Fatalf("premium lab should stay locked for free accounts, got %+v", lab.Access)
	}
	lab.ApplyAccess(now, "premium", false)
	if lab.Access == nil || lab.Access.State != "open" {
		t.Fatalf("premium lab should open for subscribers, got %+v", lab.Access)
	}
}

// Advance Labs is a separate subscription: Pro, Squad and the legacy premium
// flag do not open it, and an Advance Labs plan does not open ordinary Pro
// labs.
func TestAdvanceLabsIsSeparateSubscription(t *testing.T) {
	now := time.Now().UTC()
	lab := store.Lab{AccessTier: "premium", Category: "Advance Labs", ReleaseAt: now.Add(-time.Hour), PublicOpen: true}

	for _, plan := range []string{"free", "pro", "squad", "premium"} {
		lab.ApplyAccess(now, plan, false)
		if lab.Access == nil || lab.Access.State != "locked" {
			t.Fatalf("plan %q should be locked out of Advance Labs, got %+v", plan, lab.Access)
		}
		if lab.Access.Tier != "advance" {
			t.Fatalf("advance lab should report tier advance, got %+v", lab.Access)
		}
	}

	lab.ApplyAccess(now, "advance", false)
	if lab.Access == nil || lab.Access.State != "open" {
		t.Fatalf("advance plan should open an Advance Labs lab, got %+v", lab.Access)
	}
	lab.ApplyAccess(now, "free", true)
	if lab.Access == nil || lab.Access.State != "open" {
		t.Fatalf("admin should open an Advance Labs lab, got %+v", lab.Access)
	}
	if lab.PubliclyOpen(now) {
		t.Fatal("Advance Labs payload must never be downloadable without a ticket")
	}

	proLab := store.Lab{AccessTier: "premium", Category: "Linux", ReleaseAt: now.Add(-time.Hour)}
	proLab.ApplyAccess(now, "advance", false)
	if proLab.Access == nil || proLab.Access.State != "locked" {
		t.Fatalf("advance plan should not open Pro labs, got %+v", proLab.Access)
	}
}

func TestEnterpriseEnvironmentsUsesAdvanceSubscription(t *testing.T) {
	now := time.Now().UTC()
	lab := store.Lab{AccessTier: "free", Category: "Enterprise Environments", ReleaseAt: now.Add(-time.Hour), PublicOpen: true}

	for _, plan := range []string{"free", "pro", "squad", "premium"} {
		lab.ApplyAccess(now, plan, false)
		if lab.Access == nil || lab.Access.State != "locked" {
			t.Fatalf("plan %q should be locked out of Enterprise Environments, got %+v", plan, lab.Access)
		}
		if lab.Access.Tier != "advance" {
			t.Fatalf("enterprise environment should report tier advance, got %+v", lab.Access)
		}
	}

	lab.ApplyAccess(now, "advance", false)
	if lab.Access == nil || lab.Access.State != "open" {
		t.Fatalf("advance plan should open an Enterprise Environments lab, got %+v", lab.Access)
	}
	if lab.PubliclyOpen(now) {
		t.Fatal("Enterprise Environments payload must never be downloadable without a ticket")
	}
}

func TestDownloadTicketCarriesAdvancePlan(t *testing.T) {
	a := ticketAPI()
	ticket := a.signDownloadTicket("lightsaber", "c", "advance", false, time.Now().Add(time.Minute))
	claim, ok := a.readDownloadTicket("lightsaber", ticket)
	if !ok || claim.Plan != "advance" {
		t.Fatalf("advance plan should survive the ticket, got %+v ok=%v", claim, ok)
	}
}

func TestDownloadTicketRejectsWrongSlugTamperAndExpiry(t *testing.T) {
	a := ticketAPI()
	ticket := a.signDownloadTicket("bone-vault", "c", "premium", false, time.Now().Add(time.Minute))

	if _, ok := a.readDownloadTicket("rotwood-docker", ticket); ok {
		t.Fatal("ticket for another slug should fail")
	}

	// Flip a middle signature character. (The final base64 character can carry
	// unused low bits, so changing it does not always change the decoded MAC.)
	parts := strings.Split(ticket, ".")
	sig := parts[len(parts)-1]
	at := len(sig) / 2
	replacement := byte('A')
	if sig[at] == 'A' {
		replacement = 'B'
	}
	tampered := strings.Join(parts[:len(parts)-1], ".") + "." + sig[:at] + string(replacement) + sig[at+1:]
	if _, ok := a.readDownloadTicket("bone-vault", tampered); ok {
		t.Fatal("tampered ticket should fail")
	}

	expired := a.signDownloadTicket("bone-vault", "c", "premium", false, time.Now().Add(-time.Second))
	if _, ok := a.readDownloadTicket("bone-vault", expired); ok {
		t.Fatal("expired ticket should fail")
	}

	if _, ok := a.readDownloadTicket("bone-vault", ""); ok {
		t.Fatal("empty ticket should fail")
	}
	if _, ok := a.readDownloadTicket("bone-vault", strings.Repeat("a", 10)); ok {
		t.Fatal("malformed ticket should fail")
	}
}
