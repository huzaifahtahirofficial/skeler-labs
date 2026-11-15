-- Skeler Labs — rank insignia.
--
-- The operator ladder itself lives in code (see store.rankBands); this table
-- only stores an optional image override per rank. Rows are keyed by rank name
-- so the admin portal can point a rank at artwork without a deploy. Clearing a
-- row restores the default stamped insignia.

create table if not exists rank_icons (
    rank       text primary key
        check (rank in ('Newbie', 'Prowler', 'Breaker', 'Operator',
                        'Reaper', 'Ghost', 'Revenant', 'Elite')),
    icon_url   text not null,
    updated_at timestamptz not null default now()
);
