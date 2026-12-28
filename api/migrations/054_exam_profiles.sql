-- Skeler Labs — Certification exam profiles.
--
-- Adds the catalog/detail presentation fields: an acronym badge, optional
-- artwork, an optional prerequisite learning path that must be completed before
-- a voucher can be requested, audience bullet lines and key differentiators.

alter table exams
    add column if not exists code               text  not null default '',
    add column if not exists artwork_url        text  not null default '',
    add column if not exists prerequisite_path  text  not null default '',
    add column if not exists audience           text  not null default '',
    add column if not exists differentiators    jsonb not null default '[]'::jsonb;
