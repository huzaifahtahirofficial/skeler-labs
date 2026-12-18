-- Skeler Labs - Lightsaber.
--
-- Hard multi-stage terminal lab behind the token-gated ttyd wrapper: PJL
-- printer queue and NVRAM key -> encrypted job -> gRPC feed engine SSRF and
-- gopher -> loopback Solr Velocity RCE -> solr foothold -> legacy update loop
-- sshpass race -> nested build container -> host root.
--
-- runtime_image points at the GHCR package built from labs/lightsaber by the
-- Deploy Labs workflow. The image holds a shell, so it is premium tier and
-- runtime_token_required marks the token-gated session URL.

insert into labs (
    slug, title, tagline, description, narrative, objective,
    lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, runtime_token_required, flag_sha256,
    access_tier, public_open
) values (
    'lightsaber',
    'Lightsaber',
    'The print queue remembers what the build host forgot.',
    $desc$Meridian took over LaserCorp's print division with the build host still
running. A LaserCorp LaserJet 4ML answers PJL on 9100 with a queued job it
refuses to forget, and the job encryption key never left NVRAM. Decrypt the
queued job, read the feed engine specification, and pivot through the gRPC
feed service into the search backend that never left development. The path to
root runs through the feed account, a legacy update loop and a nested build
container.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    $n$LaserCorp's print division was decommissioned on paper only. The RIP still spools jobs, the feed engine still fetches URLs, and a root update loop still pushes files into a nested build container every few seconds.$n$,
    $o$Recover the print encryption key from NVRAM, decrypt the queued job, use the gRPC feed engine to reach the loopback search service, steal the sync password from the update loop, escape the nested build container, and submit the root proof from /root/root.txt.$o$,
    'hosted', 'hard', 'linux', 'Linux',
    400, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/lightsaber:lightsaber',
    true, 'session-runtime',
    'premium', true
)
on conflict (slug) do nothing;

update labs
   set runtime_token_required = true, updated_at = now()
 where slug = 'lightsaber';

insert into lab_hints (lab_id, position, body)
select id, v.position, v.body
  from labs l
  join (values
    ('lightsaber', 1, 'The PJL file system lives under 0:/pjl/jobs. PRET can list it, pull the queued job with get, and dump NVRAM for the encryption key and cipher mode.'),
    ('lightsaber', 2, 'The queued blob is 8 junk bytes, a 16-byte IV and AES-CBC ciphertext. The decrypted PDF describes a gRPC Feed service on port 9000 that fetches any http, https or gopher URL.'),
    ('lightsaber', 3, 'The feed engine can reach the search service on localhost:8983 even though it is not exposed on TCP. Enable the Velocity response writer with a gopher config POST, then execute commands through a custom template. From the solr shell, overwrite /tmp/clear.sh, watch the sshpass process for the sync password, stop sshd in the nested container and redirect its SSH port to the host gateway shown by ip route.')
  ) as v(lab_slug, position, body) on l.slug = v.lab_slug
on conflict (lab_id, position) do update set body = excluded.body;

insert into lab_path_labs (path_id, lab_id, position)
select p.id, l.id, v.position
  from (values
    ('linux-privesc', 'lightsaber', 4)
  ) as v(path_slug, lab_slug, position)
  join lab_paths p on p.slug = v.path_slug
  join labs l on l.slug = v.lab_slug
on conflict (path_id, lab_id) do update set position = excluded.position;
