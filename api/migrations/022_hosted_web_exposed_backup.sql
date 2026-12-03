-- Skeler Labs - Exposed Backup becomes the first Hosted lab.
--
-- The lab runs on Skeler infrastructure through the session orchestrator, so
-- it has no fixed launch URL and no static user/root flags. The original
-- payload constraint assumed a hosted lab always carries hosted_url; teach it
-- about the session markers instead, then move the lab into the Hosted
-- catalog.

alter table labs drop constraint if exists lab_payload;
alter table labs add constraint lab_payload check (
    (lab_type = 'download' and download_format is not null)
    or (lab_type = 'hosted' and (
        hosted_url is not null
        or coalesce(runtime_image, '') <> ''
        or coalesce(hosted_provider, '') in ('fly', 'northflank')))
    or (lab_type = 'challenge' and flag_sha256 is not null)
);

update labs
set lab_type = 'hosted', updated_at = now()
where slug = 'web-exposed-backup';
