-- Skeler Labs — Certification Exam Labs.
--
-- An exam sells timed access to a fixed group of lab machines. Enrollment is
-- manual: the candidate pays and uploads a receipt, an admin approves the row,
-- and only then do machines get leased from the paid Fly pool. All flags are
-- submitted together in one field and must all match; the written report
-- (PDF/DOCX) is kept for seven days after submission and then purged.

create table if not exists exams (
    id               uuid primary key default gen_random_uuid(),
    slug             text not null unique,
    title            text not null,
    tagline          text not null default '',
    description      text not null default '',
    price_pkr        int  not null default 0 check (price_pkr >= 0),
    duration_minutes int  not null default 120 check (duration_minutes between 15 and 720),
    is_active        bool not null default true,
    created_at       timestamptz not null default now(),
    updated_at       timestamptz not null default now()
);

create table if not exists exam_machines (
    id          uuid primary key default gen_random_uuid(),
    exam_id     uuid not null references exams(id) on delete cascade,
    lab_slug    text not null,
    title       text not null default '',
    description text not null default '',
    position    int  not null default 0,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);
create index if not exists exam_machines_exam_idx on exam_machines (exam_id, position, created_at);

create table if not exists exam_enrollments (
    id                  uuid primary key default gen_random_uuid(),
    exam_id             uuid not null references exams(id) on delete restrict,
    user_id             uuid not null references users(id) on delete cascade,
    status              text not null default 'pending'
                        check (status in ('pending', 'approved', 'rejected', 'completed', 'expired')),
    payment_method      text not null default 'qr',
    payment_reference   text not null default '',
    payment_note        text not null default '',
    amount_pkr          int  not null default 0,
    receipt_mime        text not null default '',
    receipt_data        bytea,
    receipt_uploaded_at timestamptz not null default now(),
    receipt_purge_after timestamptz not null default now() + interval '3 days',
    reviewed_by         uuid references users(id) on delete set null,
    reviewed_at         timestamptz,
    review_note         text not null default '',
    started_at          timestamptz,
    expires_at          timestamptz,
    completed_at        timestamptz,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now()
);
create index if not exists exam_enrollments_user_idx on exam_enrollments (user_id, created_at desc);
create index if not exists exam_enrollments_exam_idx on exam_enrollments (exam_id, created_at desc);
create unique index if not exists exam_enrollments_one_open_idx
    on exam_enrollments (exam_id, user_id)
 where status in ('pending', 'approved', 'completed');

create table if not exists exam_submissions (
    enrollment_id       uuid primary key references exam_enrollments(id) on delete cascade,
    flags_total         int  not null default 0,
    flags_matched       int  not null default 0,
    flags_submitted     int  not null default 0,
    flags_accepted      bool not null default false,
    flags_detail        jsonb not null default '[]'::jsonb,
    flags_submitted_at  timestamptz,
    report_filename     text not null default '',
    report_mime         text not null default '',
    report_size_bytes   int  not null default 0,
    report_data         bytea,
    report_submitted_at timestamptz,
    report_purge_after  timestamptz,
    report_purged_at    timestamptz,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now()
);
create index if not exists exam_submissions_purge_idx
    on exam_submissions (report_purge_after) where report_data is not null;

alter table lab_sessions
    add column if not exists exam_enrollment_id uuid references exam_enrollments(id) on delete set null,
    add column if not exists exam_machine_id uuid references exam_machines(id) on delete set null;

create index if not exists lab_sessions_exam_enrollment_idx
    on lab_sessions (exam_enrollment_id) where exam_enrollment_id is not null;

drop index if exists lab_sessions_one_live_per_user_idx;
create unique index if not exists lab_sessions_one_live_per_user_idx
    on lab_sessions (user_id)
 where status in ('queued', 'starting', 'running') and exam_enrollment_id is null;

create unique index if not exists lab_sessions_one_live_per_exam_machine_idx
    on lab_sessions (exam_enrollment_id, exam_machine_id)
 where status in ('queued', 'starting', 'running')
   and exam_enrollment_id is not null
   and exam_machine_id is not null;
