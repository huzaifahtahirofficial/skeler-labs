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

func TestDownloadTicketRejectsWrongSlugTamperAndExpiry(t *testing.T) {
	a := ticketAPI()
	ticket := a.signDownloadTicket("bone-vault", "c", "premium", false, time.Now().Add(time.Minute))

	if _, ok := a.readDownloadTicket("rotwood-docker", ticket); ok {
		t.Fatal("ticket for another slug should fail")
	}

	// Flip the last signature character; HMAC equality must reject it.
	last := ticket[len(ticket)-1]
	replacement := byte('A')
	if last == 'A' {
		replacement = 'B'
	}
	tampered := ticket[:len(ticket)-1] + string(replacement)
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
