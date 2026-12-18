-- Optional artwork for catalog cards and lab pages.
-- Accepts an absolute http(s) URL or a site-relative path (for example
-- /assets/img/bone-vault.webp). Empty means the delivery glyph is used.
alter table labs add column if not exists thumbnail_url text;
