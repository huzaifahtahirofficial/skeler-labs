-- Skeler Labs — dual proof flags, manual payments and vouchers.
--
-- Challenges keep one flag. Hosted and download labs now carry a user flag and
-- a root flag. The user stage is recorded separately so the lab still appears
-- unsolved until the root flag lands. Payment screenshots are stored in the
-- database because Render's filesystem is ephemeral.

alter table labs add column if not exists user_flag_sha256 text;
alter table labs add column if not exists root_flag_sha256 text;

-- Seeded demo labs predate dual flags. Give them documented demo proofs so the
-- catalog keeps working; an administrator can replace them from the portal.
update labs set
    user_flag_sha256 = '3d79a406c767d4cf13af3e5a025ed78b8a3b72bfbd1202601de3ee836df2c8ae',
    root_flag_sha256 = '9829b1f91bbdd3907bef82bea985a6398256d9472d508dd4358aaf0763a3f6db'
 where slug = 'phantom-gateway' and is_demo
   and user_flag_sha256 is null and root_flag_sha256 is null;

update labs set
    user_flag_sha256 = 'f76f57f61e2c5fb3c356d1b50b36ea75e2c1188ca4e3414eefc311c8f39952c2',
    root_flag_sha256 = '0b3660a6a28721a6b018d092706f6cada69095de229e93c1ba0d845233c499ec'
 where slug = 'academy-gauntlet' and is_demo
   and user_flag_sha256 is null and root_flag_sha256 is null;

update labs set
    user_flag_sha256 = '1bb12336edb0392b2dc8025bfa637b2fb8fb14529ea64abf639ce5f2c60ae522',
    root_flag_sha256 = '79f79027d7fe6b2a11128f043f6de94fdbc66127af76231e0297e01e4464b30f'
 where slug = 'skelera-vm' and is_demo
   and user_flag_sha256 is null and root_flag_sha256 is null;

update labs set
    user_flag_sha256 = 'd536f84a5cf8ea51b768e610e9cd30093e19be902c36095b6b6dd2fae1defd89',
    root_flag_sha256 = 'af154c41130d66f0b0e0f4cc50997e83a9d4864978d88f7d19bb8ba96dec7c25'
 where slug = 'rotwood-docker' and is_demo
   and user_flag_sha256 is null and root_flag_sha256 is null;

create table if not exists lab_stages (
    client_id text not null check (char_length(client_id) between 8 and 64),
    lab_id    uuid not null references labs (id) on delete cascade,
    stage     text not null check (stage in ('user', 'root')),
    solved_at timestamptz not null default now(),
    primary key (client_id, lab_id, stage)
);

create index if not exists lab_stages_client_idx on lab_stages (client_id);

-- Plans now describe how money reaches the operator, not just the price.
alter table plans add column if not exists payment_till text not null default '';
alter table plans add column if not exists payment_qr_url text not null default '';
alter table plans add column if not exists payment_note text not null default '';

update plans set
    payment_till = '860008826',
    payment_qr_url = '/assets/img/payment-qr.webp',
    payment_note = 'Scan the QR in your banking app, or pay into TILL ID 860008826. Attach the receipt screenshot with your transaction ID.'
 where slug = 'pro' and payment_till = '';

create table if not exists vouchers (
    id              uuid primary key default gen_random_uuid(),
    code            text not null unique check (code ~ '^[A-Z0-9-]{6,40}$'),
    label           text not null default '',
    plan_slug       text not null default 'pro',
    months          integer not null default 1 check (months between 1 and 24),
    max_redemptions integer not null default 1 check (max_redemptions between 1 and 500),
    expires_at      timestamptz,
    is_active       boolean not null default true,
    created_by      uuid references users (id) on delete set null,
    created_at      timestamptz not null default now()
);

create table if not exists voucher_redemptions (
    id          bigserial primary key,
    voucher_id  uuid not null references vouchers (id) on delete cascade,
    user_id     uuid not null references users (id) on delete cascade,
    months      integer not null,
    redeemed_at timestamptz not null default now(),
    unique (voucher_id, user_id)
);

create index if not exists voucher_redemptions_user_idx on voucher_redemptions (user_id);

create table if not exists payment_proofs (
    id           uuid primary key default gen_random_uuid(),
    user_id      uuid not null references users (id) on delete cascade,
    plan_slug    text not null default 'pro',
    months       integer not null default 1 check (months between 1 and 24),
    amount_pkr   integer not null default 0 check (amount_pkr >= 0),
    method       text not null default 'qr' check (method in ('qr', 'till', 'transfer', 'other')),
    reference    text not null default '',
    note         text not null default '',
    image_mime   text not null,
    image_data   bytea not null check (octet_length(image_data) between 1 and 5242880),
    status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
    review_note  text not null default '',
    reviewed_by  uuid references users (id) on delete set null,
    reviewed_at  timestamptz,
    created_at   timestamptz not null default now()
);

create index if not exists payment_proofs_user_idx on payment_proofs (user_id, created_at desc);
create index if not exists payment_proofs_status_idx on payment_proofs (status, created_at desc);
