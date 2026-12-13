-- =====================================================================
-- Expense Tracker: database schema + security rules
-- Run this ONCE in Supabase: Dashboard -> SQL Editor -> New query -> Run
-- BEFORE running, change the two email addresses in the "allowed_emails"
-- insert near the bottom to the two people who will use the app.
-- =====================================================================

-- ---------- Who is allowed in ----------
create table if not exists public.allowed_emails (
  email text primary key
);
alter table public.allowed_emails enable row level security;
-- No policies on purpose: the app itself can never read or change this list.

create or replace function public.is_member()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.allowed_emails
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;
revoke all on function public.is_member() from public;
grant execute on function public.is_member() to authenticated;

-- ---------- Categories ----------
create table if not exists public.categories (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(btrim(name)) between 1 and 40),
  created_at timestamptz not null default now()
);
create unique index if not exists categories_name_ci
  on public.categories (lower(btrim(name)));

-- ---------- People (who the expense belongs to) ----------
create table if not exists public.people (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(btrim(name)) between 1 and 40),
  email      text,                       -- used to pre-select "you" in the Add form
  created_at timestamptz not null default now()
);
create unique index if not exists people_name_ci on public.people (lower(btrim(name)));
create unique index if not exists people_email_ci on public.people (lower(email)) where email is not null;

-- ---------- Expenses ----------
create table if not exists public.expenses (
  id          uuid primary key default gen_random_uuid(),
  spent_on    date not null default current_date,
  amount      numeric(12,2) not null check (amount > 0),
  category_id uuid not null references public.categories(id),
  person_id   uuid references public.people(id),
  note        text check (note is null or char_length(note) <= 200),
  struck      boolean not null default false,   -- "struck out" instead of deleting
  added_by    text default (auth.jwt() ->> 'email'),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  text
);
create index if not exists expenses_spent_on_idx on public.expenses (spent_on desc);
create index if not exists expenses_category_idx on public.expenses (category_id);
create index if not exists expenses_person_idx on public.expenses (person_id);

-- Keep audit fields honest on every edit
create or replace function public.touch_expense()
returns trigger
language plpgsql
as $$
begin
  new.created_at := old.created_at;
  new.added_by   := old.added_by;
  new.updated_at := now();
  new.updated_by := coalesce(auth.jwt() ->> 'email', old.updated_by);
  return new;
end;
$$;
drop trigger if exists expenses_touch on public.expenses;
create trigger expenses_touch before update on public.expenses
  for each row execute function public.touch_expense();

-- ---------- Row Level Security ----------
alter table public.categories enable row level security;
alter table public.expenses   enable row level security;
alter table public.people     enable row level security;

drop policy if exists people_select on public.people;
create policy people_select on public.people
  for select to authenticated using (public.is_member());
-- People are managed here in SQL (no insert/update/delete policy on purpose).

drop policy if exists categories_select on public.categories;
drop policy if exists categories_insert on public.categories;
create policy categories_select on public.categories
  for select to authenticated using (public.is_member());
create policy categories_insert on public.categories
  for insert to authenticated with check (public.is_member());

drop policy if exists expenses_select on public.expenses;
drop policy if exists expenses_insert on public.expenses;
drop policy if exists expenses_update on public.expenses;
create policy expenses_select on public.expenses
  for select to authenticated using (public.is_member());
create policy expenses_insert on public.expenses
  for insert to authenticated with check (public.is_member());
create policy expenses_update on public.expenses
  for update to authenticated using (public.is_member()) with check (public.is_member());
-- There is deliberately NO delete policy: entries can only be struck out,
-- never erased from the app, so a mis-tap cannot destroy data.

-- Signed-out visitors get nothing at all
revoke all on public.expenses, public.categories, public.people, public.allowed_emails from anon;

-- Newer Supabase projects don't grant new tables to roles automatically,
-- so grant exactly what the app (signed-in users) and the weekly backup need.
grant usage on schema public to authenticated, service_role;
grant select, insert, update on public.expenses, public.categories to authenticated;
grant select on public.people to authenticated;
grant select on public.expenses, public.categories, public.people to service_role;

-- ---------- Starter data ----------
insert into public.categories (name) values
  ('Food & Dining'), ('Groceries'), ('Transport'), ('Rent'), ('Bills & Utilities'),
  ('Shopping'), ('Health'), ('Entertainment'), ('Travel'), ('Other')
on conflict do nothing;

-- !!! CHANGE THESE TWO to the real email addresses of the two users !!!
insert into public.allowed_emails (email) values
    ('paulranjan694@gmail.com'),
  ('malikmousumi11@gmail.com')
on conflict do nothing;

-- !!! CHANGE THESE TWO as well: name shown in the app + that person's login email !!!
insert into public.people (name, email) values
  ('Ranjan', 'paulranjan694@gmail.com'),
  ('Mahi', 'malikmousumi11@gmail.com')
on conflict do nothing;
