-- Toolbox alarm backend. Lives in the "logic" Supabase project, isolated by the
-- toolbox_ prefix. RLS is on with no policies, so only the server key can touch it.

create table if not exists public.toolbox_sounds (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  storage_path text not null unique,
  content_type text not null,
  size_bytes integer not null check (size_bytes > 0),
  created_at timestamptz not null default now()
);

create table if not exists public.toolbox_alarms (
  id uuid primary key default gen_random_uuid(),
  label text not null default '',
  kind text not null check (kind in ('once', 'repeat')),
  -- once: an exact instant. repeat: wall-clock time in the phone's timezone.
  fire_at timestamptz,
  time_of_day text check (time_of_day ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  days smallint[] not null default '{}', -- ISO weekdays, 1 = Monday ... 7 = Sunday
  enabled boolean not null default true,
  sound_id uuid references public.toolbox_sounds (id) on delete set null,
  volume smallint not null default 80 check (volume between 0 and 100),
  ramp_seconds integer not null default 0 check (ramp_seconds between 0 and 600),
  vibrate boolean not null default true,
  snooze_minutes smallint not null default 9 check (snooze_minutes between 1 and 60),
  source text not null default 'agent' check (source in ('agent', 'phone')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint toolbox_alarms_shape check (
    (kind = 'once' and fire_at is not null and time_of_day is null)
    or (kind = 'repeat' and fire_at is null and time_of_day is not null
        and cardinality(days) > 0 and days <@ array[1, 2, 3, 4, 5, 6, 7]::smallint[])
  )
);

-- Ring / stop requests. Kept briefly so a phone that reconnects can catch up.
create table if not exists public.toolbox_commands (
  id bigint generated always as identity primary key,
  type text not null check (type in ('ring', 'stop')),
  payload jsonb not null default '{}',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

-- What the phone last reported, so the agent knows its timezone.
create table if not exists public.toolbox_device (
  id smallint primary key default 1 check (id = 1),
  timezone text,
  app_version text,
  last_seen_at timestamptz
);

create or replace function public.toolbox_touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists toolbox_alarms_touch on public.toolbox_alarms;
create trigger toolbox_alarms_touch before update on public.toolbox_alarms
  for each row execute function public.toolbox_touch_updated_at();

alter table public.toolbox_sounds enable row level security;
alter table public.toolbox_alarms enable row level security;
alter table public.toolbox_commands enable row level security;
alter table public.toolbox_device enable row level security;

revoke all on public.toolbox_sounds, public.toolbox_alarms, public.toolbox_commands, public.toolbox_device
  from anon, authenticated;
