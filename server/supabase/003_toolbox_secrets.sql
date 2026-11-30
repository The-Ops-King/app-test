-- Agent token (stored as a SHA-256 hash) and the Realtime channel name live in the
-- database, so rotating either doesn't need a redeploy.
alter table public.toolbox_device
  add column if not exists agent_token_hash text,
  add column if not exists realtime_channel text not null
    default 'toolbox-' || encode(extensions.gen_random_bytes(16), 'hex');
