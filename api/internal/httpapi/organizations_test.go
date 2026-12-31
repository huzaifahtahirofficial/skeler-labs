package httpapi

import (
	"errors"
	"strings"
	"testing"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

func TestNormalizeDomainHandlesPastedForms(t *testing.T) {
	cases := map[string]string{
		"nust.edu.pk":                        "nust.edu.pk",
		"  NUST.EDU.PK  ":                    "nust.edu.pk",
		"https://www.nust.edu.pk/admissions": "nust.edu.pk",
		"http://nust.edu.pk:8080":            "nust.edu.pk",
		"student@nust.edu.pk":                "nust.edu.pk",
		"@nust.edu.pk":                       "nust.edu.pk",
		"*.nust.edu.pk":                      "nust.edu.pk",
	}
	for raw, want := range cases {
		if got := normalizeDomain(raw); got != want {
			t.Errorf("normalizeDomain(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestBuildOrganizationInputNamesInvalidDomain(t *testing.T) {
	p := organizationPayload{
		Slug:    "nust-pk",
		Name:    "NUST",
		Domains: []string{"nust.edu.pk", "not a domain"},
	}
	_, msg := buildOrganizationInput(p)
	if !strings.Contains(msg, `"not a domain"`) {
		t.Fatalf("expected invalid domain to be named, got %q", msg)
	}
}

func TestBuildOrganizationInputDedupesNormalizedDomains(t *testing.T) {
	p := organizationPayload{
		Slug:    "nust-pk",
		Name:    "NUST",
		Domains: []string{"NUST.edu.pk", "https://www.nust.edu.pk/", "student@nust.edu.pk", "seecs.edu.pk"},
	}
	in, msg := buildOrganizationInput(p)
	if msg != "" {
		t.Fatalf("unexpected validation message: %q", msg)
	}
	if len(in.Domains) != 2 || in.Domains[0] != "nust.edu.pk" || in.Domains[1] != "seecs.edu.pk" {
		t.Fatalf("unexpected domains: %#v", in.Domains)
	}
}

func TestDomainTakenErrorMatchesSentinel(t *testing.T) {
	err := &store.DomainTakenError{Domains: []string{"skelersecurity.com"}}
	if !errors.Is(err, store.ErrDomainTaken) {
		t.Fatal("DomainTakenError should match ErrDomainTaken")
	}
	if !strings.Contains(err.Error(), "skelersecurity.com") {
		t.Fatalf("DomainTakenError should name the domain, got %q", err.Error())
	}
}
