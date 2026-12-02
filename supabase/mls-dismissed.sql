-- Remembers MLS listings an agent deleted from FlyerBox, so the automatic MLS
-- import (syncMlsListings in site/app.html) doesn't bring them back at the
-- next login. One row per agent + MLS number (letters/digits only, lowercase).
-- Run once in the Supabase SQL Editor. Safe to re-run.

create table if not exists public.mls_dismissed (
  agent_id   uuid not null references public.agents(id) on delete cascade,
  mls_norm   text not null,
  created_at timestamptz not null default now(),
  primary key (agent_id, mls_norm)
);

alter table public.mls_dismissed enable row level security;

drop policy if exists "mls_dismissed_own" on public.mls_dismissed;
create policy "mls_dismissed_own"
  on public.mls_dismissed for all
  to authenticated
  using (agent_id = auth.uid() or public.is_perchqr_owner())
  with check (agent_id = auth.uid() or public.is_perchqr_owner());
