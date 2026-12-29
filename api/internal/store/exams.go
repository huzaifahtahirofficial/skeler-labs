package store

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ExamReportRetentionDays is how long a submitted exam report stays available
// after submission. Purged reports keep their metadata row for audit.
const ExamReportRetentionDays = 7

const (
	examReportPurgeInterval = 10 * time.Minute
	// ExamReceiptRetentionBusinessDays matches the payment receipt policy: the
	// uploaded enrollment receipt is kept for three business days.
	ExamReceiptRetentionBusinessDays = 3
)

var (
	ErrExamNotFound          = errors.New("exam not found")
	ErrExamSlugTaken         = errors.New("exam slug already exists")
	ErrExamEnrollmentExists  = errors.New("an open enrollment already exists for this exam")
	ErrExamInUse             = errors.New("exam already has enrollments")
	ErrExamClosed            = errors.New("exam is not open for enrollment")
	ErrExamNotApproved       = errors.New("enrollment is not approved")
	ErrExamNotStarted        = errors.New("exam has not been started yet")
	ErrExamExpired           = errors.New("exam time window has ended")
	ErrExamCompleted         = errors.New("exam is already completed")
	ErrExamAlreadyReviewed   = errors.New("enrollment has already been reviewed")
	ErrExamNoMachines        = errors.New("exam has no machines configured")
	ErrExamMachineNotFound   = errors.New("exam machine not found")
	ErrExamMachineTestLive   = errors.New("a live admin test session is attached to this exam machine")
	ErrExamLabNotFound       = errors.New("exam machine lab is not runnable")
	ErrExamMachineNotReady   = errors.New("every exam machine must be running before flags can be submitted")
	ErrExamReportExists      = errors.New("report has already been submitted")
	ErrExamReportUnavailable = errors.New("report not found or its retention window has passed")
	ErrExamPathNotFound      = errors.New("prerequisite learning path not found")
	ErrExamPathIncomplete    = errors.New("prerequisite learning path is not complete")
	ErrExamVoucherInvalid    = errors.New("exam voucher code is not valid")
)

// ExamDifferentiator is one titled paragraph describing what sets the exam apart.
type ExamDifferentiator struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

// ExamReportSection is one ordered chapter of the required exam report.
type ExamReportSection struct {
	Title string `json:"title"`
	Body  string `json:"body"`
}

// ExamPrerequisite is the viewer's progress through the learning path that must
// be completed before an exam voucher can be requested.
type ExamPrerequisite struct {
	Slug        string `json:"slug"`
	Title       string `json:"title"`
	Tagline     string `json:"tagline,omitempty"`
	LabCount    int    `json:"labCount"`
	SolvedCount int    `json:"solvedCount"`
	Completed   bool   `json:"completed"`
}

// Exam is one certification exam definition: a price, a duration window and a
// fixed group of machines that all belong to the same attempt.
type Exam struct {
	ID                 string               `json:"id"`
	Slug               string               `json:"slug"`
	Title              string               `json:"title"`
	Tagline            string               `json:"tagline"`
	Description        string               `json:"description"`
	Code               string               `json:"code,omitempty"`
	ArtworkURL         string               `json:"artworkUrl,omitempty"`
	PrerequisitePath   string               `json:"prerequisitePath,omitempty"`
	Audience           string               `json:"audience,omitempty"`
	Differentiators    []ExamDifferentiator `json:"differentiators"`
	ReportTemplateURL  string               `json:"reportTemplateUrl,omitempty"`
	ReportTemplateName string               `json:"reportTemplateName,omitempty"`
	ReportSections     []ExamReportSection  `json:"reportSections"`
	Prerequisite       *ExamPrerequisite    `json:"prerequisite,omitempty"`
	PricePKR           int                  `json:"pricePkr"`
	DurationMinutes    int                  `json:"durationMinutes"`
	IsActive           bool                 `json:"isActive"`
	MachineCount       int                  `json:"machineCount"`
	Machines           []ExamMachine        `json:"machines"`
	EnrollmentCount    int                  `json:"enrollmentCount,omitempty"`
	PendingCount       int                  `json:"pendingCount,omitempty"`
	CreatedAt          time.Time            `json:"createdAt"`
	UpdatedAt          time.Time            `json:"updatedAt"`
}

// ExamMachine binds one catalog lab to an exam position. Title and description
// are optional admin overrides; the catalog title is the fallback. TestSession
// is only populated for the admin portal: it is the live admin test launch for
// this machine, independent of any candidate enrollment.
type ExamMachine struct {
	ID          string      `json:"id"`
	ExamID      string      `json:"-"`
	LabSlug     string      `json:"labSlug"`
	LabTitle    string      `json:"labTitle,omitempty"`
	Title       string      `json:"title"`
	Description string      `json:"description"`
	Position    int         `json:"position"`
	TestSession *LabSession `json:"testSession,omitempty"`
}

// ExamMachineState is a machine plus the candidate's current lab session.
type ExamMachineState struct {
	ExamMachine
	Session *LabSession `json:"session,omitempty"`
}

// ExamSubmission records the flag attempts and the written report for one
// enrollment. Raw flags are never stored.
type ExamSubmission struct {
	EnrollmentID     string           `json:"-"`
	FlagsTotal       int              `json:"flagsTotal"`
	FlagsMatched     int              `json:"flagsMatched"`
	FlagsSubmitted   int              `json:"flagsSubmitted"`
	FlagsAccepted    bool             `json:"flagsAccepted"`
	FlagsDetail      []ExamFlagDetail `json:"-"`
	FlagsSubmittedAt *time.Time       `json:"flagsSubmittedAt,omitempty"`
	ReportFilename   string           `json:"reportFilename,omitempty"`
	ReportMIME       string           `json:"reportMime,omitempty"`
	ReportSizeBytes  int              `json:"reportSizeBytes,omitempty"`
	ReportSubmitted  *time.Time       `json:"reportSubmittedAt,omitempty"`
	ReportPurgeAfter *time.Time       `json:"reportPurgeAfter,omitempty"`
	ReportPurgedAt   *time.Time       `json:"reportPurgedAt,omitempty"`
	ReportAvailable  bool             `json:"reportAvailable"`
}

// ExamFlagDetail is the admin-only per-machine match record. FlagsTotal and
// FlagsMatched are omitted for single-flag machines.
type ExamFlagDetail struct {
	MachineID    string `json:"machineId"`
	Matched      bool   `json:"matched"`
	FlagsTotal   int    `json:"flagsTotal,omitempty"`
	FlagsMatched int    `json:"flagsMatched,omitempty"`
}

// ExamEnrollment is one candidate's paid attempt at an exam.
type ExamEnrollment struct {
	ID               string             `json:"id"`
	ExamID           string             `json:"examId"`
	ExamSlug         string             `json:"examSlug"`
	ExamTitle        string             `json:"examTitle"`
	DurationMinutes  int                `json:"durationMinutes"`
	UserID           string             `json:"userId,omitempty"`
	Email            string             `json:"email,omitempty"`
	Handle           string             `json:"handle,omitempty"`
	Status           string             `json:"status"`
	PaymentMethod    string             `json:"paymentMethod"`
	PaymentReference string             `json:"paymentReference"`
	PaymentNote      string             `json:"paymentNote,omitempty"`
	AmountPKR        int                `json:"amountPkr"`
	HasReceipt       bool               `json:"hasReceipt"`
	ReceiptUploaded  time.Time          `json:"receiptUploadedAt"`
	ReviewedAt       *time.Time         `json:"reviewedAt,omitempty"`
	ReviewNote       string             `json:"reviewNote,omitempty"`
	StartedAt        *time.Time         `json:"startedAt,omitempty"`
	ExpiresAt        *time.Time         `json:"expiresAt,omitempty"`
	CompletedAt      *time.Time         `json:"completedAt,omitempty"`
	CreatedAt        time.Time          `json:"createdAt"`
	UpdatedAt        time.Time          `json:"updatedAt"`
	Machines         []ExamMachineState `json:"machines"`
	Submission       *ExamSubmission    `json:"submission,omitempty"`
}

// ExamInput is the admin payload for creating or updating an exam.
type ExamInput struct {
	Slug               string
	Title              string
	Tagline            string
	Description        string
	Code               string
	ArtworkURL         string
	PrerequisitePath   string
	Audience           string
	Differentiators    []ExamDifferentiator
	ReportTemplateURL  string
	ReportTemplateName string
	ReportSections     []ExamReportSection
	PricePKR           int
	DurationMinutes    int
	IsActive           bool
}

// ExamVoucher is an admin-issued code that grants one exam attempt without a
// payment receipt. It is bound to a single exam.
type ExamVoucher struct {
	ID             string     `json:"id"`
	Code           string     `json:"code"`
	Label          string     `json:"label"`
	ExamID         string     `json:"examId"`
	ExamSlug       string     `json:"examSlug"`
	ExamTitle      string     `json:"examTitle"`
	MaxRedemptions int        `json:"maxRedemptions"`
	Redeemed       int        `json:"redeemed"`
	ExpiresAt      *time.Time `json:"expiresAt,omitempty"`
	IsActive       bool       `json:"isActive"`
	CreatedAt      time.Time  `json:"createdAt"`
}

// ExamVoucherInput is the validated admin payload for a new exam voucher.
type ExamVoucherInput struct {
	ExamID         string
	Label          string
	MaxRedemptions int
	ExpiresAt      *time.Time
}

// ExamMachineInput is the admin payload for adding a machine to an exam.
type ExamMachineInput struct {
	LabSlug     string
	Title       string
	Description string
	Position    int
}

// ExamLab is a runnable catalog lab the admin can attach to an exam.
type ExamLab struct {
	ID             string `json:"-"`
	Slug           string `json:"slug"`
	Title          string `json:"title"`
	Category       string `json:"category"`
	RuntimeImage   string `json:"-"`
	HostedProvider string `json:"-"`
}

// ExamLeaseInput describes one machine session request for an approved exam.
type ExamLeaseInput struct {
	EnrollmentID  string
	ExamMachineID string
	UserID        string
	LabID         string
	Slug          string
	Provider      string
	Region        string
}

const examColumns = `
    e.id::text, e.slug, e.title, e.tagline, e.description, e.price_pkr,
    e.duration_minutes, e.is_active, e.created_at, e.updated_at,
    e.code, e.artwork_url, e.prerequisite_path, e.audience, e.differentiators,
    e.report_template_url, e.report_template_name, e.report_sections,
    (select count(*)::int from exam_machines m where m.exam_id = e.id),
    (select count(*)::int from exam_enrollments en where en.exam_id = e.id),
    (select count(*)::int from exam_enrollments en where en.exam_id = e.id and en.status = 'pending')`

func scanExam(row scanner) (Exam, error) {
	var e Exam
	var diffRaw, sectionsRaw []byte
	err := row.Scan(
		&e.ID, &e.Slug, &e.Title, &e.Tagline, &e.Description, &e.PricePKR,
		&e.DurationMinutes, &e.IsActive, &e.CreatedAt, &e.UpdatedAt,
		&e.Code, &e.ArtworkURL, &e.PrerequisitePath, &e.Audience, &diffRaw,
		&e.ReportTemplateURL, &e.ReportTemplateName, &sectionsRaw,
		&e.MachineCount, &e.EnrollmentCount, &e.PendingCount,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return Exam{}, ErrExamNotFound
	}
	if err != nil {
		return Exam{}, err
	}
	e.Machines = []ExamMachine{}
	e.Differentiators = []ExamDifferentiator{}
	e.ReportSections = []ExamReportSection{}
	if len(diffRaw) > 0 {
		if err := json.Unmarshal(diffRaw, &e.Differentiators); err != nil {
			return Exam{}, fmt.Errorf("decode exam differentiators: %w", err)
		}
		if e.Differentiators == nil {
			e.Differentiators = []ExamDifferentiator{}
		}
	}
	if len(sectionsRaw) > 0 {
		if err := json.Unmarshal(sectionsRaw, &e.ReportSections); err != nil {
			return Exam{}, fmt.Errorf("decode exam report sections: %w", err)
		}
		if e.ReportSections == nil {
			e.ReportSections = []ExamReportSection{}
		}
	}
	return e, nil
}

func scanExamMachine(row scanner) (ExamMachine, error) {
	var m ExamMachine
	err := row.Scan(&m.ID, &m.ExamID, &m.LabSlug, &m.LabTitle, &m.Title, &m.Description, &m.Position)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamMachine{}, ErrExamMachineNotFound
	}
	return m, err
}

// ActiveExams lists the public exam catalog with its machines.
func (s *Store) ActiveExams(ctx context.Context) ([]Exam, error) {
	return s.listExams(ctx, true)
}

// AllExams lists every exam, inactive ones included, for the admin portal.
func (s *Store) AllExams(ctx context.Context) ([]Exam, error) {
	return s.listExams(ctx, false)
}

func (s *Store) listExams(ctx context.Context, activeOnly bool) ([]Exam, error) {
	filter := ""
	if activeOnly {
		filter = " where e.is_active"
	}
	rows, err := s.pool.Query(ctx,
		`select `+examColumns+` from exams e`+filter+` order by e.created_at asc, e.title asc`)
	if err != nil {
		return nil, fmt.Errorf("list exams: %w", err)
	}
	defer rows.Close()

	items := make([]Exam, 0, 8)
	index := make(map[string]int, 8)
	for rows.Next() {
		e, err := scanExam(rows)
		if err != nil {
			return nil, fmt.Errorf("scan exam: %w", err)
		}
		index[e.ID] = len(items)
		items = append(items, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate exams: %w", err)
	}
	if len(items) == 0 {
		return items, nil
	}

	mrows, err := s.pool.Query(ctx, `
		select m.id::text, m.exam_id::text, m.lab_slug, coalesce(l.title, ''), m.title, m.description, m.position
		  from exam_machines m
		  left join labs l on l.slug = m.lab_slug
		 order by m.position asc, m.created_at asc`)
	if err != nil {
		return nil, fmt.Errorf("list exam machines: %w", err)
	}
	defer mrows.Close()
	for mrows.Next() {
		m, err := scanExamMachine(mrows)
		if err != nil {
			return nil, fmt.Errorf("scan exam machine: %w", err)
		}
		if i, ok := index[m.ExamID]; ok {
			items[i].Machines = append(items[i].Machines, m)
		}
	}
	return items, mrows.Err()
}

// ExamBySlug resolves an active exam for public view and enrollment.
func (s *Store) ExamBySlug(ctx context.Context, slug string) (Exam, error) {
	e, err := scanExam(s.pool.QueryRow(ctx,
		`select `+examColumns+` from exams e where e.slug = $1 and e.is_active`, slug))
	if err != nil {
		return Exam{}, err
	}
	machines, err := s.examMachines(ctx, e.ID)
	if err != nil {
		return Exam{}, err
	}
	e.Machines = machines
	return e, nil
}

// ExamByID resolves any exam, including inactive ones, for the admin portal.
func (s *Store) ExamByID(ctx context.Context, id string) (Exam, error) {
	e, err := scanExam(s.pool.QueryRow(ctx,
		`select `+examColumns+` from exams e where e.id = $1::uuid`, id))
	if err != nil {
		return Exam{}, err
	}
	machines, err := s.examMachines(ctx, e.ID)
	if err != nil {
		return Exam{}, err
	}
	e.Machines = machines
	return e, nil
}

func (s *Store) examMachines(ctx context.Context, examID string) ([]ExamMachine, error) {
	rows, err := s.pool.Query(ctx, `
		select m.id::text, m.exam_id::text, m.lab_slug, coalesce(l.title, ''), m.title, m.description, m.position
		  from exam_machines m
		  left join labs l on l.slug = m.lab_slug
		 where m.exam_id = $1::uuid
		 order by m.position asc, m.created_at asc`, examID)
	if err != nil {
		return nil, fmt.Errorf("exam machines: %w", err)
	}
	defer rows.Close()
	out := make([]ExamMachine, 0, 4)
	for rows.Next() {
		m, err := scanExamMachine(rows)
		if err != nil {
			return nil, fmt.Errorf("scan exam machine: %w", err)
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// CreateExam inserts a new exam definition.
func (s *Store) CreateExam(ctx context.Context, in ExamInput) (Exam, error) {
	if err := s.checkExamPath(ctx, in.PrerequisitePath); err != nil {
		return Exam{}, err
	}
	diff, err := examDifferentiatorsJSON(in.Differentiators)
	if err != nil {
		return Exam{}, err
	}
	sections, err := examReportSectionsJSON(in.ReportSections)
	if err != nil {
		return Exam{}, err
	}
	var id string
	err = s.pool.QueryRow(ctx, `
		insert into exams (slug, title, tagline, description, price_pkr, duration_minutes, is_active,
			code, artwork_url, prerequisite_path, audience, differentiators,
			report_template_url, report_template_name, report_sections)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15::jsonb)
		returning id::text`,
		in.Slug, in.Title, in.Tagline, in.Description, in.PricePKR, in.DurationMinutes, in.IsActive,
		in.Code, in.ArtworkURL, in.PrerequisitePath, in.Audience, diff,
		in.ReportTemplateURL, in.ReportTemplateName, sections,
	).Scan(&id)
	if isUniqueViolation(err) {
		return Exam{}, ErrExamSlugTaken
	}
	if err != nil {
		return Exam{}, fmt.Errorf("create exam: %w", err)
	}
	return s.ExamByID(ctx, id)
}

// UpdateExam edits an exam definition in place.
func (s *Store) UpdateExam(ctx context.Context, id string, in ExamInput) (Exam, error) {
	if err := s.checkExamPath(ctx, in.PrerequisitePath); err != nil {
		return Exam{}, err
	}
	diff, err := examDifferentiatorsJSON(in.Differentiators)
	if err != nil {
		return Exam{}, err
	}
	sections, err := examReportSectionsJSON(in.ReportSections)
	if err != nil {
		return Exam{}, err
	}
	tag, err := s.pool.Exec(ctx, `
		update exams set
			slug = $2, title = $3, tagline = $4, description = $5,
			price_pkr = $6, duration_minutes = $7, is_active = $8,
			code = $9, artwork_url = $10, prerequisite_path = $11, audience = $12,
			differentiators = $13::jsonb,
			report_template_url = $14, report_template_name = $15, report_sections = $16::jsonb,
			updated_at = now()
		where id = $1::uuid`,
		id, in.Slug, in.Title, in.Tagline, in.Description, in.PricePKR, in.DurationMinutes, in.IsActive,
		in.Code, in.ArtworkURL, in.PrerequisitePath, in.Audience, diff,
		in.ReportTemplateURL, in.ReportTemplateName, sections)
	if isUniqueViolation(err) {
		return Exam{}, ErrExamSlugTaken
	}
	if err != nil {
		return Exam{}, fmt.Errorf("update exam: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return Exam{}, ErrExamNotFound
	}
	return s.ExamByID(ctx, id)
}

func (s *Store) checkExamPath(ctx context.Context, slug string) error {
	if slug == "" {
		return nil
	}
	var exists bool
	err := s.pool.QueryRow(ctx,
		`select exists(select 1 from lab_paths where slug = $1)`, slug).Scan(&exists)
	if err != nil {
		return fmt.Errorf("exam prerequisite path: %w", err)
	}
	if !exists {
		return ErrExamPathNotFound
	}
	return nil
}

func examDifferentiatorsJSON(items []ExamDifferentiator) ([]byte, error) {
	if items == nil {
		items = []ExamDifferentiator{}
	}
	data, err := json.Marshal(items)
	if err != nil {
		return nil, fmt.Errorf("encode exam differentiators: %w", err)
	}
	return data, nil
}

func examReportSectionsJSON(items []ExamReportSection) ([]byte, error) {
	if items == nil {
		items = []ExamReportSection{}
	}
	data, err := json.Marshal(items)
	if err != nil {
		return nil, fmt.Errorf("encode exam report sections: %w", err)
	}
	return data, nil
}

// DeleteExam removes an exam that has never been enrolled in.
func (s *Store) DeleteExam(ctx context.Context, id string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin delete exam: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var locked string
	err = tx.QueryRow(ctx, `select id::text from exams where id = $1::uuid for update`, id).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrExamNotFound
	}
	if err != nil {
		return fmt.Errorf("lock exam: %w", err)
	}
	var enrollments int
	if err := tx.QueryRow(ctx, `select count(*)::int from exam_enrollments where exam_id = $1::uuid`, id).Scan(&enrollments); err != nil {
		return fmt.Errorf("exam enrollments: %w", err)
	}
	if enrollments > 0 {
		return ErrExamInUse
	}
	var liveTests int
	if err := tx.QueryRow(ctx, `
		select count(*)::int
		  from lab_sessions ls
		  join exam_machines m on m.id = ls.exam_machine_id
		 where m.exam_id = $1::uuid
		   and ls.exam_enrollment_id is null
		   and ls.status in ('queued', 'starting', 'running')`, id).Scan(&liveTests); err != nil {
		return fmt.Errorf("exam live test sessions: %w", err)
	}
	if liveTests > 0 {
		return ErrExamMachineTestLive
	}
	if _, err := tx.Exec(ctx, `delete from exams where id = $1::uuid`, id); err != nil {
		return fmt.Errorf("delete exam: %w", err)
	}
	return tx.Commit(ctx)
}

// AddExamMachine attaches a runnable lab to an exam. Machines are locked once
// the first enrollment exists so a candidate's exam cannot change mid-attempt.
func (s *Store) AddExamMachine(ctx context.Context, examID string, in ExamMachineInput) (ExamMachine, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ExamMachine{}, fmt.Errorf("begin add machine: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var locked string
	err = tx.QueryRow(ctx, `select id::text from exams where id = $1::uuid for update`, examID).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamMachine{}, ErrExamNotFound
	}
	if err != nil {
		return ExamMachine{}, fmt.Errorf("lock exam: %w", err)
	}
	var enrollments int
	if err := tx.QueryRow(ctx, `select count(*)::int from exam_enrollments where exam_id = $1::uuid`, examID).Scan(&enrollments); err != nil {
		return ExamMachine{}, fmt.Errorf("exam enrollments: %w", err)
	}
	if enrollments > 0 {
		return ExamMachine{}, ErrExamInUse
	}
	var labTitle string
	err = tx.QueryRow(ctx, `
		select l.title from labs l
		 where l.slug = $1 and l.is_active
		   and (coalesce(l.runtime_image, '') <> '' or l.hosted_provider in ('fly', 'northflank'))`,
		in.LabSlug).Scan(&labTitle)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamMachine{}, ErrExamLabNotFound
	}
	if err != nil {
		return ExamMachine{}, fmt.Errorf("exam lab lookup: %w", err)
	}
	position := in.Position
	if position < 0 {
		position = 0
	}
	var id string
	err = tx.QueryRow(ctx, `
		insert into exam_machines (exam_id, lab_slug, title, description, position)
		values ($1::uuid, $2, $3, $4, $5)
		returning id::text`,
		examID, in.LabSlug, in.Title, in.Description, position).Scan(&id)
	if err != nil {
		return ExamMachine{}, fmt.Errorf("add exam machine: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return ExamMachine{}, fmt.Errorf("commit exam machine: %w", err)
	}
	return ExamMachine{
		ID:          id,
		ExamID:      examID,
		LabSlug:     in.LabSlug,
		LabTitle:    labTitle,
		Title:       in.Title,
		Description: in.Description,
		Position:    position,
	}, nil
}

// DeleteExamMachine removes a machine while the exam has no enrollments.
func (s *Store) DeleteExamMachine(ctx context.Context, examID, machineID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin delete machine: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var locked string
	err = tx.QueryRow(ctx, `select id::text from exams where id = $1::uuid for update`, examID).Scan(&locked)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrExamNotFound
	}
	if err != nil {
		return fmt.Errorf("lock exam: %w", err)
	}
	var enrollments int
	if err := tx.QueryRow(ctx, `select count(*)::int from exam_enrollments where exam_id = $1::uuid`, examID).Scan(&enrollments); err != nil {
		return fmt.Errorf("exam enrollments: %w", err)
	}
	if enrollments > 0 {
		return ErrExamInUse
	}
	var liveTests int
	if err := tx.QueryRow(ctx, `
		select count(*)::int
		  from lab_sessions
		 where exam_machine_id = $1::uuid
		   and exam_enrollment_id is null
		   and status in ('queued', 'starting', 'running')`, machineID).Scan(&liveTests); err != nil {
		return fmt.Errorf("machine live test sessions: %w", err)
	}
	if liveTests > 0 {
		return ErrExamMachineTestLive
	}
	tag, err := tx.Exec(ctx,
		`delete from exam_machines where id = $1::uuid and exam_id = $2::uuid`, machineID, examID)
	if err != nil {
		return fmt.Errorf("delete exam machine: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrExamMachineNotFound
	}
	return tx.Commit(ctx)
}

// ExamLabs lists every active catalog lab that can launch a session.
func (s *Store) ExamLabs(ctx context.Context) ([]ExamLab, error) {
	rows, err := s.pool.Query(ctx, `
		select l.id::text, l.slug, l.title, l.category, coalesce(l.runtime_image, ''), coalesce(l.hosted_provider, '')
		  from labs l
		 where l.is_active
		   and (coalesce(l.runtime_image, '') <> '' or l.hosted_provider in ('fly', 'northflank'))
		 order by l.category asc, l.title asc`)
	if err != nil {
		return nil, fmt.Errorf("exam labs: %w", err)
	}
	defer rows.Close()
	out := make([]ExamLab, 0, 16)
	for rows.Next() {
		var l ExamLab
		if err := rows.Scan(&l.ID, &l.Slug, &l.Title, &l.Category, &l.RuntimeImage, &l.HostedProvider); err != nil {
			return nil, fmt.Errorf("scan exam lab: %w", err)
		}
		out = append(out, l)
	}
	return out, rows.Err()
}

// ExamLabBySlug verifies that an exam machine still points at a runnable lab.
func (s *Store) ExamLabBySlug(ctx context.Context, slug string) (ExamLab, error) {
	var l ExamLab
	err := s.pool.QueryRow(ctx, `
		select l.id::text, l.slug, l.title, l.category, coalesce(l.runtime_image, ''), coalesce(l.hosted_provider, '')
		  from labs l
		 where l.slug = $1 and l.is_active
		   and (coalesce(l.runtime_image, '') <> '' or l.hosted_provider in ('fly', 'northflank'))`,
		slug).Scan(&l.ID, &l.Slug, &l.Title, &l.Category, &l.RuntimeImage, &l.HostedProvider)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamLab{}, ErrExamLabNotFound
	}
	if err != nil {
		return ExamLab{}, fmt.Errorf("exam lab: %w", err)
	}
	return l, nil
}

// CreateExamEnrollment records a paid exam registration with its receipt. The
// amount is recomputed from the exam row so a client cannot underpay.
func (s *Store) CreateExamEnrollment(
	ctx context.Context, userID, examSlug, method, reference, note, mime string, receipt []byte,
) (ExamEnrollment, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("begin enroll exam: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var examID string
	var price int
	var active bool
	err = tx.QueryRow(ctx,
		`select id::text, price_pkr, is_active from exams where slug = $1`, examSlug,
	).Scan(&examID, &price, &active)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamEnrollment{}, ErrExamNotFound
	}
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("exam lookup: %w", err)
	}
	if !active {
		return ExamEnrollment{}, ErrExamClosed
	}

	var exists bool
	if err := tx.QueryRow(ctx, `
		select exists(
			select 1 from exam_enrollments
			 where exam_id = $1::uuid and user_id = $2::uuid
			   and status in ('pending', 'approved', 'completed'))`, examID, userID,
	).Scan(&exists); err != nil {
		return ExamEnrollment{}, fmt.Errorf("exam enrollment check: %w", err)
	}
	if exists {
		return ExamEnrollment{}, ErrExamEnrollmentExists
	}

	var id string
	err = tx.QueryRow(ctx, `
		insert into exam_enrollments
			(exam_id, user_id, payment_method, payment_reference, payment_note,
			 amount_pkr, receipt_mime, receipt_data, receipt_purge_after)
		values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, add_business_days(now(), $9))
		returning id::text`,
		examID, userID, method, reference, note, price, mime, receipt, ExamReceiptRetentionBusinessDays,
	).Scan(&id)
	if isUniqueViolation(err) {
		return ExamEnrollment{}, ErrExamEnrollmentExists
	}
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("insert exam enrollment: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return ExamEnrollment{}, fmt.Errorf("commit exam enrollment: %w", err)
	}
	return s.ExamEnrollmentByID(ctx, id)
}

const examEnrollmentColumns = `
    en.id::text, en.exam_id::text, e.slug, e.title, e.duration_minutes,
    en.user_id::text, u.email, u.handle, en.status,
    en.payment_method, en.payment_reference, en.payment_note, en.amount_pkr,
    (en.receipt_data is not null and en.receipt_purge_after > now()),
    en.receipt_uploaded_at, en.reviewed_at, en.review_note,
    en.started_at, en.expires_at, en.completed_at, en.created_at, en.updated_at`

func scanExamEnrollment(row scanner) (ExamEnrollment, error) {
	var en ExamEnrollment
	err := row.Scan(
		&en.ID, &en.ExamID, &en.ExamSlug, &en.ExamTitle, &en.DurationMinutes,
		&en.UserID, &en.Email, &en.Handle, &en.Status,
		&en.PaymentMethod, &en.PaymentReference, &en.PaymentNote, &en.AmountPKR,
		&en.HasReceipt, &en.ReceiptUploaded, &en.ReviewedAt, &en.ReviewNote,
		&en.StartedAt, &en.ExpiresAt, &en.CompletedAt, &en.CreatedAt, &en.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamEnrollment{}, ErrNotFound
	}
	if err != nil {
		return ExamEnrollment{}, err
	}
	en.Machines = []ExamMachineState{}
	return en, nil
}

const examEnrollmentFrom = `
    from exam_enrollments en
    join exams e on e.id = en.exam_id
    join users u on u.id = en.user_id`

// UserExamEnrollments lists one account's attempts, newest first.
func (s *Store) UserExamEnrollments(ctx context.Context, userID string) ([]ExamEnrollment, error) {
	rows, err := s.pool.Query(ctx,
		`select `+examEnrollmentColumns+examEnrollmentFrom+`
		  where en.user_id = $1::uuid
		  order by en.created_at desc limit 50`, userID)
	if err != nil {
		return nil, fmt.Errorf("user exam enrollments: %w", err)
	}
	defer rows.Close()

	items := make([]ExamEnrollment, 0, 8)
	for rows.Next() {
		en, err := scanExamEnrollment(rows)
		if err != nil {
			return nil, fmt.Errorf("scan exam enrollment: %w", err)
		}
		items = append(items, en)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate exam enrollments: %w", err)
	}
	if err := s.attachEnrollmentDetails(ctx, items); err != nil {
		return nil, err
	}
	return items, nil
}

// AdminExamEnrollments lists every attempt with optional exam and status
// filters, pending payment reviews first.
func (s *Store) AdminExamEnrollments(ctx context.Context, examID, status string) ([]ExamEnrollment, error) {
	rows, err := s.pool.Query(ctx,
		`select `+examEnrollmentColumns+examEnrollmentFrom+`
		  where ($1 = '' or en.exam_id::text = $1)
		    and ($2 = '' or en.status = $2)
		  order by (en.status = 'pending') desc, en.created_at desc
		  limit 300`, examID, status)
	if err != nil {
		return nil, fmt.Errorf("admin exam enrollments: %w", err)
	}
	defer rows.Close()

	items := make([]ExamEnrollment, 0, 32)
	for rows.Next() {
		en, err := scanExamEnrollment(rows)
		if err != nil {
			return nil, fmt.Errorf("scan exam enrollment: %w", err)
		}
		items = append(items, en)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate exam enrollments: %w", err)
	}
	if err := s.attachEnrollmentDetails(ctx, items); err != nil {
		return nil, err
	}
	return items, nil
}

// ExamEnrollmentByID loads one attempt for the admin portal.
func (s *Store) ExamEnrollmentByID(ctx context.Context, id string) (ExamEnrollment, error) {
	en, err := scanExamEnrollment(s.pool.QueryRow(ctx,
		`select `+examEnrollmentColumns+examEnrollmentFrom+` where en.id = $1::uuid`, id))
	if err != nil {
		return ExamEnrollment{}, err
	}
	items := []ExamEnrollment{en}
	if err := s.attachEnrollmentDetails(ctx, items); err != nil {
		return ExamEnrollment{}, err
	}
	return items[0], nil
}

// ExamEnrollmentByIDForUser is scoped to the owner.
func (s *Store) ExamEnrollmentByIDForUser(ctx context.Context, id, userID string) (ExamEnrollment, error) {
	en, err := scanExamEnrollment(s.pool.QueryRow(ctx,
		`select `+examEnrollmentColumns+examEnrollmentFrom+`
		  where en.id = $1::uuid and en.user_id = $2::uuid`, id, userID))
	if err != nil {
		return ExamEnrollment{}, err
	}
	items := []ExamEnrollment{en}
	if err := s.attachEnrollmentDetails(ctx, items); err != nil {
		return ExamEnrollment{}, err
	}
	return items[0], nil
}

const examSubmissionColumns = `
    s.enrollment_id::text, s.flags_total, s.flags_matched, s.flags_submitted,
    s.flags_accepted, s.flags_detail, s.flags_submitted_at,
    s.report_filename, s.report_mime, s.report_size_bytes,
    s.report_submitted_at, s.report_purge_after, s.report_purged_at,
    (s.report_data is not null and s.report_purge_after > now())`

func scanExamSubmission(row scanner) (ExamSubmission, error) {
	var sub ExamSubmission
	var detailJSON []byte
	err := row.Scan(
		&sub.EnrollmentID, &sub.FlagsTotal, &sub.FlagsMatched, &sub.FlagsSubmitted,
		&sub.FlagsAccepted, &detailJSON, &sub.FlagsSubmittedAt,
		&sub.ReportFilename, &sub.ReportMIME, &sub.ReportSizeBytes,
		&sub.ReportSubmitted, &sub.ReportPurgeAfter, &sub.ReportPurgedAt,
		&sub.ReportAvailable,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamSubmission{}, ErrNotFound
	}
	if err != nil {
		return ExamSubmission{}, err
	}
	if len(detailJSON) > 0 {
		_ = json.Unmarshal(detailJSON, &sub.FlagsDetail)
	}
	return sub, nil
}

type rowQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

func examSubmissionByEnrollment(ctx context.Context, q rowQuerier, enrollmentID string) (ExamSubmission, error) {
	return scanExamSubmission(q.QueryRow(ctx,
		`select `+examSubmissionColumns+` from exam_submissions s where s.enrollment_id = $1::uuid`, enrollmentID))
}

func (s *Store) attachEnrollmentDetails(ctx context.Context, items []ExamEnrollment) error {
	if len(items) == 0 {
		return nil
	}
	examIDs := make([]string, 0, len(items))
	enrollIDs := make([]string, 0, len(items))
	seenExam := map[string]bool{}
	for _, it := range items {
		if !seenExam[it.ExamID] {
			seenExam[it.ExamID] = true
			examIDs = append(examIDs, it.ExamID)
		}
		enrollIDs = append(enrollIDs, it.ID)
	}

	byExam := map[string][]ExamMachine{}
	mrows, err := s.pool.Query(ctx, `
		select m.id::text, m.exam_id::text, m.lab_slug, coalesce(l.title, ''), m.title, m.description, m.position
		  from exam_machines m
		  left join labs l on l.slug = m.lab_slug
		 where m.exam_id::text = any($1::text[])
		 order by m.position asc, m.created_at asc`, examIDs)
	if err != nil {
		return fmt.Errorf("enrollment machines: %w", err)
	}
	for mrows.Next() {
		m, err := scanExamMachine(mrows)
		if err != nil {
			mrows.Close()
			return fmt.Errorf("scan enrollment machine: %w", err)
		}
		byExam[m.ExamID] = append(byExam[m.ExamID], m)
	}
	mrows.Close()
	if err := mrows.Err(); err != nil {
		return fmt.Errorf("iterate enrollment machines: %w", err)
	}

	subs := map[string]ExamSubmission{}
	srows, err := s.pool.Query(ctx,
		`select `+examSubmissionColumns+` from exam_submissions s
		  where s.enrollment_id::text = any($1::text[])`, enrollIDs)
	if err != nil {
		return fmt.Errorf("enrollment submissions: %w", err)
	}
	for srows.Next() {
		sub, err := scanExamSubmission(srows)
		if err != nil {
			srows.Close()
			return fmt.Errorf("scan enrollment submission: %w", err)
		}
		subs[sub.EnrollmentID] = sub
	}
	srows.Close()
	if err := srows.Err(); err != nil {
		return fmt.Errorf("iterate enrollment submissions: %w", err)
	}

	sessions := map[string]*LabSession{}
	lrows, err := s.pool.Query(ctx,
		`select `+labSessionColumns+` from lab_sessions s
		  where s.exam_enrollment_id::text = any($1::text[])
		  order by s.created_at desc`, enrollIDs)
	if err != nil {
		return fmt.Errorf("enrollment sessions: %w", err)
	}
	for lrows.Next() {
		sess, err := scanLabSession(lrows)
		if err != nil {
			lrows.Close()
			return fmt.Errorf("scan enrollment session: %w", err)
		}
		key := sess.ExamEnrollmentID + "|" + sess.ExamMachineID
		if _, ok := sessions[key]; !ok {
			copy := sess
			sessions[key] = &copy
		}
	}
	lrows.Close()
	if err := lrows.Err(); err != nil {
		return fmt.Errorf("iterate enrollment sessions: %w", err)
	}

	for i := range items {
		machines := byExam[items[i].ExamID]
		states := make([]ExamMachineState, 0, len(machines))
		for _, m := range machines {
			st := ExamMachineState{ExamMachine: m}
			if sess, ok := sessions[items[i].ID+"|"+m.ID]; ok {
				copy := *sess
				st.Session = &copy
			}
			states = append(states, st)
		}
		items[i].Machines = states
		if sub, ok := subs[items[i].ID]; ok {
			copy := sub
			items[i].Submission = &copy
		}
	}
	return nil
}

// ExamEnrollmentReceipt returns the stored payment screenshot for the admin
// portal while it is inside the retention window.
func (s *Store) ExamEnrollmentReceipt(ctx context.Context, id string) (string, []byte, error) {
	var mime string
	var data []byte
	err := s.pool.QueryRow(ctx, `
		select receipt_mime, receipt_data
		  from exam_enrollments
		 where id::text = $1
		   and receipt_data is not null
		   and receipt_mime <> ''
		   and receipt_purge_after > now()`, id).Scan(&mime, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, ErrNotFound
	}
	if err != nil {
		return "", nil, fmt.Errorf("exam receipt: %w", err)
	}
	return mime, data, nil
}

// ApproveExamEnrollment marks a paid registration approved. The exam clock is
// not started here: the candidate starts the exam when ready. Retrying an
// already-approved attempt is idempotent.
func (s *Store) ApproveExamEnrollment(ctx context.Context, id, reviewerID string) (ExamEnrollment, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("begin approve enrollment: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status string
	var expiresAt *time.Time
	var examID string
	err = tx.QueryRow(ctx, `
		select en.status, en.expires_at, en.exam_id::text
		  from exam_enrollments en
		 where en.id = $1::uuid
		 for update of en`, id).Scan(&status, &expiresAt, &examID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamEnrollment{}, ErrNotFound
	}
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("lock enrollment: %w", err)
	}
	if status == "approved" {
		if expiresAt == nil || expiresAt.After(time.Now().UTC()) {
			if err := tx.Commit(ctx); err != nil {
				return ExamEnrollment{}, fmt.Errorf("commit enrollment retry: %w", err)
			}
			return s.ExamEnrollmentByID(ctx, id)
		}
		return ExamEnrollment{}, ErrExamAlreadyReviewed
	}
	if status != "pending" {
		return ExamEnrollment{}, ErrExamAlreadyReviewed
	}
	var machines int
	if err := tx.QueryRow(ctx, `select count(*)::int from exam_machines where exam_id = $1::uuid`, examID).Scan(&machines); err != nil {
		return ExamEnrollment{}, fmt.Errorf("enrollment machine count: %w", err)
	}
	if machines == 0 {
		return ExamEnrollment{}, ErrExamNoMachines
	}
	_, err = tx.Exec(ctx, `
		update exam_enrollments set
			status = 'approved', reviewed_by = nullif($2, '')::uuid, reviewed_at = now(),
			review_note = '', updated_at = now()
		where id = $1::uuid`, id, reviewerID)
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("approve enrollment: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return ExamEnrollment{}, fmt.Errorf("commit approve enrollment: %w", err)
	}
	return s.ExamEnrollmentByID(ctx, id)
}

// StartExamEnrollment begins the candidate-controlled exam clock exactly once.
// The first call fixes started_at and the deadline; later calls return the
// running attempt unchanged so a retry never extends the time frame.
func (s *Store) StartExamEnrollment(ctx context.Context, id, userID string) (ExamEnrollment, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("begin start enrollment: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status, ownerID string
	var startedAt, expiresAt *time.Time
	var duration int
	var examID string
	err = tx.QueryRow(ctx, `
		select en.status, en.user_id::text, en.started_at, en.expires_at, e.duration_minutes, en.exam_id::text
		  from exam_enrollments en
		  join exams e on e.id = en.exam_id
		 where en.id = $1::uuid
		 for update of en`, id).Scan(&status, &ownerID, &startedAt, &expiresAt, &duration, &examID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamEnrollment{}, ErrNotFound
	}
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("lock enrollment start: %w", err)
	}
	if ownerID != userID {
		return ExamEnrollment{}, ErrNotFound
	}
	if status == "completed" {
		return ExamEnrollment{}, ErrExamCompleted
	}
	if status == "expired" {
		return ExamEnrollment{}, ErrExamExpired
	}
	if status != "approved" {
		return ExamEnrollment{}, ErrExamNotApproved
	}
	if startedAt != nil {
		if expiresAt != nil && expiresAt.After(time.Now().UTC()) {
			if err := tx.Commit(ctx); err != nil {
				return ExamEnrollment{}, fmt.Errorf("commit enrollment start retry: %w", err)
			}
			return s.ExamEnrollmentByID(ctx, id)
		}
		return ExamEnrollment{}, ErrExamExpired
	}
	var machines int
	if err := tx.QueryRow(ctx, `select count(*)::int from exam_machines where exam_id = $1::uuid`, examID).Scan(&machines); err != nil {
		return ExamEnrollment{}, fmt.Errorf("enrollment start machine count: %w", err)
	}
	if machines == 0 {
		return ExamEnrollment{}, ErrExamNoMachines
	}
	if _, err := tx.Exec(ctx, `
		update exam_enrollments set
			started_at = now(),
			expires_at = now() + make_interval(mins => $2),
			updated_at = now()
		where id = $1::uuid and started_at is null`, id, duration); err != nil {
		return ExamEnrollment{}, fmt.Errorf("start enrollment: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return ExamEnrollment{}, fmt.Errorf("commit start enrollment: %w", err)
	}
	return s.ExamEnrollmentByID(ctx, id)
}

// RejectExamEnrollment closes a pending registration with an operator note.
func (s *Store) RejectExamEnrollment(ctx context.Context, id, reviewerID, note string) (ExamEnrollment, error) {
	var status string
	err := s.pool.QueryRow(ctx,
		`select status from exam_enrollments where id = $1::uuid`, id).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamEnrollment{}, ErrNotFound
	}
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("enrollment status: %w", err)
	}
	if status != "pending" {
		return ExamEnrollment{}, ErrExamAlreadyReviewed
	}
	_, err = s.pool.Exec(ctx, `
		update exam_enrollments set
			status = 'rejected', reviewed_by = nullif($2, '')::uuid,
			reviewed_at = now(), review_note = $3, updated_at = now()
		where id = $1::uuid`, id, reviewerID, note)
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("reject enrollment: %w", err)
	}
	return s.ExamEnrollmentByID(ctx, id)
}

// ExpireExamEnrollments closes approved attempts whose time frame has elapsed.
func (s *Store) ExpireExamEnrollments(ctx context.Context) (int64, error) {
	tag, err := s.pool.Exec(ctx, `
		update exam_enrollments
		   set status = 'expired', updated_at = now()
		 where status = 'approved' and expires_at <= now()`)
	if err != nil {
		return 0, fmt.Errorf("expire exam enrollments: %w", err)
	}
	return tag.RowsAffected(), nil
}

// LeaseExamLabSession reserves a paid pool slot for one exam machine. Every
// session of an attempt shares the enrollment's fixed expiry: promotion and
// launch never extend it.
func (s *Store) LeaseExamLabSession(ctx context.Context, in ExamLeaseInput, slots []string) (LabSession, error) {
	if in.EnrollmentID == "" || in.ExamMachineID == "" || in.UserID == "" || in.LabID == "" || in.Slug == "" {
		return LabSession{}, errors.New("lease exam lab session: missing identity")
	}
	if in.Provider != "fly" && in.Provider != "fly_paid" && in.Provider != "northflank" {
		return LabSession{}, errors.New("lease exam lab session: unknown provider")
	}
	if in.Provider == "fly" || in.Provider == "fly_paid" {
		slots = cleanSlots(slots)
		if len(slots) == 0 {
			return LabSession{}, errors.New("lease exam lab session: no slots configured")
		}
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return LabSession{}, fmt.Errorf("lease exam begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext('skeler-lab-slot-lease'))`); err != nil {
		return LabSession{}, fmt.Errorf("lease exam lock: %w", err)
	}

	var status, ownerID string
	var expiresAt *time.Time
	err = tx.QueryRow(ctx, `
		select status, user_id::text, expires_at
		  from exam_enrollments
		 where id = $1::uuid
		 for update`, in.EnrollmentID).Scan(&status, &ownerID, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return LabSession{}, ErrNotFound
	}
	if err != nil {
		return LabSession{}, fmt.Errorf("lock exam enrollment: %w", err)
	}
	if ownerID != in.UserID {
		return LabSession{}, ErrNotFound
	}
	if status == "completed" {
		return LabSession{}, ErrExamCompleted
	}
	if status != "approved" {
		return LabSession{}, ErrExamNotApproved
	}
	if expiresAt == nil {
		return LabSession{}, ErrExamNotStarted
	}
	if !expiresAt.After(time.Now().UTC()) {
		return LabSession{}, ErrExamExpired
	}

	var belongs int
	if err := tx.QueryRow(ctx, `
		select count(*)::int from exam_machines m
		 where m.id = $1::uuid
		   and m.exam_id = (select exam_id from exam_enrollments where id = $2::uuid)`,
		in.ExamMachineID, in.EnrollmentID).Scan(&belongs); err != nil {
		return LabSession{}, fmt.Errorf("exam machine check: %w", err)
	}
	if belongs == 0 {
		return LabSession{}, ErrExamMachineNotFound
	}

	if _, err := tx.Exec(ctx, `
		update lab_sessions
		   set status = 'expired', ended_at = coalesce(ended_at, now()),
		       vpn_conf = '', vpn_relay_conf = '', vpn_relay_endpoint = '', vpn_relay_token = '',
		       launch_claimed_at = null, updated_at = now(), usage_recorded = true
		 where exam_enrollment_id = $1::uuid and exam_machine_id = $2::uuid
		   and status in ('queued', 'starting', 'running')
		   and expires_at <= now()`, in.EnrollmentID, in.ExamMachineID); err != nil {
		return LabSession{}, fmt.Errorf("lease exam expire stale: %w", err)
	}

	existing, err := scanLabSession(tx.QueryRow(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.exam_enrollment_id = $1::uuid and s.exam_machine_id = $2::uuid
		  and s.status in ('queued', 'starting', 'running')
		  and s.expires_at > now()
		order by s.created_at desc
		limit 1`, in.EnrollmentID, in.ExamMachineID))
	if err == nil {
		if err := tx.Commit(ctx); err != nil {
			return LabSession{}, fmt.Errorf("lease exam commit: %w", err)
		}
		return existing, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return LabSession{}, fmt.Errorf("lease exam existing: %w", err)
	}

	slot := ""
	statusOut := "starting"
	position := 0
	if in.Provider == "fly" || in.Provider == "fly_paid" {
		used, err := usedSlots(ctx, tx, in.Provider)
		if err != nil {
			return LabSession{}, err
		}
		slot = firstFreeSlot(slots, used)
		if slot == "" {
			statusOut = "queued"
			if err := tx.QueryRow(ctx,
				`select count(*)::int from lab_sessions where status = 'queued' and provider = $1`,
				in.Provider,
			).Scan(&position); err != nil {
				return LabSession{}, fmt.Errorf("lease exam queue count: %w", err)
			}
			position++
		}
	}

	session, err := scanLabSession(tx.QueryRow(ctx, `
		insert into lab_sessions as s
			(user_id, lab_id, slug, status, provider, slot_app, region, queue_position,
			 expires_at, exam_enrollment_id, exam_machine_id)
		values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10::uuid, $11::uuid)
		returning `+labSessionColumns,
		in.UserID, in.LabID, in.Slug, statusOut, in.Provider, nullableSlot(slot), in.Region, position,
		*expiresAt, in.EnrollmentID, in.ExamMachineID,
	))
	if err != nil {
		return LabSession{}, fmt.Errorf("lease exam insert: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return LabSession{}, fmt.Errorf("lease exam commit: %w", err)
	}
	return session, nil
}

// ExamEnrollmentSessions lists every lab session created for an attempt.
func (s *Store) ExamEnrollmentSessions(ctx context.Context, enrollmentID string) ([]LabSession, error) {
	rows, err := s.pool.Query(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.exam_enrollment_id = $1::uuid
		order by s.created_at desc`, enrollmentID)
	if err != nil {
		return nil, fmt.Errorf("exam enrollment sessions: %w", err)
	}
	defer rows.Close()
	var out []LabSession
	for rows.Next() {
		sess, err := scanLabSession(rows)
		if err != nil {
			return nil, fmt.Errorf("scan exam session: %w", err)
		}
		out = append(out, sess)
	}
	return out, rows.Err()
}

// AdminExamLeaseInput describes one direct admin test launch of an exam
// machine. It is not tied to a candidate enrollment.
type AdminExamLeaseInput struct {
	ExamID        string
	ExamMachineID string
	UserID        string
	LabID         string
	Slug          string
	Provider      string
	Region        string
	TTL           time.Duration
}

// LeaseAdminExamMachineSession reserves a paid pool slot for an admin test
// launch of one exam machine. The row carries no enrollment, so it runs on the
// normal pool TTL and counts against the pool budget rather than a user quota.
func (s *Store) LeaseAdminExamMachineSession(ctx context.Context, in AdminExamLeaseInput, slots []string) (LabSession, error) {
	if in.ExamID == "" || in.ExamMachineID == "" || in.UserID == "" || in.LabID == "" || in.Slug == "" {
		return LabSession{}, errors.New("lease admin exam session: missing identity")
	}
	if in.Provider != "fly" && in.Provider != "fly_paid" && in.Provider != "northflank" {
		return LabSession{}, errors.New("lease admin exam session: unknown provider")
	}
	if in.Provider == "fly" || in.Provider == "fly_paid" {
		slots = cleanSlots(slots)
		if len(slots) == 0 {
			return LabSession{}, errors.New("lease admin exam session: no slots configured")
		}
	}
	if in.TTL <= 0 {
		in.TTL = 35 * time.Minute
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return LabSession{}, fmt.Errorf("lease admin exam begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtext('skeler-lab-slot-lease'))`); err != nil {
		return LabSession{}, fmt.Errorf("lease admin exam lock: %w", err)
	}

	var belongs int
	if err := tx.QueryRow(ctx, `
		select count(*)::int from exam_machines m
		 where m.id = $1::uuid and m.exam_id = $2::uuid`,
		in.ExamMachineID, in.ExamID).Scan(&belongs); err != nil {
		return LabSession{}, fmt.Errorf("admin exam machine check: %w", err)
	}
	if belongs == 0 {
		return LabSession{}, ErrExamMachineNotFound
	}

	if _, err := tx.Exec(ctx, `
		update lab_sessions
		   set status = 'expired', ended_at = coalesce(ended_at, now()),
		       vpn_conf = '', vpn_relay_conf = '', vpn_relay_endpoint = '', vpn_relay_token = '',
		       launch_claimed_at = null, updated_at = now(), usage_recorded = true
		 where exam_enrollment_id is null and exam_machine_id = $1::uuid
		   and status in ('queued', 'starting', 'running')
		   and expires_at <= now()`, in.ExamMachineID); err != nil {
		return LabSession{}, fmt.Errorf("lease admin exam expire stale: %w", err)
	}

	existing, err := scanLabSession(tx.QueryRow(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.exam_enrollment_id is null and s.exam_machine_id = $1::uuid
		  and s.status in ('queued', 'starting', 'running')
		  and s.expires_at > now()
		order by s.created_at desc
		limit 1`, in.ExamMachineID))
	if err == nil {
		if err := tx.Commit(ctx); err != nil {
			return LabSession{}, fmt.Errorf("lease admin exam commit: %w", err)
		}
		return existing, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return LabSession{}, fmt.Errorf("lease admin exam existing: %w", err)
	}

	slot := ""
	statusOut := "starting"
	position := 0
	if in.Provider == "fly" || in.Provider == "fly_paid" {
		used, err := usedSlots(ctx, tx, in.Provider)
		if err != nil {
			return LabSession{}, err
		}
		slot = firstFreeSlot(slots, used)
		if slot == "" {
			statusOut = "queued"
			if err := tx.QueryRow(ctx,
				`select count(*)::int from lab_sessions where status = 'queued' and provider = $1`,
				in.Provider,
			).Scan(&position); err != nil {
				return LabSession{}, fmt.Errorf("lease admin exam queue count: %w", err)
			}
			position++
		}
	}

	session, err := scanLabSession(tx.QueryRow(ctx, `
		insert into lab_sessions as s
			(user_id, lab_id, slug, status, provider, slot_app, region, queue_position,
			 expires_at, exam_machine_id)
		values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10::uuid)
		returning `+labSessionColumns,
		in.UserID, in.LabID, in.Slug, statusOut, in.Provider, nullableSlot(slot), in.Region, position,
		time.Now().UTC().Add(in.TTL), in.ExamMachineID,
	))
	if err != nil {
		return LabSession{}, fmt.Errorf("lease admin exam insert: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return LabSession{}, fmt.Errorf("lease admin exam commit: %w", err)
	}
	return session, nil
}

// LiveAdminExamMachineSessions returns the live direct admin test session for
// each requested exam machine, keyed by machine id.
func (s *Store) LiveAdminExamMachineSessions(ctx context.Context, machineIDs []string) (map[string]LabSession, error) {
	out := map[string]LabSession{}
	if len(machineIDs) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.exam_enrollment_id is null
		  and s.exam_machine_id is not null
		  and s.exam_machine_id::text = any($1::text[])
		  and s.status in ('queued', 'starting', 'running')
		  and s.expires_at > now()
		order by s.created_at desc`, machineIDs)
	if err != nil {
		return nil, fmt.Errorf("admin exam machine sessions: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		sess, err := scanLabSession(rows)
		if err != nil {
			return nil, fmt.Errorf("scan admin exam session: %w", err)
		}
		if _, ok := out[sess.ExamMachineID]; !ok {
			out[sess.ExamMachineID] = sess
		}
	}
	return out, rows.Err()
}

// AdminExamMachineLiveSessions lists the live direct admin test sessions for
// one exam machine.
func (s *Store) AdminExamMachineLiveSessions(ctx context.Context, machineID string) ([]LabSession, error) {
	rows, err := s.pool.Query(ctx, `
		select `+labSessionColumns+`
		from lab_sessions s
		where s.exam_enrollment_id is null
		  and s.exam_machine_id = $1::uuid
		  and s.status in ('queued', 'starting', 'running')
		order by s.created_at desc`, machineID)
	if err != nil {
		return nil, fmt.Errorf("admin exam machine live sessions: %w", err)
	}
	defer rows.Close()
	var out []LabSession
	for rows.Next() {
		sess, err := scanLabSession(rows)
		if err != nil {
			return nil, fmt.Errorf("scan admin exam live session: %w", err)
		}
		out = append(out, sess)
	}
	return out, rows.Err()
}

// SubmitExamFlags checks every flag collected from the attempt's machines in a
// single submission. All machine flags must match for the submission to be
// accepted; submitting the report does not depend on flag acceptance.
func (s *Store) SubmitExamFlags(ctx context.Context, enrollmentID, userID string, tokens []string) (ExamSubmission, error) {
	hashes := make([]string, 0, len(tokens))
	seenHash := map[string]bool{}
	for _, raw := range tokens {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		h := HashFlag(raw)
		if seenHash[h] {
			continue
		}
		seenHash[h] = true
		hashes = append(hashes, h)
	}

	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ExamSubmission{}, fmt.Errorf("begin submit flags: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status, ownerID, examID string
	var expiresAt *time.Time
	err = tx.QueryRow(ctx, `
		select status, user_id::text, exam_id::text, expires_at
		  from exam_enrollments
		 where id = $1::uuid
		 for update`, enrollmentID).Scan(&status, &ownerID, &examID, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamSubmission{}, ErrNotFound
	}
	if err != nil {
		return ExamSubmission{}, fmt.Errorf("lock enrollment flags: %w", err)
	}
	if ownerID != userID {
		return ExamSubmission{}, ErrNotFound
	}

	existing, subErr := examSubmissionByEnrollment(ctx, tx, enrollmentID)
	if subErr != nil && !errors.Is(subErr, ErrNotFound) {
		return ExamSubmission{}, subErr
	}
	if subErr == nil && existing.FlagsAccepted {
		if err := tx.Commit(ctx); err != nil {
			return ExamSubmission{}, fmt.Errorf("commit flags retry: %w", err)
		}
		return existing, nil
	}
	if status == "completed" {
		return ExamSubmission{}, ErrExamCompleted
	}
	if status != "approved" {
		return ExamSubmission{}, ErrExamNotApproved
	}
	if expiresAt == nil {
		return ExamSubmission{}, ErrExamNotStarted
	}
	if !expiresAt.After(time.Now().UTC()) {
		return ExamSubmission{}, ErrExamExpired
	}

	rows, err := tx.Query(ctx, `
		select em.id::text,
		       greatest(coalesce(l.flag_count, 1), 1),
		       coalesce(live.flag_sha256, ''),
		       coalesce(live.flag2_sha256, '')
		  from exam_machines em
		  left join labs l on l.slug = em.lab_slug
		  left join lateral (
			select ls.flag_sha256, ls.flag2_sha256
			  from lab_sessions ls
			 where ls.exam_enrollment_id = $1::uuid
			   and ls.exam_machine_id = em.id
			   and ls.status in ('starting', 'running')
			   and ls.expires_at > now()
			   and ls.flag_sha256 <> ''
			 order by ls.created_at desc
			 limit 1
		  ) live on true
		 where em.exam_id = $2::uuid
		 order by em.position asc, em.created_at asc`, enrollmentID, examID)
	if err != nil {
		return ExamSubmission{}, fmt.Errorf("exam machine flags: %w", err)
	}
	type machineFlag struct {
		id        string
		flagCount int
		hash      string
		hash2     string
	}
	machines := make([]machineFlag, 0, 4)
	for rows.Next() {
		var m machineFlag
		if err := rows.Scan(&m.id, &m.flagCount, &m.hash, &m.hash2); err != nil {
			rows.Close()
			return ExamSubmission{}, fmt.Errorf("scan exam machine flag: %w", err)
		}
		if m.flagCount > 2 {
			m.flagCount = 2
		}
		if m.flagCount < 1 {
			m.flagCount = 1
		}
		machines = append(machines, m)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return ExamSubmission{}, fmt.Errorf("iterate exam machine flags: %w", err)
	}
	if len(machines) == 0 {
		return ExamSubmission{}, ErrExamNoMachines
	}
	totalFlags := 0
	for _, m := range machines {
		totalFlags += m.flagCount
		if m.hash == "" || (m.flagCount >= 2 && m.hash2 == "") {
			return ExamSubmission{}, ErrExamMachineNotReady
		}
	}

	details := make([]ExamFlagDetail, 0, len(machines))
	matched := 0
	for _, m := range machines {
		matchedMachine := 0
		if seenHash[m.hash] {
			matchedMachine++
		}
		if m.flagCount >= 2 && seenHash[m.hash2] {
			matchedMachine++
		}
		matched += matchedMachine
		details = append(details, ExamFlagDetail{
			MachineID:    m.id,
			Matched:      matchedMachine == m.flagCount,
			FlagsTotal:   m.flagCount,
			FlagsMatched: matchedMachine,
		})
	}
	accepted := matched == totalFlags
	detailJSON, err := json.Marshal(details)
	if err != nil {
		return ExamSubmission{}, fmt.Errorf("encode flag detail: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		insert into exam_submissions
			(enrollment_id, flags_total, flags_matched, flags_submitted, flags_accepted, flags_detail, flags_submitted_at)
		values ($1::uuid, $2, $3, $4, $5, $6::jsonb, now())
		on conflict (enrollment_id) do update set
			flags_total = excluded.flags_total,
			flags_matched = excluded.flags_matched,
			flags_submitted = excluded.flags_submitted,
			flags_accepted = excluded.flags_accepted,
			flags_detail = excluded.flags_detail,
			flags_submitted_at = now(),
			updated_at = now()
		where exam_submissions.flags_accepted = false`,
		enrollmentID, totalFlags, matched, len(hashes), accepted, detailJSON); err != nil {
		return ExamSubmission{}, fmt.Errorf("store exam flags: %w", err)
	}
	sub, err := examSubmissionByEnrollment(ctx, tx, enrollmentID)
	if err != nil {
		return ExamSubmission{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return ExamSubmission{}, fmt.Errorf("commit exam flags: %w", err)
	}
	return sub, nil
}

// SubmitExamReport stores the written report and completes the enrollment.
// The report can be submitted independently of flag submission. Report bytes
// are retained for seven days from submission.
func (s *Store) SubmitExamReport(ctx context.Context, enrollmentID, userID, filename, mime string, data []byte) (ExamSubmission, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ExamSubmission{}, fmt.Errorf("begin submit report: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var status, ownerID string
	var expiresAt *time.Time
	err = tx.QueryRow(ctx, `
		select status, user_id::text, expires_at
		  from exam_enrollments
		 where id = $1::uuid
		 for update`, enrollmentID).Scan(&status, &ownerID, &expiresAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamSubmission{}, ErrNotFound
	}
	if err != nil {
		return ExamSubmission{}, fmt.Errorf("lock enrollment report: %w", err)
	}
	if ownerID != userID {
		return ExamSubmission{}, ErrNotFound
	}
	if status == "completed" {
		return ExamSubmission{}, ErrExamReportExists
	}
	if status != "approved" {
		return ExamSubmission{}, ErrExamNotApproved
	}
	if expiresAt == nil {
		return ExamSubmission{}, ErrExamNotStarted
	}
	if !expiresAt.After(time.Now().UTC()) {
		return ExamSubmission{}, ErrExamExpired
	}

	var hasReport bool
	err = tx.QueryRow(ctx, `
		select report_submitted_at is not null
		  from exam_submissions
		 where enrollment_id = $1::uuid
		 for update`, enrollmentID).Scan(&hasReport)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return ExamSubmission{}, fmt.Errorf("lock exam submission: %w", err)
	}
	if hasReport {
		return ExamSubmission{}, ErrExamReportExists
	}

	if _, err := tx.Exec(ctx, `
		insert into exam_submissions
			(enrollment_id, report_filename, report_mime, report_size_bytes,
			 report_data, report_submitted_at, report_purge_after)
		values ($1::uuid, $2, $3, $4, $5, now(), now() + make_interval(days => $6))
		on conflict (enrollment_id) do update set
			report_filename = excluded.report_filename,
			report_mime = excluded.report_mime,
			report_size_bytes = excluded.report_size_bytes,
			report_data = excluded.report_data,
			report_submitted_at = excluded.report_submitted_at,
			report_purge_after = excluded.report_purge_after,
			report_purged_at = null, updated_at = now()`,
		enrollmentID, filename, mime, len(data), data, ExamReportRetentionDays); err != nil {
		return ExamSubmission{}, fmt.Errorf("store exam report: %w", err)
	}
	if _, err := tx.Exec(ctx, `
		update exam_enrollments set
			status = 'completed', completed_at = now(), updated_at = now()
		where id = $1::uuid and status = 'approved'`, enrollmentID); err != nil {
		return ExamSubmission{}, fmt.Errorf("complete exam enrollment: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return ExamSubmission{}, fmt.Errorf("commit exam report: %w", err)
	}
	return examSubmissionByEnrollment(ctx, s.pool, enrollmentID)
}

func (s *Store) examReport(ctx context.Context, enrollmentID, userID string) (string, string, []byte, error) {
	scope := ""
	args := []any{enrollmentID}
	if userID != "" {
		scope = " and en.user_id = $2::uuid"
		args = append(args, userID)
	}
	var filename, mime string
	var data []byte
	err := s.pool.QueryRow(ctx, `
		select coalesce(nullif(s.report_filename, ''), 'exam-report'), s.report_mime, s.report_data
		  from exam_submissions s
		  join exam_enrollments en on en.id = s.enrollment_id
		 where s.enrollment_id = $1::uuid`+scope+`
		   and s.report_data is not null
		   and s.report_mime <> ''
		   and s.report_purge_after > now()`, args...).Scan(&filename, &mime, &data)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", nil, ErrExamReportUnavailable
	}
	if err != nil {
		return "", "", nil, fmt.Errorf("exam report: %w", err)
	}
	return filename, mime, data, nil
}

// ExamReportForUser returns the candidate's own report while retained.
func (s *Store) ExamReportForUser(ctx context.Context, enrollmentID, userID string) (string, string, []byte, error) {
	return s.examReport(ctx, enrollmentID, userID)
}

// ExamReportAdmin returns any candidate's report while retained.
func (s *Store) ExamReportAdmin(ctx context.Context, enrollmentID string) (string, string, []byte, error) {
	return s.examReport(ctx, enrollmentID, "")
}

// PurgeExamArtifacts removes report bytes past seven days and enrollment
// receipts past their retention window. Metadata rows survive for audit.
func (s *Store) PurgeExamArtifacts(ctx context.Context) (reports int64, receipts int64, err error) {
	tag, err := s.pool.Exec(ctx, `
		update exam_submissions set
			report_data = null, report_mime = '',
			report_purged_at = coalesce(report_purged_at, now()), updated_at = now()
		where report_data is not null
		  and report_purge_after <= now()`)
	if err != nil {
		return 0, 0, fmt.Errorf("purge exam reports: %w", err)
	}
	reports = tag.RowsAffected()

	tag, err = s.pool.Exec(ctx, `
		update exam_enrollments set
			receipt_data = null, receipt_mime = '', updated_at = now()
		where receipt_data is not null
		  and receipt_purge_after <= now()`)
	if err != nil {
		return reports, 0, fmt.Errorf("purge exam receipts: %w", err)
	}
	receipts = tag.RowsAffected()
	return reports, receipts, nil
}

// PurgeExamArtifactsIfDue rate-limits opportunistic retention sweeps.
func (s *Store) PurgeExamArtifactsIfDue(ctx context.Context) (int64, error) {
	now := time.Now().UnixNano()
	last := s.lastExamPurge.Load()
	if last != 0 && now-last < int64(examReportPurgeInterval) {
		return 0, nil
	}
	if !s.lastExamPurge.CompareAndSwap(last, now) {
		return 0, nil
	}
	reports, _, err := s.PurgeExamArtifacts(ctx)
	if err != nil {
		s.lastExamPurge.Store(0)
		return 0, err
	}
	return reports, nil
}

// --------------------------------------------------------------------------
// exam voucher codes

const examVoucherColumns = `
    v.id::text, v.code, v.label, v.exam_id::text, e.slug, e.title,
    v.max_redemptions,
    (select count(*)::int from exam_voucher_redemptions r where r.voucher_id = v.id),
    v.expires_at, v.is_active, v.created_at`

const examVoucherFrom = `
    from exam_voucher_codes v
    join exams e on e.id = v.exam_id`

func scanExamVoucher(row scanner) (ExamVoucher, error) {
	var v ExamVoucher
	err := row.Scan(&v.ID, &v.Code, &v.Label, &v.ExamID, &v.ExamSlug, &v.ExamTitle,
		&v.MaxRedemptions, &v.Redeemed, &v.ExpiresAt, &v.IsActive, &v.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamVoucher{}, ErrNotFound
	}
	return v, err
}

func newExamVoucherCode() (string, error) {
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString("EXAM-")
	for i, raw := range buf {
		if i == 4 {
			b.WriteByte('-')
		}
		b.WriteByte(alphabet[int(raw)%len(alphabet)])
	}
	return b.String(), nil
}

func normalizeExamVoucherCode(raw string) string {
	return strings.ToUpper(strings.TrimSpace(raw))
}

// AdminExamVouchers lists every exam voucher code, newest first.
func (s *Store) AdminExamVouchers(ctx context.Context) ([]ExamVoucher, error) {
	rows, err := s.pool.Query(ctx,
		`select `+examVoucherColumns+examVoucherFrom+` order by v.created_at desc`)
	if err != nil {
		return nil, fmt.Errorf("exam vouchers: %w", err)
	}
	defer rows.Close()

	items := make([]ExamVoucher, 0, 16)
	for rows.Next() {
		v, err := scanExamVoucher(rows)
		if err != nil {
			return nil, fmt.Errorf("scan exam voucher: %w", err)
		}
		items = append(items, v)
	}
	return items, rows.Err()
}

// CreateExamVoucher issues a new exam code with a server-generated value.
func (s *Store) CreateExamVoucher(ctx context.Context, adminID string, in ExamVoucherInput) (ExamVoucher, error) {
	var exists bool
	if err := s.pool.QueryRow(ctx,
		`select exists(select 1 from exams where id = $1::uuid)`, in.ExamID).Scan(&exists); err != nil {
		return ExamVoucher{}, fmt.Errorf("exam voucher exam check: %w", err)
	}
	if !exists {
		return ExamVoucher{}, ErrExamNotFound
	}
	for attempt := 0; attempt < 4; attempt++ {
		code, err := newExamVoucherCode()
		if err != nil {
			return ExamVoucher{}, fmt.Errorf("exam voucher code: %w", err)
		}
		var id string
		err = s.pool.QueryRow(ctx, `
			insert into exam_voucher_codes (code, exam_id, label, max_redemptions, expires_at, created_by)
			values ($1, $2::uuid, $3, $4, $5, nullif($6, '')::uuid)
			on conflict (code) do nothing
			returning id::text`,
			code, in.ExamID, in.Label, in.MaxRedemptions, in.ExpiresAt, adminID,
		).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			return ExamVoucher{}, fmt.Errorf("create exam voucher: %w", err)
		}
		return scanExamVoucher(s.pool.QueryRow(ctx,
			`select `+examVoucherColumns+examVoucherFrom+` where v.id::text = $1`, id))
	}
	return ExamVoucher{}, fmt.Errorf("create exam voucher: could not allocate a unique code")
}

// SetExamVoucherActive enables or retires an exam code.
func (s *Store) SetExamVoucherActive(ctx context.Context, id string, active bool) (ExamVoucher, error) {
	tag, err := s.pool.Exec(ctx, `
		update exam_voucher_codes set is_active = $2, updated_at = now()
		 where id::text = $1`, id, active)
	if err != nil {
		return ExamVoucher{}, fmt.Errorf("update exam voucher: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ExamVoucher{}, ErrNotFound
	}
	return scanExamVoucher(s.pool.QueryRow(ctx,
		`select `+examVoucherColumns+examVoucherFrom+` where v.id::text = $1`, id))
}

// DeleteExamVoucher removes an exam code and its redemption log.
func (s *Store) DeleteExamVoucher(ctx context.Context, id string) error {
	tag, err := s.pool.Exec(ctx, `delete from exam_voucher_codes where id::text = $1`, id)
	if err != nil {
		return fmt.Errorf("delete exam voucher: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// ExamVoucherByCode resolves a code before redemption so the API can validate
// the exam, prerequisite and hosting state without consuming the code.
func (s *Store) ExamVoucherByCode(ctx context.Context, code string) (ExamVoucher, error) {
	code = normalizeExamVoucherCode(code)
	if code == "" {
		return ExamVoucher{}, ErrNotFound
	}
	return scanExamVoucher(s.pool.QueryRow(ctx,
		`select `+examVoucherColumns+examVoucherFrom+` where v.code = $1`, code))
}

// RedeemExamVoucher consumes a code and creates an approved enrollment ready
// for the candidate to start. The voucher row is locked for the transaction so
// concurrent redemptions cannot overshoot max_redemptions.
func (s *Store) RedeemExamVoucher(ctx context.Context, userID, code string) (ExamEnrollment, error) {
	code = normalizeExamVoucherCode(code)
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("begin exam voucher: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var voucherID, examID string
	var maxRedemptions, redeemed int
	var expiresAt *time.Time
	var active bool
	err = tx.QueryRow(ctx, `
		select v.id::text, v.exam_id::text, v.max_redemptions,
		       (select count(*)::int from exam_voucher_redemptions r where r.voucher_id = v.id),
		       v.expires_at, v.is_active
		  from exam_voucher_codes v
		 where v.code = $1
		 for update of v`, code,
	).Scan(&voucherID, &examID, &maxRedemptions, &redeemed, &expiresAt, &active)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamEnrollment{}, ErrExamVoucherInvalid
	}
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("exam voucher lookup: %w", err)
	}
	if !active || redeemed >= maxRedemptions ||
		(expiresAt != nil && !time.Now().UTC().Before(*expiresAt)) {
		return ExamEnrollment{}, ErrExamVoucherInvalid
	}

	var used bool
	if err := tx.QueryRow(ctx, `
		select exists (
			select 1 from exam_voucher_redemptions
			 where voucher_id = $1::uuid and user_id = $2::uuid
		)`, voucherID, userID,
	).Scan(&used); err != nil {
		return ExamEnrollment{}, fmt.Errorf("exam voucher use check: %w", err)
	}
	if used {
		return ExamEnrollment{}, ErrExamVoucherInvalid
	}

	var examActive bool
	err = tx.QueryRow(ctx,
		`select is_active from exams where id = $1::uuid for share`, examID,
	).Scan(&examActive)
	if errors.Is(err, pgx.ErrNoRows) {
		return ExamEnrollment{}, ErrExamNotFound
	}
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("exam voucher exam lookup: %w", err)
	}
	if !examActive {
		return ExamEnrollment{}, ErrExamClosed
	}

	var machines int
	if err := tx.QueryRow(ctx,
		`select count(*)::int from exam_machines where exam_id = $1::uuid`, examID).Scan(&machines); err != nil {
		return ExamEnrollment{}, fmt.Errorf("exam voucher machine count: %w", err)
	}
	if machines == 0 {
		return ExamEnrollment{}, ErrExamNoMachines
	}

	var open bool
	if err := tx.QueryRow(ctx, `
		select exists (
			select 1 from exam_enrollments
			 where exam_id = $1::uuid and user_id = $2::uuid
			   and status in ('pending', 'approved', 'completed')
		)`, examID, userID,
	).Scan(&open); err != nil {
		return ExamEnrollment{}, fmt.Errorf("exam voucher enrollment check: %w", err)
	}
	if open {
		return ExamEnrollment{}, ErrExamEnrollmentExists
	}

	var enrollmentID string
	err = tx.QueryRow(ctx, `
		insert into exam_enrollments
			(exam_id, user_id, status, payment_method, payment_reference, amount_pkr,
			 reviewed_at)
		values ($1::uuid, $2::uuid, 'approved', 'voucher', $3, 0, now())
		returning id::text`,
		examID, userID, code,
	).Scan(&enrollmentID)
	if isUniqueViolation(err) {
		return ExamEnrollment{}, ErrExamEnrollmentExists
	}
	if err != nil {
		return ExamEnrollment{}, fmt.Errorf("insert exam voucher enrollment: %w", err)
	}

	if _, err := tx.Exec(ctx, `
		insert into exam_voucher_redemptions (voucher_id, user_id, enrollment_id)
		values ($1::uuid, $2::uuid, $3::uuid)`, voucherID, userID, enrollmentID); err != nil {
		if isUniqueViolation(err) {
			return ExamEnrollment{}, ErrExamVoucherInvalid
		}
		return ExamEnrollment{}, fmt.Errorf("record exam voucher: %w", err)
	}
	if err := tx.Commit(ctx); err != nil {
		return ExamEnrollment{}, fmt.Errorf("commit exam voucher: %w", err)
	}
	return s.ExamEnrollmentByID(ctx, enrollmentID)
}
