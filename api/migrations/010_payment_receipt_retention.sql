-- Skeler Labs — payment receipt retention.
--
-- Receipt screenshots are personal data. They are kept for three business days
-- (Monday to Friday, Asia/Karachi) after upload, then the image bytes are
-- physically deleted from the database. The payment row itself survives for
-- accounting and audit, and `purged_at` records when the screenshot was removed.
--
-- Refunds are only possible within 48 hours of the payment, so the admin queue
-- can still show a live refund window while the screenshot is retained.

alter table payment_proofs alter column image_mime drop not null;
alter table payment_proofs alter column image_data drop not null;

alter table payment_proofs add column if not exists purge_after timestamptz;
alter table payment_proofs add column if not exists purged_at timestamptz;

-- Business days skip Saturday and Sunday. Pakistan Standard Time is a fixed
-- UTC+5 offset, so converting to Karachi time is enough to classify a day.
create or replace function add_business_days(start_at timestamptz, days integer)
returns timestamptz
language plpgsql
stable
as $$
declare
    cur timestamptz := start_at;
    added integer := 0;
begin
    if days <= 0 then
        return start_at;
    end if;

    while added < days loop
        cur := cur + interval '1 day';
        if extract(isodow from (cur at time zone 'Asia/Karachi')) < 6 then
            added := added + 1;
        end if;
    end loop;

    return cur;
end;
$$;

-- Backfill existing submissions so nothing outlives the policy.
update payment_proofs
   set purge_after = add_business_days(created_at, 3)
 where purge_after is null;

create index if not exists payment_proofs_purge_idx
    on payment_proofs (purge_after)
    where image_data is not null;

create or replace function payment_proofs_default_purge_after()
returns trigger
language plpgsql
as $$
begin
    if new.purge_after is null then
        new.purge_after := add_business_days(coalesce(new.created_at, now()), 3);
    end if;
    return new;
end;
$$;

drop trigger if exists payment_proofs_purge_after on payment_proofs;
create trigger payment_proofs_purge_after
    before insert on payment_proofs
    for each row execute function payment_proofs_default_purge_after();
