-- Skeler Labs — retire the seeded demo leaderboard.
--
-- The board now ranks real accounts from their recorded solves, so the
-- placeholder operators inserted by 002_seed must not appear on fresh
-- databases either. Applied migrations are immutable, so this migration
-- removes the rows instead of editing the seed.
--
-- The operators table is kept (empty) so the historical schema stays
-- consistent for any tooling that still references it.

delete from operators;
