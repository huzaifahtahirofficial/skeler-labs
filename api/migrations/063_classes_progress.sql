-- Skeler Labs - University classes, staff attributes and validated progress.
--
-- An organization admin (university admin) is recorded in organization_staff
-- with role 'admin'. They can grant 'teacher' to other accounts on the same
-- university domains. Classes belong to an organization and are owned by one
-- teacher. Students join either from the staff roster (matched by university
-- email) or with a join code while signed in on a university email domain.
-- Progress is never stored by hand: it is derived live from solves against
-- the labs attached to the class.

create table if not exists organization_staff (
    organization_id uuid not null references organizations (id) on delete cascade,
    user_id         uuid not null references users (id) on delete cascade,
    role            text not null check (role in ('admin', 'teacher')),
    granted_by      uuid references users (id) on delete set null,
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now(),
    primary key (organization_id, user_id)
);

create unique index if not exists organization_staff_user_idx
    on organization_staff (user_id);

create index if not exists organization_staff_org_role_idx
    on organization_staff (organization_id, role);

create table if not exists classes (
    id              uuid primary key default gen_random_uuid(),
    organization_id uuid not null references organizations (id) on delete cascade,
    name            text not null check (char_length(name) between 2 and 120),
    description     text not null default '' check (char_length(description) <= 1000),
    join_code       text not null unique check (join_code ~ '^[A-Z0-9]{6,12}$'),
    teacher_id      uuid references users (id) on delete set null,
    created_by      uuid references users (id) on delete set null,
    is_active       boolean not null default true,
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now()
);

create index if not exists classes_org_created_idx
    on classes (organization_id, created_at desc);

create index if not exists classes_teacher_idx
    on classes (teacher_id);

create table if not exists class_members (
    class_id   uuid not null references classes (id) on delete cascade,
    user_id    uuid not null references users (id) on delete cascade,
    added_by   uuid references users (id) on delete set null,
    joined_via text not null default 'roster' check (joined_via in ('roster', 'code')),
    joined_at  timestamptz not null default now(),
    primary key (class_id, user_id)
);

create index if not exists class_members_user_idx
    on class_members (user_id);

create table if not exists class_labs (
    class_id   uuid not null references classes (id) on delete cascade,
    lab_id     uuid not null references labs (id) on delete cascade,
    position   integer not null default 0,
    created_at timestamptz not null default now(),
    primary key (class_id, lab_id)
);

create index if not exists class_labs_lab_idx
    on class_labs (lab_id);
