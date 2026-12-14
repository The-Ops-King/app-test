-- The volume the calendar sync last set on each alarm it manages. The sync only
-- changes an alarm's volume when this rule-chosen value changes (e.g. a meeting becomes
-- back to back and its alarm goes quiet), so a volume set by hand on the phone stays.
-- Null on existing rows, so the next sync sets every calendar alarm once.
alter table public.toolbox_calendar_alarms add column if not exists volume smallint;
alter table public.toolbox_calendar_series add column if not exists volume smallint;
