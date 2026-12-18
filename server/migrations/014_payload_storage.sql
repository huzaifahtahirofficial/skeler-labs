-- Payloads can be stored in a private Cloudflare R2 bucket. Labs keep
-- download_url for externally hosted artifacts and gain download_key for
-- objects that the API serves through short-lived presigned URLs.
alter table labs add column if not exists download_key text;
