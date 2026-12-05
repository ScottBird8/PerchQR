-- Saved yard signs (QR Codes tab -> Yard sign -> Save sign).
-- Each row is one agent's saved design: which QR code, colors, text, logo on/off.
-- The print files themselves are drawn in the browser when downloaded, so
-- nothing is stored in Storage. Only the agent (and the owner) can see them.
-- Safe to run more than once.

create table if not exists public.yard_signs (
  id          uuid primary key default gen_random_uuid(),
  agent_id    uuid not null references public.agents(id) on delete cascade,
  label       text not null,
  qr_code_id  uuid references public.qr_codes(id) on delete set null,
  bg_color    text not null default '#7a1b10',
  text_color  text not null default '#ffffff',
  lines       text not null default 'Scan
for
Info',
  show_logo   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists yard_signs_agent_id_idx on public.yard_signs(agent_id);

alter table public.yard_signs enable row level security;

drop policy if exists "yard_signs_agent_only" on public.yard_signs;
create policy "yard_signs_agent_only"
  on public.yard_signs for all
  to authenticated
  using (public.is_agent_self(agent_id) or public.is_perchqr_owner())
  with check (public.is_agent_self(agent_id) or public.is_perchqr_owner());
