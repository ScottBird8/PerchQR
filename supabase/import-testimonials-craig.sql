-- Adds Craig Corry's two public client reviews (shown on his USDAProperties.com agent
-- page, both 5 stars, buyers, 2023) as testimonials in his FlyerBox account
-- (agent id ce708675-d07b-42a6-831a-ebb4a8c955b2). Names are as shown there.
-- Safe to run twice: a review already there (same name and start of text) is skipped.
-- Paste into the Supabase SQL Editor (FlyerBox project) and Run.

insert into public.testimonials (agent_id, client_name, quote)
select 'ce708675-d07b-42a6-831a-ebb4a8c955b2', v.name, v.quote
from (values
  ('Sunni Ellington', $q$Craig is wonderful to work with. He is very patient and is dedicated to finding the right home for you. He is very professional, always easy to work with and very knowledgeable about all different kinds of homes. My experience with Craig has been nothing but positive. I wouldn't hesitate to utilize his services again for any real estate need!$q$),
  ('Adam', $q$5 Stars. Fantastic agent.$q$)
) as v(name, quote)
where not exists (
  select 1 from public.testimonials t
  where t.agent_id = 'ce708675-d07b-42a6-831a-ebb4a8c955b2'
    and t.client_name = v.name
    and left(t.quote, 40) = left(v.quote, 40)
);

select client_name, left(quote, 60) as quote from public.testimonials
where agent_id = 'ce708675-d07b-42a6-831a-ebb4a8c955b2' order by created_at;
