-- Skeler Labs - CloudLens (ssrf-cloud).
--
-- A hosted web lab that shares the session-container model of the other Web
-- labs: hosted_provider = 'fly', runtime_image points at the GHCR package the
-- Deploy Labs workflow builds from labs/ssrf-cloud, and flag_sha256 is the
-- 'session-runtime' marker so the real per-session hash lives in lab_sessions.
--
-- The image seeds the per-session LAB_FLAG into a loopback-only admin route,
-- unsets the environment variable, and serves /healthz on port 8080.

insert into labs (
    slug, title, tagline, description, narrative, objective,
    lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, flag_sha256, access_tier, public_open
) values (
    'ssrf-cloud',
    'CloudLens',
    'The image proxy will fetch anything you ask it to.',
    $desc$CloudLens is the image-fetching proxy Meridian uses to pull remote artwork
into its storefront. The endpoint accepts a URL from the browser and retrieves
it from the server, with no allowlist in between. A private admin route answers
only on loopback and holds the deployment proof. Point the fetcher at the
service's own loopback interface and read it.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    $n$A small image proxy was added so storefront operators could import remote product photos. It was never locked down to public addresses.$n$,
    $o$Use the image fetcher to request a URL on the server's own loopback interface, reach the loopback-only admin route and recover the proof.$o$,
    'hosted', 'medium', 'web', 'Web',
    180, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/ssrf-cloud:ssrf-cloud',
    'session-runtime', 'free', true
)
on conflict (slug) do nothing;

insert into lab_hints (lab_id, position, body)
select id, v.position, v.body
  from labs l
  join (values
    ('ssrf-cloud', 1, 'The fetch happens on the server, so it can reach addresses your browser cannot.'),
    ('ssrf-cloud', 2, 'The service listens on a local port. Try its own loopback address, not the public hostname.'),
    ('ssrf-cloud', 3, 'Ask the fetcher for /internal/admin-flag on 127.0.0.1 and read the response body.')
  ) as v(lab_slug, position, body) on l.slug = v.lab_slug
on conflict (lab_id, position) do update set body = excluded.body;

-- Attach the lab to the Web Pentester path after the existing entries.
insert into lab_path_labs (path_id, lab_id, position)
select p.id, l.id, v.position
  from (values
    ('web-pentester', 'ssrf-cloud', 6)
  ) as v(path_slug, lab_slug, position)
  join lab_paths p on p.slug = v.path_slug
  join labs l on l.slug = v.lab_slug
on conflict (path_id, lab_id) do update set position = excluded.position;
