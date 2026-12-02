-- Automatic MLS updates on login: remembers when each imported listing was
-- last changed in the MLS, so the dashboard only re-pulls listings that have
-- changed since (see syncMlsListings step 1b in site/app.html).
-- Safe to run more than once.
alter table public.properties add column if not exists mls_modified_at timestamptz;
