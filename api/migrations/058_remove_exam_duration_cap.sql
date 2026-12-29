-- Drop the 720-minute ceiling on exam duration. Duration still has a 15-minute
-- floor, but exams may run as long as needed.
alter table exams drop constraint if exists exams_duration_minutes_check;
alter table exams add constraint exams_duration_minutes_check check (duration_minutes >= 15);
