-- Instagram, YouTube and TikTok links on the agent profile.
-- Run once in the Supabase SQL Editor. Safe to re-run.
alter table public.agents add column if not exists instagram_url text;
alter table public.agents add column if not exists youtube_url text;
alter table public.agents add column if not exists tiktok_url text;

-- Plain names for these links in the Activity log.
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
