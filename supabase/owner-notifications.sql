-- ============================================================
-- Owner notifications: "there is an update" push + Activity log
--
-- What it does
--   * Every time another agent signs up or changes something (profile, a
--     listing, homepage settings, a testimonial, a QR code), one row is added
--     to public.activity_log. The admin page's "Activity" tab reads that table.
--   * It also sends ONE generic message to your phone through a Telegram bot
--     ("There is an update."). No names or details leave Supabase.
--     At most one message every 15 minutes, except a new sign-up, which always
--     sends. The Activity tab still lists every change.
--   * Your own changes (and anything done while signed in as the owner) are
--     ignored.
--
-- (ntfy.sh was tried first and refuses requests from Supabase's shared IP
--  addresses with HTTP 429, so this uses Telegram instead.)
--
-- Run this whole file once in the Supabase SQL Editor. It is safe to re-run.
--
-- The Telegram bot token and chat id are NOT in this file (the token works
-- like a password). After running this, run the statements in the "Save your
-- Telegram details" step at the bottom with your own values, in the SQL Editor
-- only. Never save them in the repo.
-- ============================================================

-- Lets the database make outgoing web requests (used for the push).
create extension if not exists pg_net;

-- Private key/value settings (Telegram bot token + chat id, last-send time). RLS is on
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
  v_token text;
  v_chat  text;
  v_last  timestamptz;
begin
  -- Ignore the owner's own changes, and anything the owner does to another
  -- agent's data while signed in as the owner.
  if auth.uid() = v_owner or p_agent = v_owner then return; end if;

  insert into public.activity_log (kind, agent_id, detail) values (p_kind, p_agent, p_detail);

  select value into v_token from public.owner_settings where key = 'telegram_token';
  select value into v_chat  from public.owner_settings where key = 'telegram_chat_id';
  if v_token is null or v_token = '' or v_chat is null or v_chat = '' then return; end if;

  -- One message per 15 minutes (sign-ups always send).
  select value::timestamptz into v_last from public.owner_settings where key = 'notify_last_sent';
  if p_kind <> 'signup' and v_last is not null and v_last > now() - interval '15 minutes' then
    return;
  end if;
  insert into public.owner_settings (key, value) values ('notify_last_sent', now()::text)
    on conflict (key) do update set value = excluded.value;

  perform net.http_post(
    url     := 'https://api.telegram.org/bot' || v_token || '/sendMessage',
    body    := jsonb_build_object(
                 'chat_id', v_chat,
                 'text',    'FlyerBox: there is an update. Open flyerbox.net/admin to see it.',
                 'disable_web_page_preview', true
               ),
    headers := jsonb_build_object('Content-Type', 'application/json')
  );
exception when others then
  -- A notification problem must never block an agent from saving their work.
  null;
end;
$$;

-- ---------- Turn a change into plain English ----------
-- Column name -> the words an agent sees on screen.
create or replace function public.activity_label(p_col text)
returns text
language sql immutable
as $$
  select coalesce(
    (jsonb_build_object(
       'display_name','Name', 'brokerage_name','Brokerage', 'phone','Phone', 'email','Email',
       'headshot_url','Headshot', 'logo_url','Logo', 'license_number','License number',
       'address_line','Office address', 'google_url','Google link', 'facebook_url','Facebook link',
       'brand_color','Website color', 'slug','Web address', 'mls_name','MLS',
       'instagram_url','Instagram link', 'youtube_url','YouTube link', 'tiktok_url','TikTok link'
     ) || jsonb_build_object(
       'addr','Address', 'city','City', 'price','Price', 'orig_price','Original price', 'status','Status',
       'type','Property type', 'listing_kind','For sale or rent', 'mls','MLS number', 'elev','Elevation',
       'beds','Beds', 'baths','Baths', 'sqft','Square feet', 'lot','Lot size', 'subdivision','Subdivision',
       'year_built','Year built', 'listed','Date listed', 'blurb','Short summary',
       'public_remarks','Description', 'rooms','Rooms', 'lat','Map latitude', 'lng','Map longitude',
       'matterport_url','3D tour link', 'testimonial','Listing testimonial',
       'testimonial_name','Testimonial name', 'hero_photo_url','Main photo', 'video_url','Video'
     ) || jsonb_build_object(
       'home_video_url','Homepage video', 'about_eyebrow','About section small title',
       'about_heading','About section heading', 'about_description','About section text',
       'card_about','Card "about" text', 'card_highlights','Card highlights', 'card_video_url','Card video',
       'client_name','Client name', 'quote','Quote', 'property_id','Linked listing',
       'label','QR code name', 'url','Sends scans to', 'image_url','QR picture'
     )) ->> p_col,
    initcap(replace(p_col, '_', ' ')));
$$;

-- A stored value as readable text. Empty things all read as "(blank)".
create or replace function public.activity_text(p_val jsonb)
returns text
language plpgsql immutable
as $$
declare
  v text;
begin
  if p_val is null or jsonb_typeof(p_val) = 'null' then return '(blank)'; end if;
  if jsonb_typeof(p_val) = 'string' then
    v := p_val #>> '{}';
  elsif jsonb_typeof(p_val) = 'boolean' then
    v := case when p_val = 'true'::jsonb then 'yes' else 'no' end;
  elsif jsonb_typeof(p_val) = 'array' then
    select string_agg(e, ', ') into v from jsonb_array_elements_text(p_val) as a(e);
  else
    v := p_val::text;
  end if;
  if v is null or btrim(v) = '' then return '(blank)'; end if;
  if length(v) > 2000 then v := left(v, 2000) || '... (cut off)'; end if;
  return v;
end;
$$;

-- One bullet for one field: "Price: $450,000 → $435,000". Null = nothing to report.
create or replace function public.activity_line(p_col text, p_old jsonb, p_new jsonb)
returns text
language plpgsql immutable
as $$
declare
  v_name  text := public.activity_label(p_col);
  v_old   text := public.activity_text(p_old);
  v_new   text := public.activity_text(p_new);
  v_added int;
  v_gone  int;
  v_out   text;
begin
  if v_old = v_new then return null; end if;

  -- Photo gallery: count what came and went.
  if p_col = 'gallery_photo_urls' then
    p_old := case when jsonb_typeof(p_old) = 'array' then p_old else '[]'::jsonb end;
    p_new := case when jsonb_typeof(p_new) = 'array' then p_new else '[]'::jsonb end;
    select count(*) into v_added from jsonb_array_elements_text(p_new) as a(e)
     where a.e not in (select jsonb_array_elements_text(p_old));
    select count(*) into v_gone from jsonb_array_elements_text(p_old) as a(e)
     where a.e not in (select jsonb_array_elements_text(p_new));
    if v_added = 0 and v_gone = 0 then return '• Photos: order changed'; end if;
    return format('• Photos: %s added, %s removed (now %s)', v_added, v_gone, jsonb_array_length(p_new));
  end if;

  -- The details list is pairs of [label, value]: report the pairs that differ.
  if p_col = 'facts' then
    select string_agg(format('• %s: %s → %s', k, coalesce(nullif(o.v, ''), '(blank)'),
                             coalesce(nullif(n.v, ''), '(blank)')), E'\n' order by k)
      into v_out
      from (select e ->> 0 as k, e ->> 1 as v from jsonb_array_elements(
              case when jsonb_typeof(p_old) = 'array' then p_old else '[]'::jsonb end) as a(e)) o
      full join
           (select e ->> 0 as k, e ->> 1 as v from jsonb_array_elements(
              case when jsonb_typeof(p_new) = 'array' then p_new else '[]'::jsonb end) as a(e)) n
      using (k)
     where coalesce(o.v, '') <> coalesce(n.v, '');
    return coalesce(v_out, '• Details list: order changed');
  end if;

  -- Uploaded files: their web addresses mean nothing to a person.
  if v_old like '%/storage/v1/object/%' or v_new like '%/storage/v1/object/%' then
    return format('• %s: %s', v_name,
      case when v_old = '(blank)' then 'added' when v_new = '(blank)' then 'removed' else 'replaced' end);
  end if;

  if length(v_old) > 70 or length(v_new) > 70 or position(E'\n' in v_old || v_new) > 0 then
    return format(E'• %s\n   Was: %s\n   Now: %s', v_name, v_old, v_new);
  end if;
  return format('• %s: %s → %s', v_name, v_old, v_new);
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
  v_lines   text;
  v_row     jsonb;
  v_old     jsonb := '{}'::jsonb;
  v_new     jsonb := '{}'::jsonb;
  -- Columns that change on their own (not an agent editing something).
  v_ignore  constant text[] := array['id', 'agent_id', 'created_at', 'updated_at', 'last_activity_at',
                                     'status_changed_at', 'full_addr', 'quote_length', 'mls_modified_at'];
begin
  if tg_op <> 'INSERT' then v_old := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then v_new := to_jsonb(new); end if;
  v_row := case when tg_op = 'DELETE' then v_old else v_new end;

  v_agent := (v_row ->> (case when tg_table_name = 'agents' then 'id' else 'agent_id' end))::uuid;
  v_kind := case tg_table_name
              when 'agents' then case when tg_op = 'INSERT' then 'signup' else 'account' end
              when 'properties' then 'listing'
              when 'agent_settings' then 'homepage'
              when 'testimonials' then 'testimonial'
              when 'qr_codes' then 'qr'
            end;
  if v_kind is null then return null; end if;

  -- A problem while writing the description must never block the agent's save.
  begin
    if tg_op = 'UPDATE' then
      select string_agg(l.line, E'\n' order by l.key) into v_lines
        from (select k.key, public.activity_line(k.key, v_old -> k.key, v_new -> k.key) as line
                from jsonb_object_keys(v_new) as k(key)
               where k.key <> all (v_ignore)) l
       where l.line is not null;
      if v_lines is null then return null; end if;   -- nothing an agent changed
    end if;

    if tg_table_name = 'agents' then
      v_detail := case tg_op when 'INSERT' then 'New agent signed up' else 'Changed their account' end;
    elsif tg_table_name = 'properties' then
      v_detail := case tg_op when 'INSERT' then 'Added listing: ' when 'UPDATE' then 'Edited listing: ' else 'Deleted listing: ' end
                  || concat_ws(', ', coalesce(v_row ->> 'addr', '(no address)'), nullif(v_row ->> 'city', ''));
      if tg_op = 'INSERT' then
        v_lines := concat_ws(E'\n', '• Price: ' || nullif(v_row ->> 'price', ''), '• Status: ' || (v_row ->> 'status'),
                             '• MLS number: ' || nullif(v_row ->> 'mls', ''));
      end if;
    elsif tg_table_name = 'agent_settings' then
      v_detail := case tg_op when 'INSERT' then 'Set up homepage settings' else 'Changed homepage settings' end;
      if tg_op = 'INSERT' then
        select string_agg(public.activity_line(k.key, null, v_new -> k.key), E'\n' order by k.key) into v_lines
          from jsonb_object_keys(v_new) as k(key)
         where k.key <> all (v_ignore);
      end if;
    elsif tg_table_name = 'testimonials' then
      v_detail := case tg_op when 'INSERT' then 'Added a testimonial from ' when 'UPDATE' then 'Edited a testimonial from ' else 'Removed a testimonial from ' end
                  || coalesce(v_row ->> 'client_name', '(no name)');
      if tg_op <> 'UPDATE' then v_lines := '“' || public.activity_text(v_row -> 'quote') || '”'; end if;
    elsif tg_table_name = 'qr_codes' then
      v_detail := case tg_op when 'INSERT' then 'Added a QR code: ' when 'UPDATE' then 'Edited a QR code: ' else 'Deleted a QR code: ' end
                  || coalesce(v_row ->> 'label', '(no name)');
      if tg_op <> 'UPDATE' then v_lines := '• Sends scans to: ' || public.activity_text(v_row -> 'url'); end if;
    end if;

    v_detail := concat_ws(E'\n', v_detail, nullif(v_lines, ''));
  exception when others then
    v_detail := 'Made a change (the details could not be read)';
  end;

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

-- ---------- Clean up the abandoned ntfy settings ----------
delete from public.owner_settings where key in ('ntfy_topic', 'ntfy_token', 'ntfy_last_sent');

-- ---------- Save your Telegram details (run separately, with YOUR values) ----------
-- insert into public.owner_settings (key, value) values ('telegram_token', 'PASTE-BOT-TOKEN-HERE')
--   on conflict (key) do update set value = excluded.value;
-- insert into public.owner_settings (key, value) values ('telegram_chat_id', 'PASTE-CHAT-ID-HERE')
--   on conflict (key) do update set value = excluded.value;
--
-- ---------- Check the last send result (200 = Telegram accepted it) ----------
-- select id, status_code, left(content, 200) as said, created from net._http_response order by id desc limit 3;
--
-- ---------- Test it (sends one message and adds one test row) ----------
-- select public.log_activity('signup', gen_random_uuid(), 'Test notification');
