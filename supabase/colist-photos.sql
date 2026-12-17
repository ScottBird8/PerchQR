-- ============================================================
-- Co-listing photos
--
-- The MLS often refuses a co-listing agent the listing photos. When two
-- agents who have both connected their MLS have the same property (same
-- MLS number AND street address), a copy with no photos now borrows the
-- photos from the copy that has them.
--   * Only empty listings are filled. Existing photos are never replaced.
--   * Photos an agent removes on their own listing are not put straight back.
--
-- Run once in the Supabase SQL Editor. Safe to re-run.
-- ============================================================

-- "Same property" test: MLS number + street address, ignoring punctuation.
create or replace function public.colist_key(p_mls text, p_addr text)
returns text
language sql immutable
as $$
  select case
    when regexp_replace(coalesce(p_mls, ''), '[^A-Za-z0-9]', '', 'g') = ''
      or regexp_replace(coalesce(p_addr, ''), '[^A-Za-z0-9]', '', 'g') = '' then null
    else lower(regexp_replace(p_mls, '[^A-Za-z0-9]', '', 'g') || '|' ||
               regexp_replace(p_addr, '[^A-Za-z0-9]', '', 'g'))
  end;
$$;

-- A listing being saved with no photos takes them from the other agent's copy.
create or replace function public.colist_fill_photos()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hero    text;
  v_gallery text[];
begin
  if coalesce(new.hero_photo_url, '') <> '' or coalesce(cardinality(new.gallery_photo_urls), 0) > 0 then
    return new;
  end if;
  -- It had photos a moment ago: the agent removed them on purpose.
  if tg_op = 'UPDATE' then
    if coalesce(old.hero_photo_url, '') <> '' or coalesce(cardinality(old.gallery_photo_urls), 0) > 0 then
      return new;
    end if;
  end if;
  if not exists (select 1 from mls_credentials c where c.agent_id = new.agent_id) then
    return new;
  end if;

  select p.hero_photo_url, p.gallery_photo_urls into v_hero, v_gallery
    from properties p
   where p.agent_id <> new.agent_id
     and colist_key(p.mls, p.addr) = colist_key(new.mls, new.addr)
     and exists (select 1 from mls_credentials c where c.agent_id = p.agent_id)
     and (coalesce(p.hero_photo_url, '') <> '' or coalesce(cardinality(p.gallery_photo_urls), 0) > 0)
   order by coalesce(cardinality(p.gallery_photo_urls), 0) desc
   limit 1;

  if found then
    new.hero_photo_url := v_hero;
    new.gallery_photo_urls := coalesce(v_gallery, '{}');
  end if;
  return new;
exception when others then
  return new;   -- never block a save
end;
$$;

-- When photos arrive on one copy, re-save the empty copies so they fill too.
create or replace function public.colist_share_photos()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(new.hero_photo_url, '') = '' and coalesce(cardinality(new.gallery_photo_urls), 0) = 0 then
    return null;
  end if;
  update properties p
     set mls = p.mls
   where p.agent_id <> new.agent_id
     and colist_key(p.mls, p.addr) = colist_key(new.mls, new.addr)
     and coalesce(p.hero_photo_url, '') = ''
     and coalesce(cardinality(p.gallery_photo_urls), 0) = 0;
  return null;
exception when others then
  return null;
end;
$$;

drop trigger if exists properties_colist_fill on public.properties;
create trigger properties_colist_fill
  before insert or update on public.properties
  for each row execute function public.colist_fill_photos();

drop trigger if exists properties_colist_share on public.properties;
create trigger properties_colist_share
  after insert or update on public.properties
  for each row execute function public.colist_share_photos();

-- Fill the listings that are empty today.
update public.properties
   set mls = mls
 where coalesce(hero_photo_url, '') = ''
   and coalesce(cardinality(gallery_photo_urls), 0) = 0;

-- Result: Kendall's and Jefferson's listings with their photo counts.
select a.display_name as agent, p.addr as address,
       coalesce(cardinality(p.gallery_photo_urls), 0)
         + case when coalesce(p.hero_photo_url, '') <> '' then 1 else 0 end as photos
  from public.properties p
  join public.agents a on a.id = p.agent_id
 where a.slug in ('kendall', 'jefferson-clements')
 order by p.addr, a.display_name;
