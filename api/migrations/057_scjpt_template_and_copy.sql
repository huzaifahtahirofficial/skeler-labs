-- Skeler Labs - SCJPT concise instructions and CJCA SysRaptor template name.
--
-- The exam brief and machine descriptions stay short; detailed scope and
-- report structure live inside the template and the labs themselves.

update exams
   set description = $exam$This practical certification runs as a two-phase engagement on one timer: a five-host gray-box penetration test (WEB01, NIX01, NIX02, WIN01 and WIN02) followed by alert triage in an Elastic-style SIEM console.

Deliver the written report in the CJCA SysRaptor Template.$exam$,
       report_template_name = 'CJCA SysRaptor Template',
       report_sections = '[]'::jsonb,
       updated_at = now()
 where slug = 'skeler-certified-junior-penetration-tester';

update exam_machines
   set description = 'Five-host internal segment: WEB01, NIX01, NIX02, WIN01 and WIN02.',
       updated_at = now()
 where exam_id = (select id from exams where slug = 'skeler-certified-junior-penetration-tester')
   and lab_slug = 'scjpt-range';

update exam_machines
   set description = 'Elastic-style SOC console. Triage the alert queue and submit the closure proof.',
       updated_at = now()
 where exam_id = (select id from exams where slug = 'skeler-certified-junior-penetration-tester')
   and lab_slug = 'scjpt-siem';
