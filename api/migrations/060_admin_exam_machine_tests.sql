-- Admin-only test launches let an operator boot any exam machine without a
-- candidate enrollment. They are ordinary lab_sessions rows with
-- exam_enrollment_id null and exam_machine_id set, so the per-account live
-- session index must ignore them and each machine gets one live test slot.

drop index if exists lab_sessions_one_live_per_user_idx;
create unique index if not exists lab_sessions_one_live_per_user_idx
    on lab_sessions (user_id)
 where status in ('queued', 'starting', 'running')
   and exam_enrollment_id is null
   and exam_machine_id is null;

create unique index if not exists lab_sessions_one_live_per_admin_machine_idx
    on lab_sessions (exam_machine_id)
 where status in ('queued', 'starting', 'running')
   and exam_enrollment_id is null
   and exam_machine_id is not null;
