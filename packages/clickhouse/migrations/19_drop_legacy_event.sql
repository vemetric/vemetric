-- Drop the legacy event table, replaced by event_v2 in migration 18.
-- Its data was copied by the one-time backfill; nothing reads or writes it anymore.
DROP TABLE IF EXISTS event;
