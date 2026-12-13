-- =====================================================================
-- Migration 002: people  (run ONCE on your EXISTING database)
-- Supabase Dashboard -> SQL Editor -> New query -> paste -> Run
--
-- Run this BEFORE you publish the new version of the app.
-- (The old app keeps working after this runs, so the order is safe.)
--
-- 1) Edit the two rows in the "insert into public.people" block below:
--      name  = how the person should appear in the app
--      email = the email that person LOGS IN with
--    Existing expenses are assigned to a person by matching the email of
--    whoever added them. Anything that doesn't match stays "Unassigned"
--    (you can fix those one by one with Edit in the app).
-- =====================================================================

-- ---------- People ----------
create table if not exists public.people (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(btrim(name)) between 1 and 40),
  email      text,                       -- used to pre-select "you" in the Add form
  created_at timestamptz not null default now()
);
create unique index if not exists people_name_ci on public.people (lower(btrim(name)));
create unique index if not exists people_email_ci on public.people (lower(email)) where email is not null;

alter table public.people enable row level security;
drop policy if exists people_select on public.people;
create policy people_select on public.people
  for select to authenticated using (public.is_member());
-- No insert/update/delete policy on purpose: people are managed here in SQL.

-- !!! CHANGE THESE to the two real people !!!
insert into public.people (name, email) values
    ('Ranjan', 'paulranjan694@gmail.com'),
  ('Mahi', 'malikmousumi11@gmail.com')
on conflict do nothing;

-- ---------- Who spent it ----------
alter table public.expenses
  add column if not exists person_id uuid references public.people(id);
create index if not exists expenses_person_idx on public.expenses (person_id);

-- Assign existing entries to the person whose email added them
update public.expenses e
   set person_id = p.id
  from public.people p
 where e.person_id is null
   and p.email is not null
   and lower(p.email) = lower(e.added_by);

-- ---------- Permissions (also fixes the 403 "permission denied" errors) ----------
revoke all on public.people from anon;
grant usage on schema public to authenticated, service_role;
grant select, insert, update on public.expenses, public.categories to authenticated;
grant select on public.people to authenticated;
grant select on public.expenses, public.categories, public.people to service_role;

-- Quick check: how many entries have a person now?
select
  count(*) filter (where person_id is not null) as assigned,
  count(*) filter (where person_id is null)     as unassigned
from public.expenses;
