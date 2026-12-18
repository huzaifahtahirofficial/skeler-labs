-- Skeler Labs - AnonDrop (anonymous FTP) and MemoryLeak (open Redis).
--
-- Both are wrapper labs: a ttyd terminal is published through the Node token
-- gate, and the target service listens on loopback only. runtime_token_required
-- makes the Go launchers generate a per-session LAB_TOKEN, append it to the
-- session URL as ?token=..., and probe /healthz instead of the gated "/".
--
-- Both images hold a real shell, so they are Pro-tier like OpenLine: the paid
-- Northflank path is the only provider that launches them.

insert into labs (
    slug, title, tagline, description, lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, runtime_token_required, flag_sha256,
    access_tier, public_open
) values (
    'anondrop',
    'AnonDrop',
    'Anonymous FTP still guards the ops cache key.',
    $desc$Meridian's field drop still accepts anonymous FTP, and the ops cache key
was never moved out of the public directory. Sign in as anonymous, pull the
file from pub, and read the proof.

Any password is accepted. This lab runs as a disposable container for one
session. It is rebuilt with a fresh proof for every operator, so a flag shared
from another account will not validate.$desc$,
    'hosted', 'easy', 'linux', 'Network',
    120, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/anondrop:anondrop',
    true, 'session-runtime',
    'premium', true
), (
    'memoryleak',
    'MemoryLeak',
    'The ops cache answers without AUTH.',
    $desc$The ops cache still runs with protected mode off and no password on
loopback, and the deployment key was left in it. Connect with redis-cli and read
the flag key.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    'hosted', 'medium', 'linux', 'Network',
    130, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/memoryleak:memoryleak',
    true, 'session-runtime',
    'premium', true
)
on conflict (slug) do nothing;

update labs
   set runtime_token_required = true, updated_at = now()
 where slug in ('anondrop', 'memoryleak');
