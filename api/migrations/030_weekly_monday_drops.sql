-- Skeler Labs - weekly Monday drops.
--
-- Free accounts no longer receive a lab a fixed seven days after subscribers.
-- The unlock is snapped to the next Monday drop in the access logic, so the
-- Pro plan copy must stop promising a fixed lead time.

update plans
   set features = array_replace(
           features,
           'New labs on drop day, seven days before free accounts',
           'New labs on drop day — free accounts wait for the Monday drop'
       ),
       updated_at = now()
 where slug = 'pro';
