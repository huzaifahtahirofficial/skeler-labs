-- Skeler Labs — Exam voucher codes.
--
-- Admin-issued codes that let a candidate redeem an exam enrollment without a
-- payment receipt and manual approval. Redeeming a code creates an approved
-- enrollment and starts the exam clock immediately. One account can redeem a
-- given code once.

create table if not exists exam_voucher_codes (
    id              uuid primary key default gen_random_uuid(),
    code            text not null unique,
    exam_id         uuid not null references exams(id) on delete cascade,
    label           text not null default '',
    max_redemptions int  not null default 1 check (max_redemptions between 1 and 500),
    expires_at      timestamptz,
    is_active       bool not null default true,
    created_by      uuid references users(id) on delete set null,
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now()
);
create index if not exists exam_voucher_codes_exam_idx
    on exam_voucher_codes (exam_id, created_at desc);

create table if not exists exam_voucher_redemptions (
    id            uuid primary key default gen_random_uuid(),
    voucher_id    uuid not null references exam_voucher_codes(id) on delete cascade,
    user_id       uuid not null references users(id) on delete cascade,
    enrollment_id uuid references exam_enrollments(id) on delete set null,
    redeemed_at   timestamptz not null default now(),
    unique (voucher_id, user_id)
);
create index if not exists exam_voucher_redemptions_voucher_idx on exam_voucher_redemptions (voucher_id);
create index if not exists exam_voucher_redemptions_user_idx on exam_voucher_redemptions (user_id, redeemed_at desc);
