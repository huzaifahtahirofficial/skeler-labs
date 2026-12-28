-- Skeler Labs - SCJPT exclusive labs and report template fields.
--
-- SCJPT (Certified Junior Penetration Tester) runs a two-phase practical
-- attempt: a five-host internal segment for the offensive walkthrough and an
-- Elastic-style SOC console for alert validation. Both machines are hidden
-- from the public catalog (exam_exclusive) and only attach to exam attempts.
--
-- The written report template and its required section order are stored on the
-- exam so the candidate portal can surface the download and checklist.

alter table labs
    add column if not exists exam_exclusive bool not null default false;

alter table exams
    add column if not exists report_template_url  text  not null default '',
    add column if not exists report_template_name text  not null default '',
    add column if not exists report_sections      jsonb not null default '[]'::jsonb;

alter table labs drop constraint if exists labs_category_check;
alter table labs add constraint labs_category_check
    check (category in ('Web', 'Network', 'Linux', 'Windows', 'Advance Labs', 'Enterprise Environments', 'Exam Labs'));

insert into labs (
    slug, title, tagline, description, narrative, objective,
    lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, runtime_token_required, flag_sha256,
    access_tier, public_open, exam_exclusive
) values (
    'scjpt-range',
    'SCJPT Range - Internal Segment',
    'Five hosts, one compromised subnet, one way out.',
    $desc$You are dropped onto an internal corporate subnet containing five hosts:
a Linux web server (WEB01), a software development server (NIX01), an email
server (NIX02), a Windows client (WIN01) and a Windows management server
(WIN02). Enumerate the segment, exploit the public-facing web application to
gain a web shell, escalate and loot credentials, pivot across the Linux hosts,
then compromise the Windows workstation and use what you recover to reach the
management server and its root proof.

This range is built for one exam attempt. Every session receives fresh keys,
passwords, hashes and proofs, so a flag or credential shared from another
attempt will not work.$desc$,
    $n$The Asterion Corp internal segment was stood up for a backup migration and never hardened. A forgotten upload endpoint on WEB01, a writable deployment script on NIX01, development mail on NIX02 and a Windows fleet sharing local administrator material form one continuous path from the perimeter to WIN02.$n$,
    $o$Enumerate 10.66.10.0/24 from the jump box, get a web shell as wwwdata on WEB01, escalate to the webroot service account and collect the developer SSH password. Pivot into NIX01 and NIX02, achieve deploy-account execution on NIX01 and read the devops mail archive on NIX02. Use the recovered Windows credentials with Evil-WinRM on WIN01, abuse the SYSTEM maintenance task to dump SAM, then pass the Administrator hash to WIN02 and submit the root proof.$o$,
    'hosted', 'hard', 'linux', 'Exam Labs',
    0, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/scjpt-range:scjpt-range',
    true, 'session-runtime',
    'premium', true, true
)
on conflict (slug) do update set
    title = excluded.title,
    tagline = excluded.tagline,
    description = excluded.description,
    narrative = excluded.narrative,
    objective = excluded.objective,
    runtime_image = excluded.runtime_image,
    hosted_provider = excluded.hosted_provider,
    runtime_token_required = excluded.runtime_token_required,
    flag_sha256 = excluded.flag_sha256,
    access_tier = excluded.access_tier,
    public_open = excluded.public_open,
    exam_exclusive = excluded.exam_exclusive,
    updated_at = now();

insert into labs (
    slug, title, tagline, description, narrative, objective,
    lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, runtime_token_required, flag_sha256,
    access_tier, public_open, exam_exclusive
) values (
    'scjpt-siem',
    'SCJPT SIEM - Alert Validation',
    'Thirteen alerts, one intrusion, and a queue that will not triage itself.',
    $desc$Step into the SOC chair inside an Elastic-style SIEM console. A queue of
security alerts has fired across the same Asterion Corp segment: suspicious
PowerShell execution, password brute force, anomalous outbound connections,
scheduled task tampering and more. Query host telemetry, Windows Event IDs
(4624, 4625, 4688, 4698), Sysmon logs and network traffic in Discover, then
classify every alert as a True Positive or False Positive with a defensible
timeline.

Close the case correctly and the console issues the machine's closure proof
for your report and exam submission.$desc$,
    $n$The alert queue mixes the real intrusion with routine IT noise: an approved vulnerability scanner, a nightly backup job and a signed inventory script. Every alert has enough telemetry to prove which side of the line it falls on.$n$,
    $o$Triage every alert in the queue. For each one, search the telemetry, build the process tree and source IP timeline, and submit a True Positive or False Positive verdict. All verdicts must be correct to receive the closure proof.$o$,
    'hosted', 'hard', 'linux', 'Exam Labs',
    0, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/scjpt-siem:scjpt-siem',
    true, 'session-runtime',
    'premium', true, true
)
on conflict (slug) do update set
    title = excluded.title,
    tagline = excluded.tagline,
    description = excluded.description,
    narrative = excluded.narrative,
    objective = excluded.objective,
    runtime_image = excluded.runtime_image,
    hosted_provider = excluded.hosted_provider,
    runtime_token_required = excluded.runtime_token_required,
    flag_sha256 = excluded.flag_sha256,
    access_tier = excluded.access_tier,
    public_open = excluded.public_open,
    exam_exclusive = excluded.exam_exclusive,
    updated_at = now();

insert into lab_hints (lab_id, position, body)
select id, v.position, v.body
  from labs l
  join (values
    ('scjpt-range', 1, 'The jump box sits at 10.66.10.5. Enumerate 10.66.10.0/24 with nmap and brute-force web paths on WEB01. The portal upload handler accepts files without checking their extension.'),
    ('scjpt-range', 2, 'From the web shell run sudo -l. The permitted backup script is writable by the web account; run it as webroot to copy /srv/web01/root/.env into /tmp. The .env holds the developer SSH password shared by NIX01 and NIX02.'),
    ('scjpt-range', 3, 'On NIX01 the deploy account runs /opt/deploy/deploy.sh every few seconds; it is writable by devops. Read /srv/nix01/root/root.txt and the deployment notes. On NIX02 read the devops mail archive for the WIN01 service account password.'),
    ('scjpt-range', 4, 'Connect to WIN01:5985 with evil-winrm. Overwrite C:\ProgramData\Corp\maintenance.ps1 through the shell; the SYSTEM maintenance task runs it and lets you copy the SAM hive to a readable path. Use the Administrator NT hash with evil-winrm -H on WIN02:5985.')
  ) as v(lab_slug, position, body) on l.slug = v.lab_slug
on conflict (lab_id, position) do update set body = excluded.body;

insert into lab_hints (lab_id, position, body)
select id, v.position, v.body
  from labs l
  join (values
    ('scjpt-siem', 1, 'Start with each alert''s rule name, host and time window, then open Discover with a query such as host:WIN01 and event.code:4688. The URL updates with your query so you can capture the exact link for the report.'),
    ('scjpt-siem', 2, 'Correlate process parent/child trees and source IPs. Change tickets in the ticket system explain approved scans and maintenance windows that look malicious on a single event.'),
    ('scjpt-siem', 3, 'All thirteen verdicts must match the evidence. After submitting a correct triage the console returns the closure proof for the SCJPT flag submission.')
  ) as v(lab_slug, position, body) on l.slug = v.lab_slug
on conflict (lab_id, position) do update set body = excluded.body;

update exams
   set description = $exam$This practical certification runs as a two-phase engagement on one timer.

Phase 1 - Gray-Box Penetration Test (offensive): you land on an internal corporate subnet with five hosts: a web server (WEB01), a software development server (NIX01), an email server (NIX02), a Windows client (WIN01) and a Windows management server (WIN02). Enumerate and exploit the web server for a foothold, escalate locally and harvest credentials, pivot across the Linux hosts, then compromise the Windows workstation and use what you recover to take the management server and its root proof.

Phase 2 - SIEM Alert Validation (defensive): inside an Elastic-style SIEM console you triage a queue of triggered alerts from the same intrusion, correlate host telemetry, Windows Event IDs (4624, 4625, 4688, 4698), Sysmon logs and network traffic, then classify each alert as a True Positive or False Positive with a defensible timeline.

Phase 3 - Commercial Report Assembly: compile the full story in the SysReptor CJCA template in a fixed order: Executive Summary, Assessment Summary & Walkthrough, Detailed Findings and SIEM Alert Analysis.$exam$,
       report_template_url = '/assets/downloads/scjpt-cjca-report-template.docx',
       report_template_name = 'SysReptor CJCA Report Template',
       report_sections = $sections$[
         {"title": "Executive Summary", "body": "High-level business risk overview and immediate strategic recommendations for non-technical leadership."},
         {"title": "Assessment Summary & Walkthrough", "body": "Tables of compromised hosts, cracked credentials, and a step-by-step chronological narrative showing how each host led to the next."},
         {"title": "Detailed Findings", "body": "Individual vulnerability cards with CVSS scores, affected components, reproducible PoC commands, screenshots, and specific patch or remediation steps."},
         {"title": "SIEM Alert Analysis", "body": "Structured breakdown of every triaged alert with TP/FP verdict, technical justification, Event IDs and Elastic screenshots."}
       ]$sections$::jsonb,
       updated_at = now()
 where slug = 'skeler-certified-junior-penetration-tester';

insert into exam_machines (exam_id, lab_slug, title, description, position)
select e.id,
       'scjpt-range',
       'Phase 1 - Gray-Box Penetration Test',
       'Five-host internal segment: WEB01, NIX01, NIX02, WIN01 and WIN02. Pivot from the web server to the management server and submit the root proof from WIN02.',
       0
  from exams e
 where e.slug = 'skeler-certified-junior-penetration-tester'
   and not exists (
       select 1 from exam_machines m
        where m.exam_id = e.id and m.lab_slug = 'scjpt-range'
   );

insert into exam_machines (exam_id, lab_slug, title, description, position)
select e.id,
       'scjpt-siem',
       'Phase 2 - SIEM Alert Validation',
       'Elastic-style SOC console with an alert queue. Correlate telemetry, classify every alert as True Positive or False Positive, and submit the closure proof.',
       1
  from exams e
 where e.slug = 'skeler-certified-junior-penetration-tester'
   and not exists (
       select 1 from exam_machines m
        where m.exam_id = e.id and m.lab_slug = 'scjpt-siem'
   );
