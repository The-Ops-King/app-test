-- Calendar sync: the server puts an alarm on the phone 10 minutes before every
-- meeting with other people on the owner's Google calendars (read through Composio).

-- Alarms the sync owns are marked so agents and the app can tell them apart.
alter table public.toolbox_alarms drop constraint if exists toolbox_alarms_source_check;
alter table public.toolbox_alarms
  add constraint toolbox_alarms_source_check check (source in ('agent', 'phone', 'calendar'));

-- One row per Google account to watch. Rows are data, added by hand (not in this file).
create table if not exists public.toolbox_calendars (
  id text primary key check (id ~ '^[a-z0-9_-]{1,32}$'),
  label text not null,                 -- shown in the alarm: "Cal (<label>): <title>"
  email text not null unique,          -- the account's primary calendar id
  priority smallint not null default 100, -- lower wins when a meeting is on several calendars
  enabled boolean not null default true,
  composio_account_id text,            -- found automatically by matching email
  composio_user_id text,
  channel_id text unique,              -- Google push channel for this calendar
  channel_resource_id text,
  channel_token_hash text,             -- SHA-256 of the token Google echoes back
  channel_expires_at timestamptz,
  last_synced_at timestamptz,
  last_error text
);

-- Which alarm belongs to which meeting. event_key = iCalUID|original start, so the
-- same meeting on two calendars maps to one alarm and a moved instance keeps its key.
-- alarm_id becomes null when the owner deletes the alarm on the phone; the sync then
-- leaves it deleted unless the meeting moves.
create table if not exists public.toolbox_calendar_alarms (
  event_key text primary key,
  calendar_id text not null references public.toolbox_calendars (id) on delete cascade,
  alarm_id uuid references public.toolbox_alarms (id) on delete set null,
  label text not null,
  starts_at timestamptz not null,
  fire_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists toolbox_calendar_alarms_alarm on public.toolbox_calendar_alarms (alarm_id);

-- A short lease so overlapping notifications never run two syncs at once. A
-- notification that arrives during a sync sets dirty, and the running sync goes again.
create table if not exists public.toolbox_calendar_state (
  id smallint primary key default 1 check (id = 1),
  lease_until timestamptz,
  dirty boolean not null default false,
  last_run_at timestamptz,
  last_result jsonb
);
insert into public.toolbox_calendar_state (id) values (1) on conflict (id) do nothing;

drop trigger if exists toolbox_calendar_alarms_touch on public.toolbox_calendar_alarms;
create trigger toolbox_calendar_alarms_touch before update on public.toolbox_calendar_alarms
  for each row execute function public.toolbox_touch_updated_at();

alter table public.toolbox_calendars enable row level security;
alter table public.toolbox_calendar_alarms enable row level security;
alter table public.toolbox_calendar_state enable row level security;

revoke all on public.toolbox_calendars, public.toolbox_calendar_alarms, public.toolbox_calendar_state
  from anon, authenticated;
