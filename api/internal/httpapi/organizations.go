package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/skelersecurity/skeler-labs/internal/store"
)

// domainPattern accepts a lower-case host name with at least one dot. Seat
// attribution compares it to the part of a user's email after "@".
var domainPattern = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$`)

// organizationSlugPattern mirrors the database check constraint exactly so a
// two-character or trailing-dash slug never reaches Postgres as a 500.
var organizationSlugPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$`)

type organizationPayload struct {
	Slug           string   `json:"slug"`
	Name           string   `json:"name"`
	Kind           string   `json:"kind"`
	Country        string   `json:"country"`
	WebsiteURL     string   `json:"websiteUrl"`
	LogoURL        string   `json:"logoUrl"`
	About          string   `json:"about"`
	Seats          int      `json:"seats"`
	SeatPricePKR   int      `json:"seatPricePkr"`
	SeatPeriodDays int      `json:"seatPeriodDays"`
	BillingEmail   string   `json:"billingEmail"`
	IsPublic       *bool    `json:"isPublic"`
	IsActive       *bool    `json:"isActive"`
	Domains        []string `json:"domains"`
}

type universityApplicationPayload struct {
	Name         string `json:"name"`
	Kind         string `json:"kind"`
	Country      string `json:"country"`
	Domain       string `json:"domain"`
	ContactName  string `json:"contactName"`
	ContactEmail string `json:"contactEmail"`
	Seats        int    `json:"seats"`
	Message      string `json:"message"`
}

/* ------------------------------------------------------------------ public */

// handleUniversities is the public education directory. It never returns
// domains, billing details or member identities.
func (a *API) handleUniversities(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	boards, err := a.store.PublicBoards(ctx)
	if err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, boards)
}

// handleUniversityApply records an inbound seat request. It is public and rate
// limited per IP because it writes a row.
func (a *API) handleUniversityApply(w http.ResponseWriter, r *http.Request) {
	if ok, retry := a.limiter.allow("university-apply:"+clientIP(r), 5, 10*time.Minute); !ok {
		w.Header().Set("Retry-After", retrySeconds(retry))
		writeError(w, http.StatusTooManyRequests, "rate_limited", "Too many requests. Try again in a few minutes.")
		return
	}

	var p universityApplicationPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&p); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return
	}
	input, msg := buildOrganizationApplicationInput(p)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_application", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if _, err := a.store.CreateOrganizationApplication(ctx, input); err != nil {
		a.fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"received": true,
		"message":  "Your seat request is in. Our team replies from the billing address you shared.",
	})
}

/* ------------------------------------------------------------- admin: orgs */

func (a *API) handleAdminOrganizations(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.AdminOrganizations(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (a *API) handleAdminCreateOrganization(w http.ResponseWriter, r *http.Request) {
	payload, ok := decodeOrganizationPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildOrganizationInput(payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_organization", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	org, err := a.store.AdminCreateOrganization(ctx, input)
	if err != nil {
		a.organizationFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, org)
}

func (a *API) handleAdminUpdateOrganization(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}
	payload, ok := decodeOrganizationPayload(w, r)
	if !ok {
		return
	}
	input, msg := buildOrganizationInput(payload)
	if msg != "" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_organization", msg)
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	org, err := a.store.AdminUpdateOrganization(ctx, id, input)
	if err != nil {
		a.organizationFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, org)
}

func (a *API) handleAdminDeleteOrganization(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.AdminDeleteOrganization(ctx, id); err != nil {
		a.organizationFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

/* ----------------------------------------------------- admin: applications */

func (a *API) handleAdminOrganizationApplications(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := a.requestContext(r)
	defer cancel()

	items, err := a.store.OrganizationApplications(ctx)
	if err != nil {
		a.adminFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": len(items)})
}

func (a *API) handleAdminOrganizationApplicationStatus(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}
	var body struct {
		Status string `json:"status"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	if err := dec.Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return
	}
	body.Status = strings.ToLower(strings.TrimSpace(body.Status))
	if body.Status != "new" && body.Status != "contacted" && body.Status != "declined" {
		writeError(w, http.StatusUnprocessableEntity, "invalid_status",
			"Status must be new, contacted or declined. Approve converts the request instead.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	app, err := a.store.SetOrganizationApplicationStatus(ctx, id, body.Status)
	if err != nil {
		a.organizationFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, app)
}

func (a *API) handleAdminApproveOrganizationApplication(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	org, err := a.store.ApproveOrganizationApplication(ctx, id)
	if err != nil {
		a.organizationFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, org)
}

func (a *API) handleAdminDeleteOrganizationApplication(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !uuidPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid_id", "Invalid identifier.")
		return
	}

	ctx, cancel := a.requestContext(r)
	defer cancel()

	if err := a.store.DeleteOrganizationApplication(ctx, id); err != nil {
		a.organizationFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": true})
}

/* -------------------------------------------------------------- validation */

func (a *API) organizationFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not_found", "That record no longer exists.")
	case errors.Is(err, store.ErrSlugTaken):
		writeError(w, http.StatusConflict, "slug_taken", "That slug is already in use. Pick another.")
	case errors.Is(err, store.ErrDomainTaken):
		var taken *store.DomainTakenError
		if errors.As(err, &taken) && len(taken.Domains) > 0 {
			prefix := "This domain already belongs to another organization: "
			if len(taken.Domains) > 1 {
				prefix = "These domains already belong to another organization: "
			}
			writeError(w, http.StatusConflict, "domain_taken",
				prefix+strings.Join(taken.Domains, ", ")+".")
			return
		}
		writeError(w, http.StatusConflict, "domain_taken",
			"That email domain already belongs to another organization.")
	case errors.Is(err, store.ErrFreeMailDomain):
		writeError(w, http.StatusUnprocessableEntity, "free_mail_domain",
			"Public email providers like Gmail cannot be enrolled. Use the organization's own email domain.")
	case errors.Is(err, store.ErrApplicationHandled):
		writeError(w, http.StatusConflict, "application_handled", "This request has already been approved.")
	default:
		a.adminFail(w, err)
	}
}

func decodeOrganizationPayload(w http.ResponseWriter, r *http.Request) (organizationPayload, bool) {
	var payload organizationPayload
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32*1024))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&payload); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "Send a valid JSON payload.")
		return payload, false
	}
	return payload, true
}

func buildOrganizationInput(p organizationPayload) (store.OrganizationInput, string) {
	p.Slug = strings.ToLower(strings.TrimSpace(p.Slug))
	p.Name = strings.TrimSpace(p.Name)
	p.Kind = strings.ToLower(strings.TrimSpace(p.Kind))
	p.Country = strings.TrimSpace(p.Country)
	p.WebsiteURL = strings.TrimSpace(p.WebsiteURL)
	p.LogoURL = strings.TrimSpace(p.LogoURL)
	p.About = strings.TrimSpace(p.About)
	p.BillingEmail = strings.ToLower(strings.TrimSpace(p.BillingEmail))
	if p.Kind == "" {
		p.Kind = "university"
	}
	if p.SeatPeriodDays == 0 {
		p.SeatPeriodDays = 365
	}
	if p.SeatPricePKR < 0 {
		p.SeatPricePKR = 0
	}

	domains := make([]string, 0, len(p.Domains))
	seen := map[string]bool{}
	for _, raw := range p.Domains {
		domain := normalizeDomain(raw)
		if domain == "" || seen[domain] {
			continue
		}
		seen[domain] = true
		domains = append(domains, domain)
	}

	switch {
	case !organizationSlugPattern.MatchString(p.Slug):
		return store.OrganizationInput{}, "Slug must be 3-80 lowercase letters, numbers and dashes, starting and ending with a letter or number."
	case len(p.Name) < 2 || len(p.Name) > 120:
		return store.OrganizationInput{}, "Name must be between 2 and 120 characters."
	case p.Kind != "university" && p.Kind != "company":
		return store.OrganizationInput{}, "Kind must be university or company."
	case len(p.Country) > 80:
		return store.OrganizationInput{}, "Country is limited to 80 characters."
	case len(p.WebsiteURL) > 500:
		return store.OrganizationInput{}, "The website link is too long."
	case p.WebsiteURL != "" && !isHTTPURL(p.WebsiteURL):
		return store.OrganizationInput{}, "Website must start with http:// or https://."
	case len(p.LogoURL) > 500:
		return store.OrganizationInput{}, "The logo link is too long."
	case p.LogoURL != "" && !isThumbnailURL(p.LogoURL):
		return store.OrganizationInput{}, "Logo must be an http(s) link or a site path starting with /."
	case len(p.About) > 1000:
		return store.OrganizationInput{}, "About is limited to 1000 characters."
	case p.Seats < 0 || p.Seats > 100000:
		return store.OrganizationInput{}, "Seats must be between 0 and 100000."
	case p.SeatPricePKR > 100000000:
		return store.OrganizationInput{}, "Seat price is out of range."
	case p.SeatPeriodDays < 1 || p.SeatPeriodDays > 3650:
		return store.OrganizationInput{}, "Seat period must be between 1 and 3650 days."
	case p.BillingEmail != "" && !validEmail(p.BillingEmail):
		return store.OrganizationInput{}, "Enter a valid billing email."
	case len(domains) == 0:
		return store.OrganizationInput{}, "Add at least one email domain so accounts can be attributed."
	case len(domains) > 12:
		return store.OrganizationInput{}, "An organization can hold at most 12 domains."
	}
	for _, domain := range domains {
		if len(domain) > 120 || !domainPattern.MatchString(domain) {
			label := domain
			if len(label) > 80 {
				label = label[:80] + "..."
			}
			return store.OrganizationInput{}, fmt.Sprintf(
				"%q is not a valid email domain. Enter the part after @ in an email, like nust.edu.pk.", label)
		}
		if store.IsFreeMailDomain(domain) {
			return store.OrganizationInput{}, fmt.Sprintf(
				"%q is a public email provider and cannot be enrolled. Use the organization's own domain.", domain)
		}
	}

	public := true
	if p.IsPublic != nil {
		public = *p.IsPublic
	}
	active := true
	if p.IsActive != nil {
		active = *p.IsActive
	}

	return store.OrganizationInput{
		Slug:           p.Slug,
		Name:           p.Name,
		Kind:           p.Kind,
		Country:        p.Country,
		WebsiteURL:     p.WebsiteURL,
		LogoURL:        p.LogoURL,
		About:          p.About,
		Seats:          p.Seats,
		SeatPricePKR:   p.SeatPricePKR,
		SeatPeriodDays: p.SeatPeriodDays,
		BillingEmail:   p.BillingEmail,
		IsPublic:       public,
		IsActive:       active,
		Domains:        domains,
	}, ""
}

func buildOrganizationApplicationInput(p universityApplicationPayload) (store.OrganizationApplicationInput, string) {
	p.Name = strings.TrimSpace(p.Name)
	p.Kind = strings.ToLower(strings.TrimSpace(p.Kind))
	p.Country = strings.TrimSpace(p.Country)
	p.ContactName = strings.TrimSpace(p.ContactName)
	p.ContactEmail = strings.ToLower(strings.TrimSpace(p.ContactEmail))
	p.Message = strings.TrimSpace(p.Message)
	p.Domain = normalizeDomain(p.Domain)
	if p.Kind == "" {
		p.Kind = "university"
	}

	switch {
	case len(p.Name) < 2 || len(p.Name) > 120:
		return store.OrganizationApplicationInput{}, "Organization name must be between 2 and 120 characters."
	case p.Kind != "university" && p.Kind != "company":
		return store.OrganizationApplicationInput{}, "Choose university or company."
	case len(p.Country) > 80:
		return store.OrganizationApplicationInput{}, "Country is limited to 80 characters."
	case !domainPattern.MatchString(p.Domain) || len(p.Domain) > 120:
		return store.OrganizationApplicationInput{}, "Enter the email domain your members sign up with, such as university.edu."
	case store.IsFreeMailDomain(p.Domain):
		return store.OrganizationApplicationInput{}, "Public email providers like Gmail cannot be enrolled. Use your organization's own email domain."
	case len(p.ContactName) > 120:
		return store.OrganizationApplicationInput{}, "Contact name is limited to 120 characters."
	case !validEmail(p.ContactEmail):
		return store.OrganizationApplicationInput{}, "Enter a valid contact email."
	case p.Seats < 0 || p.Seats > 100000:
		return store.OrganizationApplicationInput{}, "Seats must be between 0 and 100000."
	case len(p.Message) > 1500:
		return store.OrganizationApplicationInput{}, "Message is limited to 1500 characters."
	}

	return store.OrganizationApplicationInput{
		Name:         p.Name,
		Kind:         p.Kind,
		Country:      p.Country,
		Domain:       p.Domain,
		ContactName:  p.ContactName,
		ContactEmail: p.ContactEmail,
		Seats:        p.Seats,
		Message:      p.Message,
	}, ""
}

// normalizeDomain reduces a pasted website URL, email address or bare host to
// the lower-case domain that is compared against the domain part of
// users.email_key.
func normalizeDomain(raw string) string {
	d := strings.ToLower(strings.TrimSpace(raw))
	d = strings.TrimPrefix(d, "https://")
	d = strings.TrimPrefix(d, "http://")
	if i := strings.IndexAny(d, "/?#"); i >= 0 {
		d = d[:i]
	}
	if i := strings.LastIndexByte(d, '@'); i >= 0 {
		d = d[i+1:]
	}
	d = strings.TrimPrefix(d, "*.")
	d = strings.TrimPrefix(d, "www.")
	d = strings.TrimRight(d, ".")
	if i := strings.IndexByte(d, ':'); i >= 0 {
		d = d[:i]
	}
	return d
}
