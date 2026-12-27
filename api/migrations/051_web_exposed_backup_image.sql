-- Skeler Labs - point web-exposed-backup at its GHCR image.
--
-- The row originally relied on FLY_LAB_IMAGE, which lives in the free Fly
-- registry. Paid sessions run in the SkelerSecurity org and pull the public
-- GHCR package instead, like every other hosted lab.

update labs
set runtime_image = 'ghcr.io/huzaifahtahirofficial/skeler-labs/web-exposed-backup:web-exposed-backup',
    updated_at = now()
where slug = 'web-exposed-backup'
  and coalesce(runtime_image, '') = '';
