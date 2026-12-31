-- Skeler Labs - auto-rostered batches and derived workspace gating.
--
-- A batch can opt into auto-roster: every active account whose verified email
-- domain belongs to the batch organization joins the roster automatically, with
-- no join code and no manual roster upload. Removed or leaving students are
-- tombstoned so auto-roster never pulls them back in, while a fresh roster add
-- or join-code join clears the tombstone. This mirrors the domain-derived
-- organization membership that already powers profile affiliation.

alter table classes
    add column if not exists auto_roster boolean not null default false;

create table if not exists class_member_removals (
    class_id   uuid not null references classes (id) on delete cascade,
    user_id    uuid not null references users (id) on delete cascade,
    removed_at timestamptz not null default now(),
    primary key (class_id, user_id)
);

alter table class_members drop constraint if exists class_members_joined_via_check;
alter table class_members add constraint class_members_joined_via_check
    check (joined_via in ('roster', 'code', 'domain'));
