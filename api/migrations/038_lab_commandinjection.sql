-- Skeler Labs - NetPulse (commandinjection).
--
-- A hosted easy web lab that shares the session-container model of the other
-- Web labs: hosted_provider = 'fly', runtime_image points at the GHCR package
-- the Deploy Labs workflow builds from labs/commandinjection, and flag_sha256
-- is the 'session-runtime' marker so the real per-session hash lives in
-- lab_sessions.
--
-- The image seeds the per-session LAB_FLAG into /flag.txt, unsets the
-- environment variable, and serves /healthz on port 8080. release_at is the
-- next Monday drop, so the public catalog hides the row until then.

insert into labs (
    slug, title, tagline, description, narrative, objective,
    lab_type, difficulty, os, category,
    points, rating, release_date, release_at, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, flag_sha256, access_tier, public_open
) values (
    'commandinjection',
    'NetPulse',
    'The ping form runs more than ping.',
    $desc$NetPulse is the internal diagnostics page for Meridian's edge network.
Operators type a hostname and the node pings it from the server side. The form
hands the value straight to the shell instead of validating it. Break out of the
ping command and read the deployment proof from the filesystem.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    $n$A network engineer glued a ping form onto the NOC dashboard with a one-line shell call. It was never meant to face the internet.$n$,
    $o$Break out of the diagnostic command, read /flag.txt from the container and submit the proof.$o$,
    'hosted', 'easy', 'web', 'Web',
    120, 0, date '2026-12-14', timestamptz '2026-12-14 00:00:00+00', false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/commandinjection:commandinjection',
    'session-runtime', 'free', false
)
on conflict (slug) do nothing;

insert into lab_hints (lab_id, position, body)
select id, v.position, v.body
  from labs l
  join (values
    ('commandinjection', 1, 'The field is pasted into a shell command, not passed as an argument array.'),
    ('commandinjection', 2, 'Shell metacharacters still work. A semicolon ends the ping and starts your own command.'),
    ('commandinjection', 3, 'Send 127.0.0.1; cat /flag.txt and read the output panel.')
  ) as v(lab_slug, position, body) on l.slug = v.lab_slug
on conflict (lab_id, position) do update set body = excluded.body;

-- Attach the lab to the Web Pentester path after the existing entries. The
-- path query filters on release_at, so this does not surface before the drop.
insert into lab_path_labs (path_id, lab_id, position)
select p.id, l.id, v.position
  from (values
    ('web-pentester', 'commandinjection', 7)
  ) as v(path_slug, lab_slug, position)
  join lab_paths p on p.slug = v.path_slug
  join labs l on l.slug = v.lab_slug
on conflict (path_id, lab_id) do update set position = excluded.position;
