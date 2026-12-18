-- Skeler Labs - OpenLine, the first interactive terminal lab.
--
-- A wrapper lab publishes a terminal through ttyd. The Go launchers generate a
-- per-session token, pass it to the container as LAB_TOKEN, and append it to
-- the session URL as ?token=...; runtime_token_required marks the catalogue
-- rows that must go through that gate.
--
-- OpenLine holds a real shell, so it is Pro-tier: free Fly slots never run it.
-- The paid Northflank path is the only provider that launches this image.

alter table labs
    add column if not exists runtime_token_required boolean not null default false;

insert into labs (
    slug, title, tagline, description, lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, runtime_token_required, flag_sha256,
    access_tier, public_open
) values (
    'openline',
    'OpenLine',
    'A legacy maintenance line still answers in cleartext.',
    $desc$Meridian never decommissioned the maintenance line. It still answers
over telnet, and the shared operator account was never rotated off the factory
pair. Telnet in, sign in as the operator, and read the proof in their home
directory.

The login is operator / operator. The line is cleartext, so treat everything
you type as visible on the wire.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    'hosted', 'easy', 'linux', 'Network',
    110, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/openline:openline',
    true, 'session-runtime',
    'premium', true
)
on conflict (slug) do nothing;

update labs
   set runtime_token_required = true, updated_at = now()
 where slug = 'openline';
