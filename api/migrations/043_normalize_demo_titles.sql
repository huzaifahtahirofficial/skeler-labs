-- Skeler Labs - standardize demo lab titles.
--
-- The seeded demo entries carried the marker inside the title itself, e.g.
-- "Bone Vault ( DEMO LAB )". The catalogue now renders a DEMO pill from the
-- is_demo column, so the suffix is removed at the source to keep every title
-- in the same casing and style.

update labs
   set title = regexp_replace(title, '\s*\(\s*demo\s*lab\s*\)\s*$', '', 'i'),
       updated_at = now()
 where is_demo
   and title ~* '\(\s*demo\s*lab\s*\)\s*$';
