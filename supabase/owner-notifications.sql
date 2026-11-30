-- ============================================================
-- Owner notifications: "there is an update" push + Activity log
--
-- What it does
--   * Every time another agent signs up or changes something (profile, a
--     listing, homepage settings, a testimonial, a QR code), one row is added
--     to public.activity_log. The admin page's "Activity" tab reads that table.
--   * It also sends ONE generic push notification to your phone through
--     ntfy.sh ("There is an update."). No names or details leave Supabase.
--     At most one push every 15 minutes, except a new sign-up, which always
--     pushes. The Activity tab still lists every change.
--   * Your own changes (and anything done while signed in as the owner) are
--     ignored.
--
-- Run this whole file once in the Supabase SQL Editor. It is safe to re-run.
--
-- The ntfy topic is NOT in this file (it works like a password). After running
-- this, run the one-line statement in the "Set your topic" step below with your
-- own topic, in the SQL Editor only. Never save the topic in the repo.
-- ============================================================

-- Lets the database make outgoing web requests (used for the push).
create extension if not exists pg_net;

-- Private key/value settings (the ntfy topic and the last-push time). RLS is on
-- with no policies, so nobody can read it through the API; only the functions
-- below (security definer) can.
create table if not exists public.owner_settings (
  key   text primary key,
  value text not null
);
alter table public.owner_settings enable row level security;

-- One row per notable change. Only the owner can read it; nobody can write it
-- from the API (the trigger functions below write it).
create table if not exists public.activity_log (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  kind       text not null,        -- signup | account | listing | homepage | testimonial | qr
  agent_id   uuid,
  detail     text
);
create index if not exists activity_log_created_idx on public.activity_log (created_at desc);
alter table public.activity_log enable row level security;

drop policy if exists "activity_log_owner_read" on public.activity_log;
create policy "activity_log_owner_read"
  on public.activity_log for select
  to authenticated
  using (public.is_perchqr_owner());

-- ---------- Record a change and (maybe) push ----------
create or replace function public.log_activity(p_kind text, p_agent uuid, p_detail text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_owner constant uuid := '72158799-b0f4-47c9-ac2a-45ffe52db1df';
  v_topic text;
  v_token text;
  v_last  timestamptz;
  v_headers jsonb := jsonb_build_object('Content-Type', 'application/json');
begin
  -- Ignore the owner's own changes, and anything the owner does to another
  -- agent's data while signed in as the owner.
  if auth.uid() = v_owner or p_agent = v_owner then return; end if;

  insert into public.activity_log (kind, agent_id, detail) values (p_kind, p_agent, p_detail);

  select value into v_topic from public.owner_settings where key = 'ntfy_topic';
  if v_topic is null or v_topic = '' then return; end if;

  -- One push per 15 minutes (sign-ups always push).
  select value::timestamptz into v_last from public.owner_settings where key = 'ntfy_last_sent';
  if p_kind <> 'signup' and v_last is not null and v_last > now() - interval '15 minutes' then
    return;
  end if;
  insert into public.owner_settings (key, value) values ('ntfy_last_sent', now()::text)
    on conflict (key) do update set value = excluded.value;

  -- Optional ntfy access token (a free ntfy.sh account). Supabase sends from
  -- IP addresses shared with many other projects, and ntfy.sh rate-limits
  -- anonymous senders by IP (HTTP 429). Signed-in senders are limited per user.
  select value into v_token from public.owner_settings where key = 'ntfy_token';
  if v_token is not null and v_token <> '' then
    v_headers := v_headers || jsonb_build_object('Authorization', 'Bearer ' || v_token);
  end if;

  perform net.http_post(
    url     := 'https://ntfy.sh',
    body    := jsonb_build_object(
                 'topic',   v_topic,
                 'title',   'FlyerBox',
                 'message', 'There is an update. Open your admin page to see it.',
                 'click',   'https://flyerbox.net/admin'
               ),
    headers := v_headers
  );
exception when others then
  -- A notification problem must never block an agent from saving their work.
  null;
end;
$$;

-- ---------- One trigger function for every watched table ----------
create or replace function public.trg_activity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_agent   uuid;
  v_kind    text;
  v_detail  text;
  v_changed text;
  v_row     jsonb;
  -- Columns that change on their own (not an agent editing something).
  v_ignore  constant text[] := array['updated_at', 'last_activity_at', 'status_changed_at'];
begin
  v_row := to_jsonb(case when tg_op = 'DELETE' then old else new end);

  if tg_table_name = 'agents' then
    v_agent := (v_row ->> 'id')::uuid;
  else
    v_agent := (v_row ->> 'agent_id')::uuid;
  end if;

  if tg_op = 'UPDATE' then
    select string_agg(n.key, ', ' order by n.key) into v_changed
      from jsonb_each(to_jsonb(new)) n
     where n.value is distinct from (to_jsonb(old) -> n.key)
       and n.key <> all (v_ignore);
    if v_changed is null then return null; end if;   -- nothing an agent changed
  end if;

  if tg_table_name = 'agents' then
    if tg_op = 'INSERT' then
      v_kind := 'signup';  v_detail := 'New agent signed up';
    else
      v_kind := 'account'; v_detail := 'Changed their account: ' || v_changed;
    end if;
  elsif tg_table_name = 'properties' then
    v_kind := 'listing';
    v_detail := case tg_op when 'INSERT' then 'Added listing: ' when 'UPDATE' then 'Edited listing: ' else 'Deleted listing: ' end
                || coalesce(v_row ->> 'addr', '(no address)');
  elsif tg_table_name = 'agent_settings' then
    v_kind := 'homepage';
    v_detail := case tg_op when 'INSERT' then 'Set up homepage settings' else 'Changed homepage settings: ' || v_changed end;
  elsif tg_table_name = 'testimonials' then
    v_kind := 'testimonial';
    v_detail := case tg_op when 'INSERT' then 'Added a testimonial' when 'UPDATE' then 'Edited a testimonial' else 'Removed a testimonial' end;
  elsif tg_table_name = 'qr_codes' then
    v_kind := 'qr';
    v_detail := case tg_op when 'INSERT' then 'Added a QR code' when 'UPDATE' then 'Edited a QR code' else 'Deleted a QR code' end;
  else
    return null;
  end if;

  perform public.log_activity(v_kind, v_agent, v_detail);
  return null;
end;
$$;

drop trigger if exists agents_activity         on public.agents;
create trigger agents_activity
  after insert or update on public.agents
  for each row execute function public.trg_activity();

drop trigger if exists properties_activity     on public.properties;
create trigger properties_activity
  after insert or update or delete on public.properties
  for each row execute function public.trg_activity();

drop trigger if exists agent_settings_activity on public.agent_settings;
create trigger agent_settings_activity
  after insert or update on public.agent_settings
  for each row execute function public.trg_activity();

drop trigger if exists testimonials_activity   on public.testimonials;
create trigger testimonials_activity
  after insert or update or delete on public.testimonials
  for each row execute function public.trg_activity();

drop trigger if exists qr_codes_activity       on public.qr_codes;
create trigger qr_codes_activity
  after insert or update or delete on public.qr_codes
  for each row execute function public.trg_activity();

-- ---------- Set your topic (run separately, with YOUR topic) ----------
-- insert into public.owner_settings (key, value) values ('ntfy_topic', 'PASTE-YOUR-TOPIC-HERE')
--   on conflict (key) do update set value = excluded.value;
--
-- ---------- If pushes fail with HTTP 429 (ntfy rate limit) ----------
-- Make a free account at ntfy.sh, create an access token (Account -> Access
-- tokens), then run this in the SQL Editor only (never save it in the repo):
-- insert into public.owner_settings (key, value) values ('ntfy_token', 'PASTE-YOUR-TOKEN-HERE')
--   on conflict (key) do update set value = excluded.value;
-- Also subscribe to your topic while logged in to that account in the ntfy app.
--
-- ---------- Check the last push result ----------
-- select status_code, error_msg, created from net._http_response order by id desc limit 3;
--
-- ---------- Test it (sends one push and adds one test row) ----------
-- select public.log_activity('signup', gen_random_uuid(), 'Test notification');
