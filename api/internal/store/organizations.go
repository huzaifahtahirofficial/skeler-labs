package store

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

const organizationColumns = `
    o.id::text, o.slug, o.name, o.kind, o.country, o.website_url, o.logo_url, o.about,
    o.seats, o.seat_price_pkr, o.seat_period_days, o.billing_email,
    o.is_public, o.is_active, o.created_at`

const organizationStats = `
    select od.organization_id, u.client_id, coalesce(sum(sv.points), 0)::int as xp
    from organization_domains od
    join users u on u.status = 'active'
        and split_part(u.email_key, '@', 2) = od.domain
    left join solves sv on sv.client_id = u.client_id
    group by od.organization_id, u.client_id`

// PublicBoards ranks listed organizations by the XP their members have earned,
// with universities and companies ranked separately. Domains are never
// returned on this surface.
func (s *Store) PublicBoards(ctx context.Context) (PublicBoards, error) {
	rows, err := s.pool.Query(ctx, `
		with member_xp as (`+organizationStats+`)
		select o.slug, o.name, o.kind, o.country, o.website_url, o.logo_url, o.about,
		       count(mx.client_id)::int, coalesce(sum(mx.xp), 0)::int
		from organizations o
		left join member_xp mx on mx.organization_id = o.id
		where o.is_active and o.is_public
		group by o.id
		order by o.kind, coalesce(sum(mx.xp), 0) desc, count(mx.client_id) desc, o.name`)
	if err != nil {
		return PublicBoards{}, fmt.Errorf("public boards: %w", err)
	}
	defer rows.Close()

	boards := PublicBoards{
		Universities: make([]University, 0, 16),
		Companies:    make([]University, 0, 16),
	}
	for rows.Next() {
		var u University
		if err := rows.Scan(&u.Slug, &u.Name, &u.Kind, &u.Country,
			&u.WebsiteURL, &u.LogoURL, &u.About, &u.Members, &u.Respects); err != nil {
			return PublicBoards{}, fmt.Errorf("scan public board: %w", err)
		}
		if u.Kind == "company" {
			boards.Companies = append(boards.Companies, u)
		} else {
			boards.Universities = append(boards.Universities, u)
		}
		boards.Total++
	}
	return boards, rows.Err()
}

// OrganizationForClient resolves the affiliation from the account's verified
// email domain. It returns nil when the domain is not enrolled.
func (s *Store) OrganizationForClient(ctx context.Context, clientID string) (*ProfileOrganization, error) {
	var org ProfileOrganization
	err := s.pool.QueryRow(ctx, `
		select o.slug, o.name, o.kind
		from users u
		join organization_domains od on od.domain = split_part(u.email_key, '@', 2)
		join organizations o on o.id = od.organization_id
		where u.client_id = $1 and o.is_active
		limit 1`, clientID).Scan(&org.Slug, &org.Name, &org.Kind)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("profile organization: %w", err)
	}
	return &org, nil
}

// AdminOrganizations lists every organization with seat usage and respects.
func (s *Store) AdminOrganizations(ctx context.Context) ([]Organization, error) {
	rows, err := s.pool.Query(ctx, `
		with member_xp as (`+organizationStats+`),
		stats as (
			select organization_id, count(*)::int as members, sum(xp)::int as respects
			from member_xp group by organization_id
		)
		select `+organizationColumns+`,
		       coalesce((select array_agg(domain order by domain)
		                 from organization_domains od where od.organization_id = o.id), '{}'),
		       coalesce(st.members, 0), coalesce(st.respects, 0)
		from organizations o
		left join stats st on st.organization_id = o.id
		order by o.name`)
	if err != nil {
		return nil, fmt.Errorf("admin organizations: %w", err)
	}
	defer rows.Close()

	items := make([]Organization, 0, 16)
	for rows.Next() {
		item, err := scanOrganization(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	if err := s.attachOrganizationExtras(ctx, items); err != nil {
		return nil, err
	}
	return items, nil
}

// attachOrganizationExtras fills the staff roster and class count that are
// only shown in the admin portal.
func (s *Store) attachOrganizationExtras(ctx context.Context, items []Organization) error {
	if len(items) == 0 {
		return nil
	}
	ids := make([]string, 0, len(items))
	index := make(map[string]int, len(items))
	for i := range items {
		ids = append(ids, items[i].ID)
		index[items[i].ID] = i
		items[i].Staff = []StaffMember{}
	}

	staffRows, err := s.pool.Query(ctx, `
		select os.organization_id::text, os.user_id::text, u.email, u.handle, os.role, os.created_at
		from organization_staff os
		join users u on u.id = os.user_id and u.status = 'active'
		where os.organization_id::text = any($1::text[])
		order by case os.role when 'admin' then 0 else 1 end, u.handle`, ids)
	if err != nil {
		return fmt.Errorf("organization staff: %w", err)
	}
	for staffRows.Next() {
		orgID, member, err := scanStaffMember(staffRows)
		if err != nil {
			return err
		}
		if idx, ok := index[orgID]; ok {
			items[idx].Staff = append(items[idx].Staff, member)
		}
	}
	if err := staffRows.Err(); err != nil {
		staffRows.Close()
		return err
	}
	staffRows.Close()

	countRows, err := s.pool.Query(ctx, `
		select organization_id::text, count(*)::int
		from classes
		where organization_id::text = any($1::text[])
		group by organization_id`, ids)
	if err != nil {
		return fmt.Errorf("organization classes: %w", err)
	}
	defer countRows.Close()
	for countRows.Next() {
		var orgID string
		var count int
		if err := countRows.Scan(&orgID, &count); err != nil {
			return fmt.Errorf("scan organization classes: %w", err)
		}
		if idx, ok := index[orgID]; ok {
			items[idx].Classes = count
		}
	}
	return countRows.Err()
}

func scanOrganization(row scanner) (Organization, error) {
	var o Organization
	err := row.Scan(
		&o.ID, &o.Slug, &o.Name, &o.Kind, &o.Country, &o.WebsiteURL, &o.LogoURL, &o.About,
		&o.Seats, &o.SeatPricePKR, &o.SeatPeriodDays, &o.BillingEmail,
		&o.IsPublic, &o.IsActive, &o.CreatedAt, &o.Domains, &o.Members, &o.Respects,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return Organization{}, ErrNotFound
	}
	if err != nil {
		return Organization{}, fmt.Errorf("scan organization: %w", err)
	}
	if o.Domains == nil {
		o.Domains = []string{}
	}
	return o, nil
}

func (s *Store) adminOrganization(ctx context.Context, id string) (Organization, error) {
	row := s.pool.QueryRow(ctx, `
		with member_xp as (`+organizationStats+`),
		stats as (
			select organization_id, count(*)::int as members, sum(xp)::int as respects
			from member_xp group by organization_id
		)
		select `+organizationColumns+`,
		       coalesce((select array_agg(domain order by domain)
		                 from organization_domains od where od.organization_id = o.id), '{}'),
		       coalesce(st.members, 0), coalesce(st.respects, 0)
		from organizations o
		left join stats st on st.organization_id = o.id
		where o.id::text = $1`, id)
	item, err := scanOrganization(row)
	if err != nil {
		return Organization{}, err
	}
	items := []Organization{item}
	if err := s.attachOrganizationExtras(ctx, items); err != nil {
		return Organization{}, err
	}
	return items[0], nil
}

// AdminCreateOrganization inserts an organization and its domains in one
// transaction. Existing accounts on those domains are attributed immediately
// because membership is derived from the domain table.
func (s *Store) AdminCreateOrganization(ctx context.Context, in OrganizationInput) (Organization, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Organization{}, fmt.Errorf("begin create organization: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var id string
	err = tx.QueryRow(ctx, `
		insert into organizations
			(slug, name, kind, country, website_url, logo_url, about,
			 seats, seat_price_pkr, seat_period_days, billing_email, is_public, is_active)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
		returning id::text`,
		in.Slug, in.Name, in.Kind, in.Country, in.WebsiteURL, in.LogoURL, in.About,
		in.Seats, in.SeatPricePKR, in.SeatPeriodDays, in.BillingEmail, in.IsPublic, in.IsActive,
	).Scan(&id)
	if err != nil {
		return Organization{}, wrapOrganizationErr(err)
	}
	if err := replaceOrganizationDomains(ctx, tx, id, in.Domains); err != nil {
		return Organization{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Organization{}, fmt.Errorf("commit create organization: %w", err)
	}
	return s.adminOrganization(ctx, id)
}

// AdminUpdateOrganization replaces the editable fields and domain set.
func (s *Store) AdminUpdateOrganization(ctx context.Context, id string, in OrganizationInput) (Organization, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Organization{}, fmt.Errorf("begin update organization: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	tag, err := tx.Exec(ctx, `
		update organizations set
			slug = $2, name = $3, kind = $4, country = $5, website_url = $6,
			logo_url = $7, about = $8, seats = $9, seat_price_pkr = $10,
			seat_period_days = $11, billing_email = $12, is_public = $13,
			is_active = $14, updated_at = now()
		where id::text = $1`,
		id, in.Slug, in.Name, in.Kind, in.Country, in.WebsiteURL, in.LogoURL, in.About,
		in.Seats, in.SeatPricePKR, in.SeatPeriodDays, in.BillingEmail, in.IsPublic, in.IsActive,
	)
	if err != nil {
		return Organization{}, wrapOrganizationErr(err)
	}
	if tag.RowsAffected() == 0 {
		return Organization{}, ErrNotFound
	}
	if err := replaceOrganizationDomains(ctx, tx, id, in.Domains); err != nil {
		return Organization{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Organization{}, fmt.Errorf("commit update organization: %w", err)
	}
	return s.adminOrganization(ctx, id)
}

// AdminDeleteOrganization removes the organization, its domains and any
// derived attribution. Accounts are untouched.
func (s *Store) AdminDeleteOrganization(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from organizations where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete organization: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

func replaceOrganizationDomains(ctx context.Context, tx pgx.Tx, organizationID string, domains []string) error {
	if err := checkOrganizationDomainsFree(ctx, tx, organizationID, domains); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `delete from organization_domains where organization_id::text = $1`, organizationID); err != nil {
		return fmt.Errorf("clear organization domains: %w", err)
	}
	seen := map[string]bool{}
	for _, domain := range domains {
		if domain == "" || seen[domain] {
			continue
		}
		if IsFreeMailDomain(domain) {
			return ErrFreeMailDomain
		}
		seen[domain] = true
		if _, err := tx.Exec(ctx,
			`insert into organization_domains (organization_id, domain) values ($1::uuid, $2)`,
			organizationID, domain); err != nil {
			return wrapOrganizationErr(err)
		}
	}
	return nil
}

// DomainTakenError carries the domains that already belong to another
// organization so the admin can be told exactly which field failed.
type DomainTakenError struct {
	Domains []string
}

func (e *DomainTakenError) Error() string {
	return "email domain already registered: " + strings.Join(e.Domains, ", ")
}

func (e *DomainTakenError) Is(target error) bool {
	return target == ErrDomainTaken
}

func checkOrganizationDomainsFree(ctx context.Context, tx pgx.Tx, organizationID string, domains []string) error {
	if len(domains) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, `
		select domain from organization_domains
		where domain = any($1::text[])
		  and ($2::text = '' or organization_id::text <> $2::text)
		order by domain`, domains, organizationID)
	if err != nil {
		return fmt.Errorf("check organization domains: %w", err)
	}
	defer rows.Close()
	taken := make([]string, 0, len(domains))
	for rows.Next() {
		var domain string
		if err := rows.Scan(&domain); err != nil {
			return fmt.Errorf("scan organization domain conflict: %w", err)
		}
		taken = append(taken, domain)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(taken) > 0 {
		return &DomainTakenError{Domains: taken}
	}
	return nil
}

// OrganizationApplications lists incoming seat requests, newest first with
// unhandled requests on top.
func (s *Store) OrganizationApplications(ctx context.Context) ([]OrganizationApplication, error) {
	rows, err := s.pool.Query(ctx, `
		select id::text, name, kind, country, domain, contact_name, contact_email,
		       seats, message, status, created_at, updated_at
		from organization_applications
		order by case status when 'new' then 0 when 'contacted' then 1 else 2 end,
		         created_at desc`)
	if err != nil {
		return nil, fmt.Errorf("organization applications: %w", err)
	}
	defer rows.Close()

	items := make([]OrganizationApplication, 0, 16)
	for rows.Next() {
		var a OrganizationApplication
		if err := rows.Scan(&a.ID, &a.Name, &a.Kind, &a.Country, &a.Domain,
			&a.ContactName, &a.ContactEmail, &a.Seats, &a.Message, &a.Status,
			&a.CreatedAt, &a.UpdatedAt); err != nil {
			return nil, fmt.Errorf("scan organization application: %w", err)
		}
		items = append(items, a)
	}
	return items, rows.Err()
}

// CreateOrganizationApplication records a public seat request.
func (s *Store) CreateOrganizationApplication(ctx context.Context, in OrganizationApplicationInput) (OrganizationApplication, error) {
	var a OrganizationApplication
	err := s.pool.QueryRow(ctx, `
		insert into organization_applications
			(name, kind, country, domain, contact_name, contact_email, seats, message)
		values ($1, $2, $3, $4, $5, $6, $7, $8)
		returning id::text, name, kind, country, domain, contact_name, contact_email,
		          seats, message, status, created_at, updated_at`,
		in.Name, in.Kind, in.Country, in.Domain, in.ContactName,
		in.ContactEmail, in.Seats, in.Message,
	).Scan(&a.ID, &a.Name, &a.Kind, &a.Country, &a.Domain, &a.ContactName,
		&a.ContactEmail, &a.Seats, &a.Message, &a.Status, &a.CreatedAt, &a.UpdatedAt)
	if err != nil {
		return OrganizationApplication{}, fmt.Errorf("create organization application: %w", err)
	}
	return a, nil
}

// SetOrganizationApplicationStatus marks a request as contacted, declined or
// new again. Approval is a separate conversion step.
func (s *Store) SetOrganizationApplicationStatus(ctx context.Context, id, status string) (OrganizationApplication, error) {
	var a OrganizationApplication
	err := s.pool.QueryRow(ctx, `
		update organization_applications set status = $2, updated_at = now()
		where id::text = $1
		returning id::text, name, kind, country, domain, contact_name, contact_email,
		          seats, message, status, created_at, updated_at`, id, status,
	).Scan(&a.ID, &a.Name, &a.Kind, &a.Country, &a.Domain, &a.ContactName,
		&a.ContactEmail, &a.Seats, &a.Message, &a.Status, &a.CreatedAt, &a.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return OrganizationApplication{}, ErrNotFound
	}
	if err != nil {
		return OrganizationApplication{}, fmt.Errorf("update organization application: %w", err)
	}
	return a, nil
}

// DeleteOrganizationApplication removes a request after it has been handled.
func (s *Store) DeleteOrganizationApplication(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from organization_applications where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete organization application: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// ApproveOrganizationApplication converts a request into a live organization
// in one transaction. Existing accounts on the domain attach immediately.
func (s *Store) ApproveOrganizationApplication(ctx context.Context, id string) (Organization, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Organization{}, fmt.Errorf("begin approve application: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var a OrganizationApplication
	err = tx.QueryRow(ctx, `
		select name, kind, country, domain, contact_name, contact_email, seats, status
		from organization_applications where id::text = $1 for update`, id,
	).Scan(&a.Name, &a.Kind, &a.Country, &a.Domain, &a.ContactName,
		&a.ContactEmail, &a.Seats, &a.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		return Organization{}, ErrNotFound
	}
	if err != nil {
		return Organization{}, fmt.Errorf("load application: %w", err)
	}
	if a.Status == "approved" {
		return Organization{}, ErrApplicationHandled
	}
	if IsFreeMailDomain(a.Domain) {
		return Organization{}, ErrFreeMailDomain
	}

	slug, err := uniqueOrganizationSlug(ctx, tx, a.Name)
	if err != nil {
		return Organization{}, err
	}
	var orgID string
	err = tx.QueryRow(ctx, `
		insert into organizations
			(slug, name, kind, country, seats, billing_email, is_public, is_active)
		values ($1, $2, $3, $4, $5, $6, true, true)
		returning id::text`, slug, a.Name, a.Kind, a.Country, a.Seats, a.ContactEmail,
	).Scan(&orgID)
	if err != nil {
		return Organization{}, wrapOrganizationErr(err)
	}
	if _, err := tx.Exec(ctx,
		`insert into organization_domains (organization_id, domain) values ($1::uuid, $2)`,
		orgID, a.Domain); err != nil {
		return Organization{}, wrapOrganizationErr(err)
	}
	if _, err := tx.Exec(ctx,
		`update organization_applications set status = 'approved', updated_at = now()
		 where id::text = $1`, id); err != nil {
		return Organization{}, fmt.Errorf("approve application: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return Organization{}, fmt.Errorf("commit approve application: %w", err)
	}
	return s.adminOrganization(ctx, orgID)
}

func uniqueOrganizationSlug(ctx context.Context, tx pgx.Tx, name string) (string, error) {
	base := slugFromName(name)
	for attempt := 1; attempt <= 50; attempt++ {
		candidate := base
		if attempt > 1 {
			candidate = base + "-" + strconv.Itoa(attempt)
		}
		var exists bool
		if err := tx.QueryRow(ctx,
			`select exists (select 1 from organizations where slug = $1)`, candidate).Scan(&exists); err != nil {
			return "", fmt.Errorf("check organization slug: %w", err)
		}
		if !exists {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("no free organization slug for %q", name)
}

func slugFromName(name string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(name) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
			dash = false
		default:
			if !dash && b.Len() > 0 {
				b.WriteByte('-')
				dash = true
			}
		}
		if b.Len() >= 60 {
			break
		}
	}
	slug := strings.Trim(b.String(), "-")
	if len(slug) < 3 {
		return "organization"
	}
	return slug
}

func wrapOrganizationErr(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		if strings.Contains(pgErr.ConstraintName, "organization_domains") {
			return ErrDomainTaken
		}
		return ErrSlugTaken
	}
	return err
}
