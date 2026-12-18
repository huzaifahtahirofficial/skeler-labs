-- Skeler Labs - module and learning-path reactions.
--
-- Tracks (modules) and lab_paths (learning paths) share one reaction table
-- instead of four near-identical ones. "kind" names which collection table the
-- uuid belongs to; the API only ever writes the two fixed values below, so no
-- caller input reaches the table name.
--
-- Likes are a simple toggle with a public count. Enrollment is the operator's
-- bookmark: it records intent so the module can be surfaced first on the
-- dashboard. Progress itself still comes from solves, never from enrollment.

create table if not exists collection_likes (
    kind          text not null check (kind in ('track', 'path')),
    collection_id uuid not null,
    client_id     text not null,
    created_at    timestamptz not null default now(),
    primary key (kind, collection_id, client_id)
);

create index if not exists collection_likes_collection_idx
    on collection_likes (kind, collection_id);

create table if not exists collection_enrollments (
    kind          text not null check (kind in ('track', 'path')),
    collection_id uuid not null,
    client_id     text not null,
    created_at    timestamptz not null default now(),
    primary key (kind, collection_id, client_id)
);

create index if not exists collection_enrollments_client_idx
    on collection_enrollments (kind, client_id);
