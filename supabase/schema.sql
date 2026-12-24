create table if not exists public.agenda_data (
  user_id uuid primary key references auth.users (id) on delete cascade,
  data jsonb not null default '{"version":1,"routine":[],"events":[],"settings":{}}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.agenda_data enable row level security;

drop policy if exists "Users can read their own agenda" on public.agenda_data;
create policy "Users can read their own agenda"
  on public.agenda_data for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can create their own agenda" on public.agenda_data;
create policy "Users can create their own agenda"
  on public.agenda_data for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own agenda" on public.agenda_data;
create policy "Users can update their own agenda"
  on public.agenda_data for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant select, insert, update on public.agenda_data to authenticated;

create table if not exists public.push_subscriptions (
  endpoint text primary key check (endpoint like 'https://%'),
  user_id uuid not null references auth.users (id) on delete cascade,
  subscription jsonb not null,
  timezone text not null default 'UTC',
  created_at timestamptz not null default now(),
  constraint push_subscription_endpoint_matches
    check (subscription ? 'endpoint' and subscription ? 'keys' and subscription->>'endpoint' = endpoint)
);

create index if not exists push_subscriptions_user_id_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;

drop policy if exists "Users can read their own push subscriptions" on public.push_subscriptions;
create policy "Users can read their own push subscriptions"
  on public.push_subscriptions for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can create their own push subscriptions" on public.push_subscriptions;
create policy "Users can create their own push subscriptions"
  on public.push_subscriptions for insert
  to authenticated
  with check (auth.uid() = user_id);

drop policy if exists "Users can update their own push subscriptions" on public.push_subscriptions;
create policy "Users can update their own push subscriptions"
  on public.push_subscriptions for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "Users can delete their own push subscriptions" on public.push_subscriptions;
create policy "Users can delete their own push subscriptions"
  on public.push_subscriptions for delete
  to authenticated
  using (auth.uid() = user_id);

grant select, insert, update, delete on public.push_subscriptions to authenticated;

create table if not exists public.push_deliveries (
  delivery_key text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists push_deliveries_created_at_idx on public.push_deliveries (created_at);
alter table public.push_deliveries enable row level security;
revoke all on public.push_deliveries from anon, authenticated;
grant select, insert, update, delete on public.push_deliveries to service_role;
