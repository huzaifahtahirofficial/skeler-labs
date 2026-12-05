-- Skeler Labs - Tracks/paths artwork and the dashboard recommendation slider.
--
-- Tracks and learning paths gain an optional square image. The frontend renders
-- it borderless (no frame or background), so the link should point at a
-- transparent PNG/WebP/SVG. An empty value keeps the built-in type glyph.
--
-- The dashboard slider is one row per slide. Every slide links to a lab slug;
-- images and copy are managed from the admin portal, so marketing can rotate
-- the banner without a deploy.

alter table tracks
    add column if not exists image text not null default '';

alter table lab_paths
    add column if not exists image text not null default '';

create table if not exists recommended_slides (
    id          uuid primary key default gen_random_uuid(),
    position    integer not null default 0 check (position >= 0 and position <= 10000),
    lab_slug    text not null default '' check (length(lab_slug) <= 120),
    eyebrow     text not null default '' check (length(eyebrow) <= 60),
    title       text not null check (length(title) between 1 and 120),
    body        text not null default '' check (length(body) <= 400),
    image_url   text not null default '' check (length(image_url) <= 2048),
    image_alt   text not null default '' check (length(image_alt) <= 200),
    cta_label   text not null default '' check (length(cta_label) <= 40),
    is_active   boolean not null default true,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);

create index if not exists recommended_slides_order_idx
    on recommended_slides (position, created_at);

-- Starter rotation over catalog entries that already exist at this point. It
-- only runs when the table is empty, so edits and deletions are permanent.
insert into recommended_slides (position, lab_slug, eyebrow, title, body, image_url, image_alt, cta_label)
select position, lab_slug, eyebrow, title, body, image_url, image_alt, cta_label
from (values
    (10, 'skelera-vm', 'Recommended · Linux',
     'Start where the shell lands.',
     'A Debian target with a loose service account and a writable scheduled task. Gain a foothold, escalate cleanly and prove the chain.',
     '/assets/img/skully-holding-lab.webp', 'Skully holding a small lab machine', 'Open Skelera'),
    (20, 'openline', 'Recommended · Network',
     'The maintenance line nobody closed.',
     'A regional ISP left telnet answering in cleartext with the factory operator pair. Enumerate, read the backup and take the proof.',
     '/assets/img/skully-infrastructure.webp', 'Skully standing in front of server racks', 'Open OpenLine'),
    (30, 'phantom-gateway', 'Recommended · Web',
     'Chain small findings into a takeover.',
     'A public demo storefront with synthetic data. Enumerate the surface, chain two low-severity bugs and write the impact up like a client report.',
     '/assets/img/skully-explorer.webp', 'Skully studying a lab map', 'Open Phantom Gateway')
) as seed(position, lab_slug, eyebrow, title, body, image_url, image_alt, cta_label)
where not exists (select 1 from recommended_slides);
