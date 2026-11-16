-- Operator-controlled release override. When true, a lab skips its release
-- schedule and the season's early-access window. The premium tier is never
-- bypassed: Pro labs stay Pro-only until their access tier is switched to free.
-- Admins flip this from the lab editor or the "Open now" row action.
alter table labs
    add column if not exists public_open boolean not null default false;
