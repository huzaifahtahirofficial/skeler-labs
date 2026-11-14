-- Skeler Labs — 5 demo labs used for local/staging validation.
-- These are intentionally disposable. Replace them through the API/database
-- when the real catalog is ready. The only live challenge flag is documented
-- in the repository README: SKLER{b0ne_v4ult_0p3n}

insert into labs (
    slug, title, tagline, description, lab_type, difficulty, os, category,
    points, rating, solves_count, likes, badge, release_date, featured, is_demo,
    download_url, download_format, download_size_mb, download_sha256,
    hosted_url, hosted_provider, flag_sha256
) values
(
    'phantom-gateway',
    'Phantom Gateway',
    'A storefront that remembers what it shouldn''t.',
    $desc$Phantom Gateway is a deliberately vulnerable e-commerce front end built to test your web assessment workflow end to end. Every screen is a hint if you read it closely.

You work against a real application surface: authentication, search, basket logic, and a support workflow that trusts its users far too much. No source code, no scaffolding — just a browser and your notes.

Objectives
- Enumerate the exposed application surface without brute force.
- Chain at least two low-severity findings into account takeover.
- Write the impact up the way a client would actually read it.

Delivery
Hosted. The launch button points at a public demo instance; nothing runs on Skeler infrastructure and no data you enter is stored by us.$desc$,
    'hosted', 'easy', 'web', 'Web App',
    0, 4.4, 1280, 342, 'DEMO', date '2026-11-02', true, true,
    null, null, null, null,
    'https://demo.owasp-juice.shop/', 'OWASP Juice Shop · public demo', null
),
(
    'academy-gauntlet',
    'Academy Gauntlet',
    'Forty labs. One browser. No hand-holding.',
    $desc$A curated run through the PortSwigger Web Security Academy lab index. Use it as a structured sparring partner when you want breadth without standing up infrastructure.

How to use it
- Pick one topic you keep avoiding — SSTI, deserialization, request smuggling.
- Work the apprentice labs first, then jump straight to practitioner.
- Keep a short note per lab: root cause, payload, and the defensive control that would have stopped you.

Delivery
Hosted. The launch button opens the public academy lab index in a new tab.$desc$,
    'hosted', 'medium', 'web', 'Web App',
    0, 4.8, 3021, 876, 'EXTERNAL', date '2026-10-19', true, true,
    null, null, null, null,
    'https://portswigger.net/web-security/all-labs', 'PortSwigger Web Security Academy', null
),
(
    'skelera-vm',
    'Skelera VM',
    'A Debian box with a skeleton in the closet.',
    $desc$Skelera is a Debian 12 target built around the kind of misconfiguration that survives a hundred ticket closures: a service account with more access than its job requires, a backup nobody rotates, and a scheduled task with a writable path.

Objectives
- Get a foothold through the exposed service and document every credential you touch.
- Escalate to root without destructive changes.
- Collect the two proof files and explain the escalation chain.

Delivery
Download. This demo entry serves a placeholder manifest instead of a 2.1 GB appliance. Point labs.download_url at your real artifact when the catalog goes live.$desc$,
    'download', 'medium', 'linux', 'Privilege Escalation',
    0, 4.6, 942, 210, 'NEW', date '2026-10-28', false, true,
    null, 'OVA', 2140, null,
    null, null, null
),
(
    'rotwood-docker',
    'Rotwood Docker',
    'Three containers, one forgotten credential.',
    $desc$A small Docker Compose stack that demonstrates how quickly convenience becomes exposure: a management UI published on the host network, a database with a reused password, and a build cache that never got cleaned.

Objectives
- Map the stack from the outside and identify each service.
- Use the exposed management plane to reach the internal network.
- Prove impact with a single, non-destructive command and a short remediation note.

Delivery
Download. This demo entry serves a placeholder manifest with compose instructions. Replace labs.download_url with the real archive when the catalog goes live.$desc$,
    'download', 'easy', 'linux', 'Container Security',
    0, 4.1, 611, 124, 'DEMO', date '2026-11-06', false, true,
    null, 'Docker Compose', 38, null,
    null, null, null
),
(
    'bone-vault',
    'Bone Vault',
    'Recover the phrase buried in the marrow.',
    $desc$A forensic triage challenge. You are handed a workstation image from a decommissioned build server. The obvious directories are a distraction — the interesting material was deleted before the image was taken.

Objectives
- Determine what was removed and when.
- Recover the passphrase used to seal the vault.
- Submit the passphrase in the standard flag format.

Flag format
SKLER{...} — lowercase words separated by underscores, no spaces. Submission is rate limited and each solve is recorded once per account.

Delivery
Download the evidence set from the challenge brief once the real artifact is attached. For this demo, the flag below is live and can be submitted end to end.$desc$,
    'challenge', 'hard', 'linux', 'Digital Forensics',
    150, 4.7, 74, 96, 'SEASON 01', date '2026-11-10', true, true,
    null, null, null, null,
    null, null,
    '71b3a9287fb728765b6adaf2ce5cc1f0db416c86b530cfc0b4723cd1012f6c44'
)
on conflict (slug) do update set
    title = excluded.title,
    tagline = excluded.tagline,
    description = excluded.description,
    lab_type = excluded.lab_type,
    difficulty = excluded.difficulty,
    os = excluded.os,
    category = excluded.category,
    points = excluded.points,
    rating = excluded.rating,
    solves_count = excluded.solves_count,
    likes = excluded.likes,
    badge = excluded.badge,
    release_date = excluded.release_date,
    featured = excluded.featured,
    is_demo = excluded.is_demo,
    download_url = excluded.download_url,
    download_format = excluded.download_format,
    download_size_mb = excluded.download_size_mb,
    download_sha256 = excluded.download_sha256,
    hosted_url = excluded.hosted_url,
    hosted_provider = excluded.hosted_provider,
    flag_sha256 = excluded.flag_sha256,
    updated_at = now();

-- Hints -------------------------------------------------------------------
insert into lab_hints (lab_id, position, body)
select id, 1, $hint$The obvious files are a distraction. Look at what the filesystem still remembers about the ones that were deleted.$hint$
from labs where slug = 'bone-vault'
on conflict (lab_id, position) do update set body = excluded.body;

insert into lab_hints (lab_id, position, body)
select id, 2, $hint$Read the recovered passphrase exactly as stored: lowercase, underscores, no spaces, wrapped in SKLER{...}.$hint$
from labs where slug = 'bone-vault'
on conflict (lab_id, position) do update set body = excluded.body;

-- Tracks ------------------------------------------------------------------
insert into tracks (slug, title, tagline, description, difficulty, icon, accent, sort_order) values
(
    'recon-fundamentals',
    'Recon Fundamentals',
    'Map the target before you touch it.',
    'Passive and active enumeration, attack-surface mapping, and note hygiene that survives a real engagement. Start here if you are new — good recon makes every later track easier.',
    'very-easy', 'radar', 'bone', 1
),
(
    'web-exploitation',
    'Web Exploitation',
    'From reflected input to full account takeover.',
    'Authentication flaws, access-control bugs, injection, and the chain-building mindset that turns a single finding into a reportable incident.',
    'easy', 'globe', 'blood', 2
),
(
    'linux-privesc',
    'Linux Privilege Escalation',
    'Find the crack in the kernel''s patience.',
    'Enumeration, misconfiguration abuse, credential hunting, and privilege-escalation paths on modern Debian and Ubuntu targets.',
    'medium', 'terminal', 'amber', 3
),
(
    'container-security',
    'Container & Cloud',
    'Break out without breaking production.',
    'Docker and Kubernetes attack paths: exposed daemons, over-privileged containers, secret sprawl, and controlled breakout techniques.',
    'medium', 'box', 'bone', 4
),
(
    'forensics',
    'Digital Forensics',
    'The dead remember. Make them talk.',
    'Disk, memory, and artifact triage. Learn to reconstruct what happened from what is left behind — and to write it up cleanly.',
    'hard', 'fingerprint', 'blood', 5
)
on conflict (slug) do update set
    title = excluded.title,
    tagline = excluded.tagline,
    description = excluded.description,
    difficulty = excluded.difficulty,
    icon = excluded.icon,
    accent = excluded.accent,
    sort_order = excluded.sort_order;

-- Track membership --------------------------------------------------------
delete from track_labs where track_id in (select id from tracks where slug in (
    'recon-fundamentals', 'web-exploitation', 'linux-privesc', 'container-security', 'forensics'
));

with t as (select id from tracks where slug = 'recon-fundamentals')
insert into track_labs (track_id, lab_id, position)
select t.id, l.id, x.pos
from t, (values ('phantom-gateway', 1), ('academy-gauntlet', 2)) as x(slug, pos)
join labs l on l.slug = x.slug;

with t as (select id from tracks where slug = 'web-exploitation')
insert into track_labs (track_id, lab_id, position)
select t.id, l.id, x.pos
from t, (values ('phantom-gateway', 1), ('academy-gauntlet', 2), ('bone-vault', 3)) as x(slug, pos)
join labs l on l.slug = x.slug;

with t as (select id from tracks where slug = 'linux-privesc')
insert into track_labs (track_id, lab_id, position)
select t.id, l.id, x.pos
from t, (values ('skelera-vm', 1), ('rotwood-docker', 2)) as x(slug, pos)
join labs l on l.slug = x.slug;

with t as (select id from tracks where slug = 'container-security')
insert into track_labs (track_id, lab_id, position)
select t.id, l.id, x.pos
from t, (values ('rotwood-docker', 1)) as x(slug, pos)
join labs l on l.slug = x.slug;

with t as (select id from tracks where slug = 'forensics')
insert into track_labs (track_id, lab_id, position)
select t.id, l.id, x.pos
from t, (values ('bone-vault', 1)) as x(slug, pos)
join labs l on l.slug = x.slug;

-- Demo leaderboard --------------------------------------------------------
insert into operators (handle, country, xp, avatar_seed) values
    ('0xNihilus', 'PK', 4820, 'nihilus'),
    ('grave_kit', 'DE', 3910, 'gravekit'),
    ('sable', 'GB', 3240, 'sable'),
    ('nullbone', 'US', 2760, 'nullbone'),
    ('v3rmin', 'IN', 1980, 'vermin'),
    ('hexmarrow', 'BR', 1420, 'hexmarrow'),
    ('lumen', 'JP', 860, 'lumen'),
    ('carrion', 'FR', 420, 'carrion')
on conflict (handle) do update set
    country = excluded.country,
    xp = excluded.xp,
    avatar_seed = excluded.avatar_seed;
