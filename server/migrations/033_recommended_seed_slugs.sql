-- Skeler Labs - point the starter recommendation rotation at real labs.
--
-- Migration 031 seeded three slides, but two referenced lab slugs that never
-- existed in the catalog ("skelera-vm", "phantom-gateway"). The public slider
-- hides slides whose lab is missing, so the rotation collapsed to one entry.
-- This corrects the slugs and matching copy for environments that applied 031
-- before the seed was fixed. Rows already edited by an administrator keep
-- their new slug and are left alone.

update recommended_slides
set lab_slug   = 'web-exposed-backup',
    eyebrow    = 'Recommended · Web',
    title      = 'A backup left on the shelf.',
    body       = 'An exposed archive on a public host. Pull it apart, recover the credentials and walk the entry path like a real engagement.',
    cta_label  = 'Open Exposed Backup',
    updated_at = now()
where lab_slug = 'skelera-vm';

update recommended_slides
set lab_slug   = 'pixelshop',
    cta_label  = 'Open PixelShop',
    updated_at = now()
where lab_slug = 'phantom-gateway';
