-- Skeler Labs — Advance Labs category, subscription tier and Lightsaber hide.
--
-- Lightsaber is parked in a new Advance Labs category and hidden from the
-- public catalog for now. Advance Labs is a separate subscription billed at
-- 2000 PKR per month; Pro and Squad do not unlock it. Admins keep managing the
-- hidden lab through the admin API and can re-activate it when ready.

alter table labs drop constraint if exists labs_category_check;
alter table labs add constraint labs_category_check
    check (category in ('Web', 'Network', 'Linux', 'Windows', 'Advance Labs'));

-- Extend the plan_tier checks to carry the new tier. Constraint names are
-- looked up so the inline checks from 027 and 035 are replaced regardless of
-- how Postgres named them.
do $$
declare
    c record;
begin
    for c in
        select conname from pg_constraint
         where conrelid = 'users'::regclass
           and contype = 'c'
           and pg_get_constraintdef(oid) ilike '%plan_tier%'
    loop
        execute format('alter table users drop constraint %I', c.conname);
    end loop;

    for c in
        select conname from pg_constraint
         where conrelid = 'subscription_requests'::regclass
           and contype = 'c'
           and pg_get_constraintdef(oid) ilike '%plan_tier%'
    loop
        execute format('alter table subscription_requests drop constraint %I', c.conname);
    end loop;

    for c in
        select conname from pg_constraint
         where conrelid = 'discount_codes'::regclass
           and contype = 'c'
           and pg_get_constraintdef(oid) ilike '%plan_tier%'
    loop
        execute format('alter table discount_codes drop constraint %I', c.conname);
    end loop;
end;
$$;

alter table users add constraint users_plan_tier_check
    check (plan_tier in ('free', 'pro', 'squad', 'advance'));

alter table subscription_requests add constraint subscription_requests_plan_tier_check
    check (plan_tier in ('pro', 'squad', 'advance'));

alter table discount_codes add constraint discount_codes_plan_tier_check
    check (plan_tier in ('', 'pro', 'squad', 'advance'));

insert into plans (slug, name, tagline, price_pkr, period_days, features,
                   payment_till, payment_qr_url, payment_note)
values (
    'advance',
    'Advance Labs',
    'Advanced Linux-environment labs, billed separately from Pro and Squad.',
    2000,
    30,
    array[
        'Advanced Linux-environment labs on drop day',
        'Separate subscription, independent of Pro and Squad',
        'Full access to every lab in the Advance Labs category',
        'Activated on this account — cancel any time'
    ],
    '860008826',
    '/assets/img/payment-qr.webp',
    'Scan the QR in your banking app, or pay into TILL ID 860008826. Attach the receipt screenshot with your transaction ID.'
)
on conflict (slug) do nothing;

update labs
   set category = 'Advance Labs',
       is_active = false,
       updated_at = now()
 where slug = 'lightsaber';
