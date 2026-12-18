-- Skeler Labs - months, roadmap and shareable profiles.
--
-- Seasons are retired. The catalog is organised by calendar month derived from
-- each lab's release_at, every machine is chained on the roadmap in drop order,
-- and public profiles are addressed by a unique handle.

alter table labs drop column if exists season_id;
drop table if exists seasons;

-- Roadmap reads walk the whole catalog in drop order.
create index if not exists labs_roadmap_idx on labs (release_at, id);

-- Handles predate uniqueness. Suffix later duplicates (oldest keeps the bare
-- handle) until every lower(handle) is distinct, then enforce it. The loop also
-- repairs collisions introduced by the suffix itself.
do $$
declare
    dup_key text;
    pass int := 0;
begin
    loop
        select lower(handle) into dup_key
          from users
         group by lower(handle)
        having count(*) > 1
         limit 1;
        exit when dup_key is null;

        pass := pass + 1;
        if pass > 50 then
            raise exception 'could not deduplicate user handles';
        end if;

        update users u
           set handle = left(r.handle, 24 - char_length(r.suffix)) || r.suffix,
               updated_at = now()
          from (
              select id,
                     handle,
                     '-' || (pass * 100000 + row_number() over (order by created_at, id))::text as suffix,
                     row_number() over (order by created_at, id) as rn
                from users
               where lower(handle) = dup_key
          ) r
         where u.id = r.id
           and r.rn > 1;
    end loop;
end $$;

create unique index if not exists users_handle_unique_idx on users (lower(handle));
