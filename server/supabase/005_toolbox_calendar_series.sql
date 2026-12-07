-- Recurring meetings become one repeating alarm per series instead of one alarm
-- per occurrence.

-- Dates (phone-local) on which a repeating alarm doesn't ring. Two lists so neither
-- side overwrites the other: skip_dates belongs to the owner ("just this once"),
-- calendar_skip_dates to the calendar sync (a cancelled or moved occurrence).
alter table public.toolbox_alarms
  add column if not exists skip_dates date[] not null default '{}',
  add column if not exists calendar_skip_dates date[] not null default '{}';

-- One row per recurring meeting the sync turned into a repeating alarm. If the owner
-- deletes that alarm (alarm_id becomes null) or switches it off, the row stays as a
-- memory that the series is muted, so the sync neither recreates it nor makes one-time
-- alarms for its moved occurrences.
create table if not exists public.toolbox_calendar_series (
  series_key text primary key,          -- the series' iCalUID
  calendar_id text not null references public.toolbox_calendars (id) on delete cascade,
  alarm_id uuid references public.toolbox_alarms (id) on delete set null,
  label text not null,
  time_of_day text not null,
  days smallint[] not null,
  calendar_skip_dates date[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists toolbox_calendar_series_alarm on public.toolbox_calendar_series (alarm_id);

drop trigger if exists toolbox_calendar_series_touch on public.toolbox_calendar_series;
create trigger toolbox_calendar_series_touch before update on public.toolbox_calendar_series
  for each row execute function public.toolbox_touch_updated_at();

alter table public.toolbox_calendar_series enable row level security;
revoke all on public.toolbox_calendar_series from anon, authenticated;
