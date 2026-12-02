-- Rentals: each listing is either for sale (default) or for rent ("lease").
-- Rentals show under their own "Rentals" heading on the agent's home page,
-- with the price as monthly rent and "Rented" instead of "Sold".
-- Safe to run more than once.
alter table public.properties
  add column if not exists listing_kind text not null default 'sale';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'properties_listing_kind_check') then
    alter table public.properties
      add constraint properties_listing_kind_check check (listing_kind in ('sale', 'lease'));
  end if;
end $$;
