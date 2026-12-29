-- Skeler Labs - publish Lightsaber in Advance Labs.
--
-- Lightsaber was parked hidden in 046 while its ttyd terminal was replaced by
-- the browser printer/feed console. The console is live now (tokenless, no
-- ttyd), so the lab joins the Advance Labs roster as an active Advance machine.

update labs
   set category = 'Advance Labs',
       is_active = true,
       runtime_token_required = false,
       updated_at = now()
 where slug = 'lightsaber';
