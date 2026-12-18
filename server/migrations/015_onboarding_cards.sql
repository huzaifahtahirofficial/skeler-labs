-- Editable onboarding flash cards. The guide teaches players how to build and
-- isolate a lab VM; every card, image and call to action is managed from the
-- admin portal, so copy can change without a deploy.

create table if not exists onboarding_cards (
    id          uuid primary key default gen_random_uuid(),
    position    integer not null default 0 check (position >= 0 and position <= 10000),
    title       text not null check (length(title) between 1 and 140),
    body        text not null default '' check (length(body) <= 8000),
    image_url   text not null default '' check (length(image_url) <= 2048),
    image_alt   text not null default '' check (length(image_alt) <= 200),
    cta_label   text not null default '' check (length(cta_label) <= 40),
    cta_url     text not null default '' check (length(cta_url) <= 1024),
    is_active   boolean not null default true,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);

create index if not exists onboarding_cards_order_idx
    on onboarding_cards (position, created_at);

-- Starter deck. It only runs when the table is empty, so editing or deleting a
-- card never brings the seed back on the next deploy.
insert into onboarding_cards (position, title, body, image_url, image_alt, cta_label, cta_url)
select position, title, body, image_url, image_alt, cta_label, cta_url
from (values
    (10, 'Pick a hypervisor', $body$VirtualBox is the free default and runs on Windows, macOS and Linux. Use VMware if you already own it, or Hyper-V when every host is Windows Pro.

- VirtualBox 7 — free, snapshots included
- VMware Workstation — better guest tools and drag-and-drop
- Hyper-V — built into Windows Pro and Enterprise

Install the guest additions or VMware tools after the first boot so shared folders and resizing work.$body$, '/assets/img/skully-explorer.webp', 'Skully the mascot studying a lab map', '', ''),
    (20, 'Create the virtual machine', $body$Give the guest a disposable identity. Never reuse a hostname, password or SSH key that exists anywhere else.

- 2 vCPU, 4 GB RAM, 40 GB dynamically allocated disk
- Import the lab's OVA/OVF, or attach its ISO to a fresh VM
- Keep the network on NAT or host-only; bridged mode exposes the guest to your real LAN$body$, '/assets/img/skully-holding-lab.webp', 'Skully holding a small lab machine', '', ''),
    (30, 'Snapshot before you break anything', $body$Take a snapshot immediately after the first boot, and again once the lab's published credentials work. Name it baseline.

Every operation starts from that snapshot. When a lab goes sideways, reverting takes seconds and you keep a clean machine for the next run.$body$, '/assets/img/skully-infrastructure.webp', 'Skully standing in front of server racks', '', ''),
    (40, 'Keep the lab off your real network', $body$A bridged adapter puts the VM on your home or office LAN. Prefer NAT for internet access and a host-only adapter for host-to-guest traffic.

- Only start the services the brief asks for
- Do not mount personal folders unless the lab requires it
- Treat every payload as untrusted, even the ones in this catalog$body$, '', '', '', ''),
    (50, 'Download the payload', $body$Download labs ship an appliance, ISO or compose bundle. Open a lab, check the format and size, then request the download from the lab page.

The link is signed and short-lived. Premium and early-access labs need a signed-in account that is allowed to open them; verify the SHA-256 checksum whenever the listing provides one.$body$, '', '', 'Browse labs', '/labs'),
    (60, 'Reset between operations', $body$Revert to the baseline snapshot, rotate any credentials you created, and delete flags, notes and captures from the guest.

A machine is only clean when you can rebuild it from the snapshot without thinking.$body$, '', '', '', '')
) as seed(position, title, body, image_url, image_alt, cta_label, cta_url)
where not exists (select 1 from onboarding_cards);
