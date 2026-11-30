-- Phone pairing: a one-time code (from a link the owner taps) is exchanged for a
-- device token. Only SHA-256 hashes are stored.
alter table public.toolbox_device
  add column if not exists device_token_hash text,
  add column if not exists pair_code_hash text,
  add column if not exists pair_code_expires_at timestamptz;

insert into public.toolbox_device (id) values (1) on conflict (id) do nothing;
