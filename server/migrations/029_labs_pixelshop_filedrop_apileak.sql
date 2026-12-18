-- Skeler Labs - PixelShop, FileDrop and ApiLeak.
--
-- Three multi-step web labs that share the session-container model of
-- AuthBypass/CookieHijack: hosted_provider = 'fly', runtime_image points at the
-- GHCR package built by the Deploy Labs workflow, and flag_sha256 is the
-- 'session-runtime' marker so the real per-session hash lives in lab_sessions.
--
-- Each image seeds the per-session LAB_FLAG into the application, unsets the
-- environment variable, and serves /healthz on port 8080.

insert into labs (
    slug, title, tagline, description, narrative, objective,
    lab_type, difficulty, os, category,
    points, rating, release_date, featured, is_demo, hosted_url,
    hosted_provider, runtime_image, flag_sha256, access_tier, public_open
) values (
    'pixelshop',
    'PixelShop',
    'Every cart trusts the price the browser sends.',
    $desc$PixelShop is a small storefront for Meridian's hardware team. The cart and
checkout paths were written by a contractor who trusted the browser: cart ids
are sequential and the cart page renders another user's private notes. Start
with your own cart, follow the ids, and end up buying the flagship router for
nothing.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    $n$Meridian's hardware team still sells refurbished gear through a contractor-built storefront. Nobody reviewed the checkout logic.$n$,
    $o$Use an IDOR in the cart to read another order, find the admin pricing endpoint, force your total to zero, complete checkout and read the proof on the confirmation page.$o$,
    'hosted', 'medium', 'web', 'Web',
    180, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/pixelshop:pixelshop',
    'session-runtime', 'free', true
), (
    'filedrop',
    'FileDrop',
    'The browser checks the file type. The server disagrees.',
    $desc$FileDrop is an archived upload portal for Meridian field reports. The upload
form enforces its MIME allowlist in JavaScript; the PHP handler on the server
keeps its own list, and the two do not agree. Get a shell onto the box and read
the proof the deployment left in its environment.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    $n$A field-report intake portal was retired but left reachable. It still accepts uploads and still runs an old PHP handler.$n$,
    $o$Bypass the client-side MIME check, upload a .phtml payload the PHP block does not cover, execute a web shell and read the proof from the server environment.$o$,
    'hosted', 'medium', 'web', 'Web',
    180, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/filedrop:filedrop',
    'session-runtime', 'free', true
), (
    'apileak',
    'ApiLeak',
    'The API trusts any token it can parse.',
    $desc$ApiLeak is the REST backend for a small banking app. The auth middleware
accepts any token it can decode, and the reporting endpoint builds its GraphQL
query by string concatenation. Forge your way into the admin role, then make the
report leak the table it was never supposed to expose.

This lab runs as a disposable container for one session. It is rebuilt with a
fresh proof for every operator, so a flag shared from another account will not
validate.$desc$,
    $n$A fintech MVP shipped with a hand-rolled JWT check and a GraphQL report endpoint glued together the week before launch.$n$,
    $o$Forge a JWT with alg set to none, escalate your role to admin, then inject the GraphQL report query to dump the hidden flag table.$o$,
    'hosted', 'hard', 'web', 'Web',
    260, 0, current_date, false, false, '',
    'fly', 'ghcr.io/huzaifahtahirofficial/skeler-labs/apileak:apileak',
    'session-runtime', 'free', true
)
on conflict (slug) do nothing;

insert into lab_hints (lab_id, position, body)
select id, v.position, v.body
  from labs l
  join (values
    ('pixelshop', 1, 'Your cart is addressed by an id you control. Look at the order just before and after yours.'),
    ('pixelshop', 2, 'The admin API exposes a price field the storefront never sends from the checkout form.'),
    ('pixelshop', 3, 'A total of zero still completes checkout. Read the confirmation, not the cart.'),
    ('filedrop', 1, 'The MIME check runs in JavaScript. Intercept the request and change what the server sees.'),
    ('filedrop', 2, 'The server blocks .php but not every PHP-executable extension.'),
    ('filedrop', 3, 'The deployment proof is in the process environment, not on disk.'),
    ('apileak', 1, 'The token header decodes to JSON. Check whether the signature is actually required.'),
    ('apileak', 2, 'Admin routes trust the role claim inside the token you forged.'),
    ('apileak', 3, 'The report query is assembled with string concatenation. Close the string and append your own selection.')
  ) as v(lab_slug, position, body) on l.slug = v.lab_slug
on conflict (lab_id, position) do update set body = excluded.body;

-- Attach the new labs to the Web Pentester path after the existing entries.
insert into lab_path_labs (path_id, lab_id, position)
select p.id, l.id, v.position
  from (values
    ('web-pentester', 'pixelshop', 3),
    ('web-pentester', 'filedrop', 4),
    ('web-pentester', 'apileak', 5)
  ) as v(path_slug, lab_slug, position)
  join lab_paths p on p.slug = v.path_slug
  join labs l on l.slug = v.lab_slug
on conflict (path_id, lab_id) do update set position = excluded.position;
