-- Anti-scraping: visitors can no longer read the whole listings table.
--
-- Before: anyone could download every agent's listings in one request
-- (the "properties_public_read" rule allowed reading all rows).
-- After: public pages read listings only through three narrow functions,
-- each limited to ONE agent (or one listing), the same data the public
-- pages already show:
--   public_listings_for_agent(agent) - that agent's current (not Sold) listings
--   public_listing(agent, id)        - one listing of that agent (any status)
--   public_listing_points(agent)     - that agent's listing locations (QR codes)
-- Agents (their own listings) and the owner keep full access through the
-- existing "properties_agent_write" rule. The MLS sync Edge Function uses
-- the service role and is unaffected.
--
-- Run AFTER the matching website update is live. Safe to run more than once.

create or replace function public.public_listings_for_agent(p_agent uuid)
returns setof public.properties
language sql stable security definer set search_path = public
as $$
  select * from public.properties
  where agent_id = p_agent and status <> 'Sold'
  order by created_at;
$$;

create or replace function public.public_listing(p_agent uuid, p_id text)
returns setof public.properties
language sql stable security definer set search_path = public
as $$
  select * from public.properties
  where agent_id = p_agent and id = p_id
  limit 1;
$$;

create or replace function public.public_listing_points(p_agent uuid)
returns table (id text, lat numeric, lng numeric)
language sql stable security definer set search_path = public
as $$
  select p.id, p.lat, p.lng from public.properties p
  where p.agent_id = p_agent and p.lat is not null and p.lng is not null;
$$;

revoke all on function public.public_listings_for_agent(uuid) from public;
revoke all on function public.public_listing(uuid, text) from public;
revoke all on function public.public_listing_points(uuid) from public;
grant execute on function public.public_listings_for_agent(uuid) to anon, authenticated;
grant execute on function public.public_listing(uuid, text) to anon, authenticated;
grant execute on function public.public_listing_points(uuid) to anon, authenticated;

-- The lock itself: no more "anyone can read every listing" rule.
drop policy if exists "properties_public_read" on public.properties;
