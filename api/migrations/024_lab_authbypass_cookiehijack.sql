-- Skeler Labs - first two green-team HTTP labs.
--
-- Both run as disposable session containers on the free Fly queue and pull
-- their image from GHCR, so the paid Northflank path can use the same catalog
-- row. runtime_image points at the per-lab GHCR package that the Deploy Labs
-- workflow publishes as ghcr.io/<repo>/<slug>:<slug>.
--
-- flag_sha256 = 'session-runtime' is the marker for a lab whose proof is
-- generated per session; the real hash lives in lab_sessions.

insert into labs (
    slug, title, tagline, description, lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, flag_sha256, access_tier, public_open
) values (
    'authbypass',
    'AuthBypass',
    'The login form still builds SQL by hand.',
    $desc$Meridian Ops still authenticates staff with a hand-built SQL query. The
administrator account holds a private note worth reading, and the password is
not the way in. Find the injection, log in as the administrator, and recover the
proof from their notes.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    'hosted', 'easy', 'web', 'Web App',
    120, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/authbypass:authbypass',
    'session-runtime', 'free', true
)
on conflict (slug) do nothing;

insert into labs (
    slug, title, tagline, description, lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, flag_sha256, access_tier, public_open
) values (
    'cookiehijack',
    'CookieHijack',
    'Your access level is a cookie you can edit.',
    $desc$The Meridian customer portal decides who you are from a cookie it never
signs or verifies. The internal console holds the deployment token. Escalate
your session from user to admin and read it.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    'hosted', 'easy', 'web', 'Web App',
    110, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/cookiehijack:cookiehijack',
    'session-runtime', 'free', true
)
on conflict (slug) do nothing;
