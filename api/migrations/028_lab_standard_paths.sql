-- Skeler Labs - Lab Development Standard and learning paths.
--
-- Every lab now carries a short narrative (why the machine exists) and a single
-- objective (what the operator is proving). Difficulty and category are
-- constrained so the catalog cannot drift into one-off labels:
--
--   difficulty: easy | medium | hard
--   category:   Web  | Network | Linux | Windows
--
-- Values are stored lowercase to match the existing API/UI contract; the
-- frontend title-cases them for display.
--
-- This migration also introduces lab_paths/lab_path_labs, a curated curriculum
-- layered over the catalog. Paths are distinct from tracks: tracks are broad
-- thematic groupings, paths are ordered runs with a prerequisite story.

alter table labs
    add column if not exists narrative text not null default '',
    add column if not exists objective text not null default '';

-- Normalise legacy difficulty values before tightening the check.
update labs set difficulty = 'easy' where difficulty = 'very-easy';
update labs set difficulty = 'hard' where difficulty = 'insane';

alter table labs drop constraint if exists labs_difficulty_check;
alter table labs add constraint labs_difficulty_check
    check (difficulty in ('easy', 'medium', 'hard'));

-- Normalise legacy free-text categories into the four canonical domains.
update labs set category = case
        when category in ('Web App', 'Web') then 'Web'
        when category = 'Network' then 'Network'
        when category = 'Windows' then 'Windows'
        when category in ('Privilege Escalation', 'Container Security', 'Digital Forensics', 'Linux') then 'Linux'
        when os = 'windows' then 'Windows'
        when os = 'linux' then 'Linux'
        when os = 'network' then 'Network'
        else 'Web'
    end
 where category not in ('Web', 'Network', 'Linux', 'Windows');

alter table labs drop constraint if exists labs_category_check;
alter table labs add constraint labs_category_check
    check (category in ('Web', 'Network', 'Linux', 'Windows'));

-- Narrative and objective backfill -----------------------------------------
update labs l
   set narrative = v.narrative,
       objective = v.objective
  from (values
    ('phantom-gateway',
     $n$A retail chain stood up a public demo storefront to train support staff and never took it down. The application is real; the customer data is synthetic.$n$,
     $o$Enumerate the exposed application surface, chain at least two low-severity findings into account takeover, and write the impact up as a client report.$o$),
    ('academy-gauntlet',
     $n$A client's internal training range mirrors the public PortSwigger lab index. It is here to give you breadth without standing up infrastructure.$n$,
     $o$Clear a topic you usually avoid and note the root cause, the payload and the defensive control for every lab.$o$),
    ('skelera-vm',
     $n$Skelera is a Debian 12 target pulled from a decommissioned build server: a service account with too much access, a backup nobody rotates and a writable scheduled task.$n$,
     $o$Gain a foothold, escalate to root without destructive changes, collect both proof files and explain the escalation chain.$o$),
    ('rotwood-docker',
     $n$A small Docker Compose stack where convenience became exposure: a management UI on the host network, a database with a reused password and a build cache left behind.$n$,
     $o$Map the stack from outside, pivot through the management plane, and prove impact with one non-destructive command plus a remediation note.$o$),
    ('bone-vault',
     $n$A forensic image from a decommissioned build server. The obvious directories are a distraction; the interesting material was deleted before capture.$n$,
     $o$Determine what was removed and when, recover the sealed passphrase, and submit it in the standard SKLER{...} format.$o$),
    ('web-exposed-backup',
     $n$A marketing team spun up a staging portal and forgot the backup directory after launch. The portal itself is harmless; /backup/ is not.$n$,
     $o$Enumerate the exposed directory, read the database dump, and recover the flag from the feature_flags table.$o$),
    ('authbypass',
     $n$Meridian Ops still authenticates staff with a hand-built SQL query. The administrator account holds a private backup worth reading, and the password is not the way in.$n$,
     $o$Inject past the login, reach the administrator dashboard, download the backup archive and extract the proof from inside it.$o$),
    ('cookiehijack',
     $n$The Meridian customer portal decides who you are from a cookie it never signs or verifies. The internal console holds a deployment token.$n$,
     $o$Escalate your session cookie from user to admin, open the internal console and read the deployment token.$o$),
    ('openline',
     $n$A regional ISP never decommissioned its maintenance line. It still answers cleartext over telnet, and the shared operator account was never rotated off the factory pair.$n$,
     $o$Telnet in as the operator, look beyond the home directory for the archived configuration, and read the proof from the backup file.$o$),
    ('anondrop',
     $n$Meridian's field drop still accepts anonymous FTP, and the ops cache key was never moved out of the public directory.$n$,
     $o$Sign in as anonymous, pull the file from pub, and read the proof.$o$),
    ('memoryleak',
     $n$The ops cache runs Redis with protected mode off and no password on loopback, and the deployment key was left inside it.$n$,
     $o$Connect with redis-cli, enumerate the keys, and read the flag value.$o$)
  ) as v(slug, narrative, objective)
 where l.slug = v.slug;

-- Keep the copy honest after the realism refactor --------------------------
update labs
   set description = $desc$Meridian never decommissioned the maintenance line. It still answers
over telnet, and the shared operator account was never rotated off the factory
pair. Telnet in, sign in as the operator, and recover the proof from the archived
configuration. The old config was moved into a backup directory and never
cleaned up, so the home directory alone will not show it.

The login is operator / operator. The line is cleartext, so treat everything
you type as visible on the wire. Look beyond the obvious files.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
       updated_at = now()
 where slug = 'openline';

update labs
   set description = $desc$Meridian Ops still authenticates staff with a hand-built SQL query. The
administrator account holds a private backup worth reading, and the password is
not the way in. Find the injection, log in as the administrator, open the
dashboard and download the backup archive. The proof is inside the archive, not
printed on the page.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
       updated_at = now()
 where slug = 'authbypass';

-- Learning paths -----------------------------------------------------------
create table if not exists lab_paths (
    id          uuid primary key default gen_random_uuid(),
    slug        text not null unique,
    title       text not null,
    tagline     text not null default '',
    description text not null default '',
    difficulty  text not null default 'easy' check (difficulty in ('easy', 'medium', 'hard')),
    icon        text not null default 'route',
    accent      text not null default 'blood',
    sort_order  integer not null default 0,
    created_at  timestamptz not null default now()
);

create table if not exists lab_path_labs (
    path_id  uuid not null references lab_paths (id) on delete cascade,
    lab_id   uuid not null references labs (id) on delete cascade,
    position integer not null default 1,
    primary key (path_id, lab_id)
);

create index if not exists lab_path_labs_path_idx on lab_path_labs (path_id, position);

insert into lab_paths (slug, title, tagline, description, difficulty, icon, accent, sort_order) values
(
    'web-pentester',
    'Web Pentester',
    'From broken auth to server-side execution.',
    'A structured run through the web surface: SQL injection, broken access control, unsafe uploads and API abuse. Each lab assumes the technique from the one before it, so the path reads like a real engagement rather than a random list.',
    'medium', 'globe', 'blood', 1
),
(
    'network-fundamentals',
    'Network Fundamentals',
    'Speak to the services the internet forgot.',
    'Cleartext daemons, anonymous storage and open caches. Learn to enumerate what a port actually exposes before you reach for an exploit.',
    'medium', 'radar', 'bone', 2
),
(
    'linux-privesc',
    'Linux Privilege Escalation',
    'Find the weak file, the loose service, the forgotten secret.',
    'Local enumeration, service misconfiguration and forensic recovery on Linux targets. Work the boxes the way an operator would after the first shell.',
    'hard', 'terminal', 'amber', 3
)
on conflict (slug) do update set
    title = excluded.title,
    tagline = excluded.tagline,
    description = excluded.description,
    difficulty = excluded.difficulty,
    icon = excluded.icon,
    accent = excluded.accent,
    sort_order = excluded.sort_order;

-- Path membership for labs that already exist. PixelShop/FileDrop/ApiLeak are
-- attached in 029 once their catalog rows exist.
insert into lab_path_labs (path_id, lab_id, position)
select p.id, l.id, v.position
  from (values
    ('web-pentester', 'authbypass', 1),
    ('web-pentester', 'cookiehijack', 2),
    ('network-fundamentals', 'openline', 1),
    ('network-fundamentals', 'anondrop', 2),
    ('network-fundamentals', 'memoryleak', 3),
    ('linux-privesc', 'skelera-vm', 1),
    ('linux-privesc', 'rotwood-docker', 2),
    ('linux-privesc', 'bone-vault', 3)
  ) as v(path_slug, lab_slug, position)
  join lab_paths p on p.slug = v.path_slug
  join labs l on l.slug = v.lab_slug
on conflict (path_id, lab_id) do update set position = excluded.position;
