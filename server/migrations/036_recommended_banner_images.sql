-- Skeler Labs - dashboard slider banners.
--
-- The dashboard carousel is a row of pure pictures, so each slide's image is a
-- purpose-built 1920x600 banner set from the admin portal. The original seed
-- rows pointed at square character art; swap those for the composed banners
-- only while they are untouched, so an operator's own image is never replaced.

update recommended_slides
   set image_url = '/assets/img/slides/exposed-backup.webp',
       image_alt = 'Exposed Backup banner — a backup archive left on a public host',
       updated_at = now()
 where lab_slug = 'web-exposed-backup'
   and image_url = '/assets/img/skully-holding-lab.webp';

update recommended_slides
   set image_url = '/assets/img/slides/openline.webp',
       image_alt = 'OpenLine banner — telnet maintenance access left open',
       updated_at = now()
 where lab_slug = 'openline'
   and image_url = '/assets/img/skully-infrastructure.webp';

update recommended_slides
   set image_url = '/assets/img/slides/pixelshop.webp',
       image_alt = 'PixelShop banner — chaining small findings into a takeover',
       updated_at = now()
 where lab_slug = 'pixelshop'
   and image_url = '/assets/img/skully-explorer.webp';
