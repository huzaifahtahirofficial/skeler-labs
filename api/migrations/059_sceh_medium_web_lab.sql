-- Skeler Labs - SCEH Medium Web Machine and dual-flag sessions.
--
-- SCEH (Certified Ethical Hacker) runs one medium-difficulty web machine with
-- two per-session proofs: user.txt on the developer account and root.txt on
-- root. A lab declares how many flags it issues (flag_count) and a session
-- stores the second proof hash alongside the primary one. Both proofs live in
-- lab_sessions so a submission can verify every token against the live session.
--
-- The machine is exam-exclusive and hidden from the public catalog. The SCEH
-- report template checklist mirrors the 100-point grading rubric.

alter table labs
    add column if not exists flag_count int not null default 1;

alter table labs drop constraint if exists labs_flag_count_check;
alter table labs add constraint labs_flag_count_check
    check (flag_count between 1 and 2);

alter table lab_sessions
    add column if not exists flag2_sha256 text not null default '';

insert into labs (
    slug, title, tagline, description, narrative, objective,
    lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, runtime_token_required, flag_sha256,
    access_tier, public_open, exam_exclusive, flag_count
) values (
    'sceh-medium-web',
    'SCEH Medium Web Machine',
    'One corporate host, an internal portal and two proofs to collect.',
    $desc$A medium web engagement against a single Asterion Corp host. A public
company site fronts an internal staging portal, a local cache service and a
developer account. Follow the chain from the public web surface to a shell,
pivot through a reused developer password and escalate through a maintenance
script to capture user.txt and root.txt.

Every session receives fresh proofs and a fresh portal API key, so flags or
keys shared from another attempt will not work.$desc$,
    $n$Asterion Corp's public site ships a JSON API and a log viewer that trust client-supplied identifiers. The staging portal behind it lets administrators preview notification templates. A legacy developer account shares its password with an internal cache entry, and a nightly backup script runs as root with a wildcard archive.$n$,
    $o$Enumerate the target, discover the hidden API routes in the client bundle, and use an IDOR flaw plus a path traversal in the log viewer to recover the staging portal's admin API key. Reach the admin panel, abuse its template preview for code execution as www-data, then enumerate local services to find a reused developer password hash in the cache, crack it, and log in as dev_user for user.txt. Audit the sudo-permitted maintenance script to escalate to root and read root.txt.$o$,
    'hosted', 'medium', 'linux', 'Exam Labs',
    0, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/sceh-medium-web:sceh-medium-web',
    true, 'session-runtime',
    'premium', true, true, 2
)
on conflict (slug) do update set
    title = excluded.title,
    tagline = excluded.tagline,
    description = excluded.description,
    narrative = excluded.narrative,
    objective = excluded.objective,
    difficulty = excluded.difficulty,
    runtime_image = excluded.runtime_image,
    hosted_provider = excluded.hosted_provider,
    runtime_token_required = excluded.runtime_token_required,
    flag_sha256 = excluded.flag_sha256,
    access_tier = excluded.access_tier,
    public_open = excluded.public_open,
    exam_exclusive = excluded.exam_exclusive,
    flag_count = excluded.flag_count,
    updated_at = now();

insert into lab_hints (lab_id, position, body)
select id, v.position, v.body
  from labs l
  join (values
    ('sceh-medium-web', 1, 'The main site on port 80 ships a JavaScript bundle that lists its API routes. One document viewer trusts the id parameter, and the log exporter joins the file parameter onto its log directory without sanitising traversal.'),
    ('sceh-medium-web', 2, 'Use the leaked admin API key against the staging portal on port 8080 at /admin. The notification template preview passes the submitted template straight to the server-side template engine, which gives code execution as www-data.'),
    ('sceh-medium-web', 3, 'From the shell, enumerate listening services on loopback. A Redis cache holds a developer record with a SHA-256 password hash. Crack it, log in over SSH as dev_user and read user.txt.'),
    ('sceh-medium-web', 4, 'Check sudo -l as dev_user. The permitted backup script archives the writable uploads directory with a wildcard tar. Use tar checkpoint options as filenames to run a command as root and read root.txt.')
  ) as v(lab_slug, position, body) on l.slug = v.lab_slug
on conflict (lab_id, position) do update set body = excluded.body;

update exams
   set report_sections = $sections$[
         {"title": "Executive Summary", "body": "Clear, non-technical business impact summary."},
         {"title": "Reproducible Walkthrough", "body": "Exact commands, payloads and full screenshots showing IP/hostname and flag so an examiner can replicate every step."},
         {"title": "Vulnerability Breakdown", "body": "Each flaw documented with a CVSS v3.1/v4.0 score, OWASP Top 10 category and MITRE ATT&CK technique ID."},
         {"title": "Actionable Remediation", "body": "Specific code or server configuration fixes (exact patched snippet or chmod/sudoers fix), avoiding generic filler."}
       ]$sections$::jsonb,
       updated_at = now()
 where slug = 'skeler-certified-ethical-hacker';

insert into exam_machines (exam_id, lab_slug, title, description, position)
select e.id,
       'sceh-medium-web',
       'Medium Web Machine',
       'Single target host with a public web application, an internal staging portal, local services and two proofs (user.txt and root.txt).',
       0
  from exams e
 where e.slug = 'skeler-certified-ethical-hacker'
   and not exists (
       select 1 from exam_machines m
        where m.exam_id = e.id and m.lab_slug = 'sceh-medium-web'
   );
