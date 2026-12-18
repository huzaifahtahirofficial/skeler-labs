-- Skeler Labs - first runnable web lab.
--
-- The image is configured globally with FLY_LAB_IMAGE so a staging deployment
-- can point at its own registry tag. hosted_provider = 'fly' is the marker the
-- session handler uses; hosted_url stays empty because the URL is per session.

insert into labs (
    slug, title, tagline, description, lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, flag_sha256, access_tier, public_open
) values (
    'web-exposed-backup',
    'Exposed Backup',
    'The staging server left its dump in a public directory.',
    $desc$A marketing team spun up a staging portal and forgot the backup
directory. The portal itself is harmless; /backup/ is not. Enumerate the
exposed directory, read the dump, and recover the flag from feature_flags.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    'challenge', 'easy', 'web', 'Web App',
    120, 0, current_date, false, false, '',
    'fly', 'session-runtime', 'free', true
)
on conflict (slug) do nothing;
