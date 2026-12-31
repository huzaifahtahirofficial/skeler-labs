-- Country is a self-reported profile field used by the country leaderboard.
alter table users
    add column if not exists country text not null default '';

alter table users
    drop constraint if exists users_country_len;

alter table users
    add constraint users_country_len check (char_length(country) <= 80);

create index if not exists users_country_idx
    on users (country) where country <> '';

-- Public webmail domains must never enroll an organization: registering
-- gmail.com attributed every Gmail account to one organization.
delete from organization_domains
where domain in (
    'gmail.com', 'googlemail.com',
    'yahoo.com', 'yahoo.co.uk', 'yahoo.co.in', 'yahoo.com.au', 'ymail.com', 'rocketmail.com',
    'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com',
    'icloud.com', 'me.com', 'mac.com',
    'proton.me', 'protonmail.com', 'pm.me',
    'aol.com', 'zoho.com', 'gmx.com', 'gmx.net', 'mail.com',
    'yandex.com', 'yandex.ru', 'tutanota.com', 'tuta.com', 'fastmail.com',
    'qq.com', '163.com', '126.com', 'naver.com', 'rediffmail.com'
);

alter table organization_domains
    drop constraint if exists organization_domains_not_free_mail;

alter table organization_domains
    add constraint organization_domains_not_free_mail check (domain not in (
        'gmail.com', 'googlemail.com',
        'yahoo.com', 'yahoo.co.uk', 'yahoo.co.in', 'yahoo.com.au', 'ymail.com', 'rocketmail.com',
        'outlook.com', 'hotmail.com', 'hotmail.co.uk', 'live.com', 'msn.com',
        'icloud.com', 'me.com', 'mac.com',
        'proton.me', 'protonmail.com', 'pm.me',
        'aol.com', 'zoho.com', 'gmx.com', 'gmx.net', 'mail.com',
        'yandex.com', 'yandex.ru', 'tutanota.com', 'tuta.com', 'fastmail.com',
        'qq.com', '163.com', '126.com', 'naver.com', 'rediffmail.com'
    ));
