-- ============================================================================
-- LOKMA — Supabase migration 0001_init
-- Firebase (Firestore + Firebase Auth) -> Supabase (Postgres + Supabase Auth)
--
-- Project: https://pspyqekrujjfxyxquajj.supabase.co (ref pspyqekrujjfxyxquajj)
-- Source of truth for columns:  src/types/database.ts
-- Source of truth for access:   firestore.rules
--
-- HOW TO APPLY: paste this whole file into the Supabase Dashboard
--   SQL Editor and run it. It is idempotent for policies/triggers/functions
--   (CREATE OR REPLACE / DROP ... IF EXISTS) and safe to re-run; tables use
--   CREATE TABLE IF NOT EXISTS. No seed data is inserted — reference tables
--   (universities, meal_categories, allergens, dietary_preferences, config)
--   are created EMPTY and must be filled from the admin side afterwards.
--
-- DROPPED vs Firestore:
--   * phone_accounts  — dropped. Supabase phone auth is native; no alias
--     email index is needed. Phone uniqueness is enforced by Auth.
--   * test/connection — dropped. It was only a Firestore connection check.
--   * events / registrations — NOT created here. They already live under
--     Drizzle in src/db/ and stay there.
--
-- NOTES / DELIBERATE DEVIATIONS (see also the footer):
--   * users.id and every profile user_id reference auth.users(id):
--     Supabase Auth owns identities. Profile rows cascade on auth-user
--     delete; app-level FKs (orders, meals, ...) reference public.users(id).
--   * Firestore string ids that point at other collections are uuid in
--     Postgres (university_id, category_id, allergen_ids, dietary_pref_ids,
--     meal_id, order_id, ...). Firestore's own validation helpers
--     (isValidUser, isValidMeal, price/total arithmetic, order state
--     machine, review-must-follow-delivered-order checks beyond the
--     EXISTS checks kept here) cannot be expressed in RLS and stay the
--     responsibility of the app / server layer.
--   * Admin bootstrap: is_admin() reads user_roles. The FIRST admin row
--     must be inserted by hand in the SQL Editor (service_role bypasses
--     RLS) — there is no token-admin backdoor like Firestore's hardcoded
--     PRIMARY_ADMIN_EMAIL check, by design.
--   * No secrets or keys appear anywhere in this file.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Reference tables (no dependencies)
-- ---------------------------------------------------------------------------

create table if not exists public.universities (
  id            uuid        primary key default gen_random_uuid(),
  name_ar       text        not null,
  name_en       text        not null,
  city          text        not null default '',
  governorate   text        not null default '',
  is_active     boolean     not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.meal_categories (
  id            uuid        primary key default gen_random_uuid(),
  name_ar       text        not null,
  name_en       text        not null,
  sort_order    integer     not null default 0,
  is_active     boolean     not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.allergens (
  id            uuid        primary key default gen_random_uuid(),
  code          text        not null unique,
  name_ar       text        not null,
  name_en       text        not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table if not exists public.dietary_preferences (
  id            uuid        primary key default gen_random_uuid(),
  code          text        not null unique,
  name_ar       text        not null,
  name_en       text        not null,
  is_restriction boolean    not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Firestore: config/{configId}; the only doc the app reads is
-- config/delivery_pricing (DeliveryPricingConfig). One row per config doc,
-- keyed by its Firestore document id. Defaults mirror the Firestore
-- fallbacks (15 / 12 / 3) used when the doc is missing.
create table if not exists public.config (
  id                    text        primary key,
  customer_delivery_fee numeric(10,2) not null default 15 check (customer_delivery_fee >= 0),
  partner_earning       numeric(10,2) not null default 12 check (partner_earning >= 0),
  platform_commission   numeric(10,2) not null default 3  check (platform_commission >= 0),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 2. Identity tables — users.id references auth.users(id)
-- ---------------------------------------------------------------------------

create table if not exists public.users (
  id                uuid        primary key references auth.users (id) on delete cascade,
  full_name         text        not null,
  email             text        not null,
  phone             text        not null default '',
  role              text        not null check (role in ('student', 'provider', 'delivery_partner', 'admin')),
  status            text        not null default 'active' check (status in ('active', 'pending', 'suspended')),
  auth_method       text        check (auth_method is null or auth_method in ('email', 'phone', 'google')),
  email_verified    boolean     not null default false,
  phone_verified    boolean     not null default false,
  terms_accepted_at timestamptz,
  last_login_at     timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- Firestore isValidUserRole: role is 'admin' or 'user' only (the app's
-- working role — student/provider/... — lives on public.users.role).
create table if not exists public.user_roles (
  user_id     uuid        primary key references auth.users (id) on delete cascade,
  email       text        not null,
  role        text        not null check (role in ('admin', 'user')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Firestore admins/{userId} marker doc: { email, createdAt }.
create table if not exists public.admins (
  user_id     uuid        primary key references auth.users (id) on delete cascade,
  email       text        not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 3. Profiles — user_id references auth.users(id)
-- ---------------------------------------------------------------------------

create table if not exists public.student_profiles (
  user_id           uuid        primary key references auth.users (id) on delete cascade,
  university_id     uuid        not null references public.universities (id) on delete restrict,
  university_name   text,
  faculty           text        not null,
  academic_year     smallint    check (academic_year is null or (academic_year >= 1 and academic_year <= 7)),
  daily_budget      numeric(10,2) not null default 0 check (daily_budget >= 0),
  weekly_budget     numeric(10,2) not null default 0 check (weekly_budget >= 0),
  delivery_location text        not null default '',
  allergen_ids      uuid[]      not null default '{}'::uuid[],
  dietary_pref_ids  uuid[]      not null default '{}'::uuid[],
  category_prefs    jsonb       not null default '{}'::jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.provider_profiles (
  user_id             uuid        primary key references auth.users (id) on delete cascade,
  university_id       uuid        not null references public.universities (id) on delete restrict,
  business_name       text        not null,
  bio                 text        not null default '',
  area                text        not null,
  pickup_address      text        not null,
  logo_url            text        not null default '',
  verification_status text        not null default 'pending'
                    check (verification_status in ('pending', 'verified', 'rejected', 'suspended')),
  verified_by         uuid        references auth.users (id) on delete set null,
  verified_at         timestamptz,
  is_accepting_orders boolean     not null default true,
  avg_rating          numeric(3,2) not null default 0 check (avg_rating >= 0 and avg_rating <= 5),
  review_count        integer     not null default 0 check (review_count >= 0),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists public.delivery_partner_profiles (
  user_id             uuid        primary key references auth.users (id) on delete cascade,
  full_name           text        not null,
  phone               text,
  university_id       uuid        not null references public.universities (id) on delete restrict,
  national_id_last4   text        not null check (national_id_last4 ~ '^[0-9]{4}$'),
  student_card_id     text        not null,
  delivery_method     text        not null check (delivery_method in ('walking', 'bicycle')),
  verification_status text        not null default 'pending'
                    check (verification_status in ('pending', 'verified', 'rejected', 'suspended')),
  verified_by         uuid        references auth.users (id) on delete set null,
  verified_at         timestamptz,
  is_online           boolean     not null default false,
  availability_schedule text      not null default '',
  completed_deliveries integer    not null default 0 check (completed_deliveries >= 0),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 4. Meals, orders and line items
-- ---------------------------------------------------------------------------

create table if not exists public.meals (
  id                  uuid        primary key default gen_random_uuid(),
  provider_id         uuid        not null references public.users (id) on delete cascade,
  provider_name       text,
  category_id         uuid        not null references public.meal_categories (id) on delete restrict,
  name                text        not null,
  name_ar             text,
  description         text        not null default '',
  price               numeric(10,2) not null check (price > 0),
  portion_description text        not null default '',
  image_url           text        not null default '',
  prep_time_minutes   integer     not null check (prep_time_minutes >= 1 and prep_time_minutes <= 300),
  is_available        boolean     not null default true,
  deleted_at          timestamptz,
  calories_kcal       numeric(10,2) check (calories_kcal is null or calories_kcal >= 0),
  protein_g           numeric(10,2) check (protein_g is null or protein_g >= 0),
  carbs_g             numeric(10,2) check (carbs_g is null or carbs_g >= 0),
  fat_g               numeric(10,2) check (fat_g is null or fat_g >= 0),
  fiber_g             numeric(10,2) check (fiber_g is null or fiber_g >= 0),
  serving_size_g      numeric(10,2) check (serving_size_g is null or serving_size_g >= 0),
  ingredients_text    text,
  allergen_ids        uuid[]      not null default '{}'::uuid[],
  dietary_pref_ids    uuid[]      not null default '{}'::uuid[],
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists public.orders (
  id                      uuid        primary key default gen_random_uuid(),
  order_number            text        not null unique,
  student_id              uuid        not null references public.users (id) on delete cascade,
  student_name            text        not null,
  student_phone           text,
  provider_id             uuid        not null references public.users (id) on delete cascade,
  provider_name           text        not null,
  delivery_partner_id     uuid        references public.users (id) on delete set null,
  delivery_partner_name   text,
  delivery_partner_method text,
  status                  text        not null default 'pending'
                    check (status in ('pending', 'accepted', 'rejected', 'preparing',
                                      'ready_for_pickup', 'assigned', 'picked_up',
                                      'out_for_delivery', 'delivered', 'cancelled')),
  fulfillment_type        text        not null check (fulfillment_type in ('pickup', 'delivery')),
  delivery_location       text        not null default '',
  subtotal_amount         numeric(10,2) not null check (subtotal_amount > 0),
  delivery_fee            numeric(10,2) not null default 0 check (delivery_fee >= 0),
  total_amount            numeric(10,2) not null check (total_amount > 0),
  payment_method          text        not null default 'cash' check (payment_method = 'cash'),
  payment_status          text        not null default 'unpaid' check (payment_status in ('unpaid', 'paid')),
  student_notes           text        not null default '',
  item_count              integer     not null check (item_count >= 1 and item_count <= 5),
  items_summary           jsonb       not null default '[]'::jsonb,
  status_history          jsonb       not null default '[]'::jsonb,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

-- Firestore: orders/{orderId}/items/{itemId} subcollection, flattened.
-- isValidOrderItem: line_total must equal unit_price * quantity; the
-- arithmetic itself is enforced by the app, the ranges by the checks below.
create table if not exists public.order_items (
  id            uuid        primary key default gen_random_uuid(),
  order_id      uuid        not null references public.orders (id) on delete cascade,
  meal_id       uuid        not null references public.meals (id) on delete restrict,
  meal_name     text        not null,
  quantity      integer     not null check (quantity >= 1 and quantity <= 20),
  unit_price    numeric(10,2) not null check (unit_price > 0),
  line_total    numeric(10,2) not null check (line_total > 0),
  notes         text        not null default '',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 5. Delivery
-- ---------------------------------------------------------------------------

-- Firestore: delivery_offers/{orderId} — one offer per order (doc id == order id).
create table if not exists public.delivery_offers (
  id                  uuid        primary key default gen_random_uuid(),
  order_id            uuid        not null unique references public.orders (id) on delete cascade,
  order_number        text        not null,
  provider_id         uuid        not null references public.users (id) on delete cascade,
  provider_name       text        not null,
  pickup_address      text        not null,
  delivery_area_hint  text,
  partner_earning     numeric(10,2) not null default 0 check (partner_earning >= 0),
  total_amount        numeric(10,2) not null check (total_amount > 0),
  status              text        not null default 'open' check (status in ('open', 'claimed', 'cancelled')),
  delivery_partner_id uuid        references public.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists public.delivery_transactions (
  id                    uuid        primary key default gen_random_uuid(),
  order_id              uuid        not null references public.orders (id) on delete cascade,
  order_number          text        not null,
  delivery_partner_id   uuid        not null references public.users (id) on delete cascade,
  customer_delivery_fee numeric(10,2) not null default 0 check (customer_delivery_fee >= 0),
  partner_earning       numeric(10,2) not null default 0 check (partner_earning >= 0),
  platform_commission   numeric(10,2) not null default 0 check (platform_commission >= 0),
  status                text        not null default 'recorded' check (status in ('recorded', 'settled')),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 6. Reviews, notifications, complaints
-- ---------------------------------------------------------------------------

-- Firestore: reviews/{reviewId} with reviewId == orderId — one review per order.
create table if not exists public.reviews (
  id                  uuid        primary key default gen_random_uuid(),
  order_id            uuid        not null unique references public.orders (id) on delete cascade,
  student_id          uuid        not null references public.users (id) on delete cascade,
  provider_id         uuid        not null references public.users (id) on delete cascade,
  delivery_partner_id uuid        references public.users (id) on delete set null,
  rating              integer     not null check (rating >= 1 and rating <= 5),
  delivery_rating     integer     check (delivery_rating is null or (delivery_rating >= 1 and delivery_rating <= 5)),
  comment             text        not null default '',
  delivery_comment    text,
  provider_response   text,
  responded_at        timestamptz,
  is_visible          boolean     not null default true,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists public.notifications (
  id          uuid        primary key default gen_random_uuid(),
  user_id     uuid        not null references public.users (id) on delete cascade,
  type        text        not null,
  title       text        not null,
  body        text        not null default '',
  order_id    uuid        references public.orders (id) on delete set null,
  status      text        not null default 'unread' check (status in ('unread', 'read')),
  read_at     timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table if not exists public.complaints (
  id              uuid        primary key default gen_random_uuid(),
  complainant_id  uuid        not null references public.users (id) on delete cascade,
  against_user_id uuid        not null references public.users (id) on delete cascade,
  order_id        uuid        references public.orders (id) on delete set null,
  subject         text        not null,
  description     text        not null default '',
  status          text        not null default 'open'
                    check (status in ('open', 'in_review', 'resolved', 'dismissed')),
  resolved_by     uuid        references public.users (id) on delete set null,
  resolution_note text,
  resolved_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 7. LOKMA BOX pre-launch (public landing form — see policies in section 10)
-- ---------------------------------------------------------------------------

create table if not exists public.lokma_box_leads (
  id                  uuid        primary key default gen_random_uuid(),
  full_name           text        not null,
  phone               text        not null,
  email               text,
  university_id       uuid        references public.universities (id) on delete set null,
  university_name     text        not null,
  housing_area        text        not null,
  wants_to_try        text        not null check (wants_to_try in ('yes', 'maybe', 'no')),
  consent_accepted    boolean     not null default false,
  consent_accepted_at timestamptz not null,
  user_id             uuid        references auth.users (id) on delete set null,
  source              text        not null default 'landing_lokma_box' check (source = 'landing_lokma_box'),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

create table if not exists public.lokma_box_surveys (
  id                    uuid        primary key default gen_random_uuid(),
  daily_prep_difficulty text        not null check (daily_prep_difficulty in ('always', 'sometimes', 'rarely', 'no')),
  biggest_food_problem  text        not null check (biggest_food_problem in ('time', 'cost', 'cooking_skills', 'ingredients_waste', 'quality_hygiene', 'variety')),
  preferred_meal_types  text[]      not null default '{}'::text[],
  preferred_prep_time   text        not null check (preferred_prep_time in ('under_10_min', '10_to_20_min', '20_to_30_min', 'ready_heat')),
  preferred_budget_tier text        not null check (preferred_budget_tier in ('under_50', '50_to_75', '75_to_100', 'over_100')),
  purchase_frequency    text        not null check (purchase_frequency in ('daily', '2_to_3_weekly', 'weekly', 'biweekly', 'monthly')),
  preferred_box_timing  text        not null check (preferred_box_timing in ('breakfast', 'lunch', 'dinner', 'mixed')),
  willing_to_buy        text        not null check (willing_to_buy in ('yes', 'maybe', 'no')),
  suggestions           text        not null default '',
  university_name       text,
  consent_accepted      boolean     not null default false,
  user_id               uuid        references auth.users (id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 8. Helper functions — defined BEFORE any policy that uses them
-- ---------------------------------------------------------------------------

-- Keeps updated_at fresh on every UPDATE.
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- Admin check for RLS. SECURITY DEFINER so it reads public.user_roles
-- bypassing RLS (otherwise a policy calling it would recurse into the
-- user_roles policies). Mirrors firestore.rules isAdmin() minus the
-- hardcoded token-admin email — see the bootstrap note in the header.
create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1
    from public.user_roles
    where user_id = auth.uid()
      and role = 'admin'
  );
$$;

-- Mirrors firestore.rules isVerifiedDeliveryPartner().
create or replace function public.is_verified_delivery_partner()
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1
    from public.delivery_partner_profiles
    where user_id = auth.uid()
      and verification_status = 'verified'
  );
$$;

-- ---------------------------------------------------------------------------
-- 9. updated_at triggers (one per table)
-- ---------------------------------------------------------------------------

do $$
declare
  t text;
begin
  foreach t in array array[
    'users', 'user_roles', 'admins',
    'student_profiles', 'provider_profiles', 'delivery_partner_profiles',
    'meals', 'orders', 'order_items',
    'delivery_offers', 'delivery_transactions',
    'reviews', 'notifications', 'complaints',
    'universities', 'meal_categories', 'allergens', 'dietary_preferences',
    'config', 'lokma_box_leads', 'lokma_box_surveys'
  ] loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format(
      'create trigger set_updated_at before update on public.%I ' ||
      'for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 10. Row Level Security — translation of firestore.rules
--     Convention: owners read/update their own rows; providers manage their
--     own meals/orders; delivery partners see open offers and assigned
--     orders; admins (public.is_admin()) manage everything; anon reads
--     public catalogue data. Field-level guards from Firestore
--     (e.g. a user may not change their own role/status, a provider may
--     not change verification_status/avg_rating, the order state machine)
--     cannot be expressed in RLS and must stay enforced in the app/server.
-- ---------------------------------------------------------------------------

-- ---------- users: PII isolated to owner & admin ----------
alter table public.users enable row level security;
drop policy if exists users_select_own_or_admin on public.users;
create policy users_select_own_or_admin on public.users
  for select to authenticated
  using (id = auth.uid() or public.is_admin());
drop policy if exists users_insert_own on public.users;
create policy users_insert_own on public.users
  for insert to authenticated
  with check (
    id = auth.uid()
    and (public.is_admin()
         or (role in ('student', 'provider', 'delivery_partner') and status = 'active'))
  );
drop policy if exists users_update_own_or_admin on public.users;
create policy users_update_own_or_admin on public.users
  for update to authenticated
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());
drop policy if exists users_delete_admin on public.users;
create policy users_delete_admin on public.users
  for delete to authenticated
  using (public.is_admin());

-- ---------- user_roles: RBAC, self-escalation to admin blocked ----------
alter table public.user_roles enable row level security;
drop policy if exists user_roles_select_own_or_admin on public.user_roles;
create policy user_roles_select_own_or_admin on public.user_roles
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists user_roles_insert_own_or_admin on public.user_roles;
create policy user_roles_insert_own_or_admin on public.user_roles
  for insert to authenticated
  with check (user_id = auth.uid() and (public.is_admin() or role = 'user'));
drop policy if exists user_roles_update_admin on public.user_roles;
create policy user_roles_update_admin on public.user_roles
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());
drop policy if exists user_roles_delete_admin on public.user_roles;
create policy user_roles_delete_admin on public.user_roles
  for delete to authenticated
  using (public.is_admin());

-- ---------- admins: marker docs ----------
alter table public.admins enable row level security;
drop policy if exists admins_select_own_or_admin on public.admins;
create policy admins_select_own_or_admin on public.admins
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists admins_insert_admin on public.admins;
create policy admins_insert_admin on public.admins
  for insert to authenticated
  with check (public.is_admin());
drop policy if exists admins_update_admin on public.admins;
create policy admins_update_admin on public.admins
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());
drop policy if exists admins_delete_admin on public.admins;
create policy admins_delete_admin on public.admins
  for delete to authenticated
  using (public.is_admin());

-- ---------- student_profiles: PII isolated to owner & admin ----------
alter table public.student_profiles enable row level security;
drop policy if exists student_profiles_select_own_or_admin on public.student_profiles;
create policy student_profiles_select_own_or_admin on public.student_profiles
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists student_profiles_insert_own on public.student_profiles;
create policy student_profiles_insert_own on public.student_profiles
  for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists student_profiles_update_own_or_admin on public.student_profiles;
create policy student_profiles_update_own_or_admin on public.student_profiles
  for update to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());
drop policy if exists student_profiles_delete_admin on public.student_profiles;
create policy student_profiles_delete_admin on public.student_profiles
  for delete to authenticated
  using (public.is_admin());

-- ---------- provider_profiles: verified profiles are public ----------
alter table public.provider_profiles enable row level security;
drop policy if exists provider_profiles_select_public_or_own_or_admin on public.provider_profiles;
create policy provider_profiles_select_public_or_own_or_admin on public.provider_profiles
  for select to anon, authenticated
  using (verification_status = 'verified' or user_id = auth.uid() or public.is_admin());
drop policy if exists provider_profiles_insert_own on public.provider_profiles;
create policy provider_profiles_insert_own on public.provider_profiles
  for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists provider_profiles_update_own_or_admin on public.provider_profiles;
create policy provider_profiles_update_own_or_admin on public.provider_profiles
  for update to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());
drop policy if exists provider_profiles_delete_admin on public.provider_profiles;
create policy provider_profiles_delete_admin on public.provider_profiles
  for delete to authenticated
  using (public.is_admin());

-- ---------- delivery_partner_profiles: PII isolated to owner & admin ----------
alter table public.delivery_partner_profiles enable row level security;
drop policy if exists delivery_partner_profiles_select_own_or_admin on public.delivery_partner_profiles;
create policy delivery_partner_profiles_select_own_or_admin on public.delivery_partner_profiles
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists delivery_partner_profiles_insert_own on public.delivery_partner_profiles;
create policy delivery_partner_profiles_insert_own on public.delivery_partner_profiles
  for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists delivery_partner_profiles_update_own_or_admin on public.delivery_partner_profiles;
create policy delivery_partner_profiles_update_own_or_admin on public.delivery_partner_profiles
  for update to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());
drop policy if exists delivery_partner_profiles_delete_admin on public.delivery_partner_profiles;
create policy delivery_partner_profiles_delete_admin on public.delivery_partner_profiles
  for delete to authenticated
  using (public.is_admin());

-- ---------- meals: available meals are public; owners manage their own ----------
alter table public.meals enable row level security;
drop policy if exists meals_select_public_or_own_or_admin on public.meals;
create policy meals_select_public_or_own_or_admin on public.meals
  for select to anon, authenticated
  using ((deleted_at is null and is_available) or provider_id = auth.uid() or public.is_admin());
drop policy if exists meals_insert_own_or_admin on public.meals;
create policy meals_insert_own_or_admin on public.meals
  for insert to authenticated
  with check (provider_id = auth.uid() or public.is_admin());
drop policy if exists meals_update_own_or_admin on public.meals;
create policy meals_update_own_or_admin on public.meals
  for update to authenticated
  using (provider_id = auth.uid() or public.is_admin())
  with check (provider_id = auth.uid() or public.is_admin());
drop policy if exists meals_delete_own_or_admin on public.meals;
create policy meals_delete_own_or_admin on public.meals
  for delete to authenticated
  using (provider_id = auth.uid() or public.is_admin());

-- ---------- orders: visible to student, provider, assigned partner, admin ----------
alter table public.orders enable row level security;
drop policy if exists orders_select_party_or_admin on public.orders;
create policy orders_select_party_or_admin on public.orders
  for select to authenticated
  using (student_id = auth.uid() or provider_id = auth.uid()
         or delivery_partner_id = auth.uid() or public.is_admin());
drop policy if exists orders_insert_student_pending on public.orders;
create policy orders_insert_student_pending on public.orders
  for insert to authenticated
  with check (
    student_id = auth.uid()
    and status = 'pending'
    and payment_status = 'unpaid'
    and delivery_partner_id is null
    -- Firestore also required the provider to be verified and accepting
    -- orders; the EXISTS below is that check.
    and exists (
      select 1 from public.provider_profiles pp
      where pp.user_id = provider_id
        and pp.verification_status = 'verified'
        and pp.is_accepting_orders
    )
  );
drop policy if exists orders_update_party_or_admin on public.orders;
create policy orders_update_party_or_admin on public.orders
  for update to authenticated
  using (student_id = auth.uid() or provider_id = auth.uid()
         or delivery_partner_id = auth.uid() or public.is_admin())
  with check (student_id = auth.uid() or provider_id = auth.uid()
         or delivery_partner_id = auth.uid() or public.is_admin());
drop policy if exists orders_delete_admin on public.orders;
create policy orders_delete_admin on public.orders
  for delete to authenticated
  using (public.is_admin());

-- ---------- order_items: visible to the parties of the parent order ----------
alter table public.order_items enable row level security;
drop policy if exists order_items_select_party_or_admin on public.order_items;
create policy order_items_select_party_or_admin on public.order_items
  for select to authenticated
  using (
    public.is_admin()
    or exists (
      select 1 from public.orders o
      where o.id = order_items.order_id
        and (o.student_id = auth.uid() or o.provider_id = auth.uid()
             or o.delivery_partner_id = auth.uid())
    )
  );
drop policy if exists order_items_insert_student_of_order on public.order_items;
create policy order_items_insert_student_of_order on public.order_items
  for insert to authenticated
  with check (
    exists (
      select 1 from public.orders o
      where o.id = order_items.order_id and o.student_id = auth.uid()
    )
  );
drop policy if exists order_items_update_admin on public.order_items;
create policy order_items_update_admin on public.order_items
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());
drop policy if exists order_items_delete_admin on public.order_items;
create policy order_items_delete_admin on public.order_items
  for delete to authenticated
  using (public.is_admin());

-- ---------- delivery_offers: open offers visible to verified partners ----------
alter table public.delivery_offers enable row level security;
drop policy if exists delivery_offers_select_open_or_party_or_admin on public.delivery_offers;
create policy delivery_offers_select_open_or_party_or_admin on public.delivery_offers
  for select to authenticated
  using (provider_id = auth.uid()
         or delivery_partner_id = auth.uid()
         or (status = 'open' and public.is_verified_delivery_partner())
         or public.is_admin());
drop policy if exists delivery_offers_insert_provider_or_admin on public.delivery_offers;
create policy delivery_offers_insert_provider_or_admin on public.delivery_offers
  for insert to authenticated
  with check ((provider_id = auth.uid() and status = 'open') or public.is_admin());
drop policy if exists delivery_offers_update_claim_or_party_or_admin on public.delivery_offers;
create policy delivery_offers_update_claim_or_party_or_admin on public.delivery_offers
  for update to authenticated
  using (provider_id = auth.uid()
         or delivery_partner_id = auth.uid()
         or (status = 'open' and public.is_verified_delivery_partner())
         or public.is_admin())
  with check (provider_id = auth.uid()
         or delivery_partner_id = auth.uid()
         or public.is_admin());
drop policy if exists delivery_offers_delete_admin on public.delivery_offers;
create policy delivery_offers_delete_admin on public.delivery_offers
  for delete to authenticated
  using (public.is_admin());

-- ---------- delivery_transactions: partner's own payouts + admin ----------
alter table public.delivery_transactions enable row level security;
drop policy if exists delivery_transactions_select_own_or_admin on public.delivery_transactions;
create policy delivery_transactions_select_own_or_admin on public.delivery_transactions
  for select to authenticated
  using (delivery_partner_id = auth.uid() or public.is_admin());
drop policy if exists delivery_transactions_insert_own_or_admin on public.delivery_transactions;
create policy delivery_transactions_insert_own_or_admin on public.delivery_transactions
  for insert to authenticated
  with check (delivery_partner_id = auth.uid() or public.is_admin());
drop policy if exists delivery_transactions_update_admin on public.delivery_transactions;
create policy delivery_transactions_update_admin on public.delivery_transactions
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());
drop policy if exists delivery_transactions_delete_admin on public.delivery_transactions;
create policy delivery_transactions_delete_admin on public.delivery_transactions
  for delete to authenticated
  using (public.is_admin());

-- ---------- reviews: visible reviews are public; parties see their own ----------
alter table public.reviews enable row level security;
drop policy if exists reviews_select_public_or_party_or_admin on public.reviews;
create policy reviews_select_public_or_party_or_admin on public.reviews
  for select to anon, authenticated
  using (is_visible
         or student_id = auth.uid()
         or provider_id = auth.uid()
         or delivery_partner_id = auth.uid()
         or public.is_admin());
drop policy if exists reviews_insert_student_of_delivered_order on public.reviews;
create policy reviews_insert_student_of_delivered_order on public.reviews
  for insert to authenticated
  with check (
    student_id = auth.uid()
    and is_visible
    -- Firestore: one review per delivered order, provider must match.
    and exists (
      select 1 from public.orders o
      where o.id = reviews.order_id
        and o.student_id = auth.uid()
        and o.provider_id = reviews.provider_id
        and o.status = 'delivered'
    )
  );
drop policy if exists reviews_update_provider_or_admin on public.reviews;
create policy reviews_update_provider_or_admin on public.reviews
  for update to authenticated
  using (provider_id = auth.uid() or public.is_admin())
  with check (provider_id = auth.uid() or public.is_admin());
drop policy if exists reviews_delete_admin on public.reviews;
create policy reviews_delete_admin on public.reviews
  for delete to authenticated
  using (public.is_admin());

-- ---------- notifications: own inbox + admin; created by admins or order parties ----------
alter table public.notifications enable row level security;
drop policy if exists notifications_select_own_or_admin on public.notifications;
create policy notifications_select_own_or_admin on public.notifications
  for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists notifications_insert_admin_or_order_party on public.notifications;
create policy notifications_insert_admin_or_order_party on public.notifications
  for insert to authenticated
  with check (
    public.is_admin()
    or (order_id is not null and exists (
      select 1 from public.orders o
      where o.id = notifications.order_id
        and (o.student_id = auth.uid() or o.provider_id = auth.uid()
             or o.delivery_partner_id = auth.uid())
    ))
  );
drop policy if exists notifications_update_own_or_admin on public.notifications;
create policy notifications_update_own_or_admin on public.notifications
  for update to authenticated
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());
drop policy if exists notifications_delete_admin on public.notifications;
create policy notifications_delete_admin on public.notifications
  for delete to authenticated
  using (public.is_admin());

-- ---------- complaints: complainant + admin; only admins resolve ----------
alter table public.complaints enable row level security;
drop policy if exists complaints_select_own_or_admin on public.complaints;
create policy complaints_select_own_or_admin on public.complaints
  for select to authenticated
  using (complainant_id = auth.uid() or public.is_admin());
drop policy if exists complaints_insert_complainant_open on public.complaints;
create policy complaints_insert_complainant_open on public.complaints
  for insert to authenticated
  with check (complainant_id = auth.uid() and status = 'open');
drop policy if exists complaints_update_admin on public.complaints;
create policy complaints_update_admin on public.complaints
  for update to authenticated
  using (public.is_admin())
  with check (public.is_admin());
drop policy if exists complaints_delete_admin on public.complaints;
create policy complaints_delete_admin on public.complaints
  for delete to authenticated
  using (public.is_admin());

-- ---------- reference tables: public read, admin write ----------
alter table public.universities enable row level security;
drop policy if exists universities_select_public on public.universities;
create policy universities_select_public on public.universities
  for select to anon, authenticated using (true);
drop policy if exists universities_insert_admin on public.universities;
create policy universities_insert_admin on public.universities
  for insert to authenticated with check (public.is_admin());
drop policy if exists universities_update_admin on public.universities;
create policy universities_update_admin on public.universities
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists universities_delete_admin on public.universities;
create policy universities_delete_admin on public.universities
  for delete to authenticated using (public.is_admin());

alter table public.meal_categories enable row level security;
drop policy if exists meal_categories_select_public on public.meal_categories;
create policy meal_categories_select_public on public.meal_categories
  for select to anon, authenticated using (true);
drop policy if exists meal_categories_insert_admin on public.meal_categories;
create policy meal_categories_insert_admin on public.meal_categories
  for insert to authenticated with check (public.is_admin());
drop policy if exists meal_categories_update_admin on public.meal_categories;
create policy meal_categories_update_admin on public.meal_categories
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists meal_categories_delete_admin on public.meal_categories;
create policy meal_categories_delete_admin on public.meal_categories
  for delete to authenticated using (public.is_admin());

alter table public.allergens enable row level security;
drop policy if exists allergens_select_public on public.allergens;
create policy allergens_select_public on public.allergens
  for select to anon, authenticated using (true);
drop policy if exists allergens_insert_admin on public.allergens;
create policy allergens_insert_admin on public.allergens
  for insert to authenticated with check (public.is_admin());
drop policy if exists allergens_update_admin on public.allergens;
create policy allergens_update_admin on public.allergens
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists allergens_delete_admin on public.allergens;
create policy allergens_delete_admin on public.allergens
  for delete to authenticated using (public.is_admin());

alter table public.dietary_preferences enable row level security;
drop policy if exists dietary_preferences_select_public on public.dietary_preferences;
create policy dietary_preferences_select_public on public.dietary_preferences
  for select to anon, authenticated using (true);
drop policy if exists dietary_preferences_insert_admin on public.dietary_preferences;
create policy dietary_preferences_insert_admin on public.dietary_preferences
  for insert to authenticated with check (public.is_admin());
drop policy if exists dietary_preferences_update_admin on public.dietary_preferences;
create policy dietary_preferences_update_admin on public.dietary_preferences
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists dietary_preferences_delete_admin on public.dietary_preferences;
create policy dietary_preferences_delete_admin on public.dietary_preferences
  for delete to authenticated using (public.is_admin());

alter table public.config enable row level security;
drop policy if exists config_select_public on public.config;
create policy config_select_public on public.config
  for select to anon, authenticated using (true);
drop policy if exists config_insert_admin on public.config;
create policy config_insert_admin on public.config
  for insert to authenticated with check (public.is_admin());
drop policy if exists config_update_admin on public.config;
create policy config_update_admin on public.config
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists config_delete_admin on public.config;
create policy config_delete_admin on public.config
  for delete to authenticated using (public.is_admin());

-- ---------- lokma_box_leads / lokma_box_surveys: admin-only read,
--            anonymous INSERT from the public landing form ----------
-- Firestore required consent_accepted == true (kept here) and
-- consent_accepted_at / createdAt == request.time plus a lead_/survey_
-- id format — timestamps cannot be equality-checked against request.time
-- in Postgres and ids are uuids now, so those two checks are NOT
-- replicated; the app must send consent_accepted_at with the insert.
alter table public.lokma_box_leads enable row level security;
drop policy if exists lokma_box_leads_select_admin on public.lokma_box_leads;
create policy lokma_box_leads_select_admin on public.lokma_box_leads
  for select to authenticated using (public.is_admin());
drop policy if exists lokma_box_leads_insert_public on public.lokma_box_leads;
create policy lokma_box_leads_insert_public on public.lokma_box_leads
  for insert to anon, authenticated
  with check (
    consent_accepted
    and source = 'landing_lokma_box'
    and (user_id is null or user_id = auth.uid())
  );
drop policy if exists lokma_box_leads_update_admin on public.lokma_box_leads;
create policy lokma_box_leads_update_admin on public.lokma_box_leads
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists lokma_box_leads_delete_admin on public.lokma_box_leads;
create policy lokma_box_leads_delete_admin on public.lokma_box_leads
  for delete to authenticated using (public.is_admin());

alter table public.lokma_box_surveys enable row level security;
drop policy if exists lokma_box_surveys_select_admin on public.lokma_box_surveys;
create policy lokma_box_surveys_select_admin on public.lokma_box_surveys
  for select to authenticated using (public.is_admin());
drop policy if exists lokma_box_surveys_insert_public on public.lokma_box_surveys;
create policy lokma_box_surveys_insert_public on public.lokma_box_surveys
  for insert to anon, authenticated
  with check (
    consent_accepted
    and (user_id is null or user_id = auth.uid())
  );
drop policy if exists lokma_box_surveys_update_admin on public.lokma_box_surveys;
create policy lokma_box_surveys_update_admin on public.lokma_box_surveys
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists lokma_box_surveys_delete_admin on public.lokma_box_surveys;
create policy lokma_box_surveys_delete_admin on public.lokma_box_surveys
  for delete to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------------
-- 11. Grants — RLS is the gate; roles still need table privileges.
--     service_role bypasses RLS; anon/authenticated are restricted by the
--     policies above.
-- ---------------------------------------------------------------------------

grant usage on schema public to anon, authenticated, service_role;

grant select on public.universities, public.meal_categories,
  public.allergens, public.dietary_preferences, public.config,
  public.provider_profiles, public.meals, public.reviews
  to anon;
grant insert on public.lokma_box_leads, public.lokma_box_surveys to anon;

grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
grant execute on function public.is_admin() to anon, authenticated;
grant execute on function public.is_verified_delivery_partner() to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 12. Indexes (FK columns + common lookups)
-- ---------------------------------------------------------------------------

create index if not exists idx_student_profiles_university on public.student_profiles (university_id);
create index if not exists idx_provider_profiles_university on public.provider_profiles (university_id);
create index if not exists idx_provider_profiles_verification on public.provider_profiles (verification_status);
create index if not exists idx_delivery_partner_profiles_university on public.delivery_partner_profiles (university_id);
create index if not exists idx_meals_provider on public.meals (provider_id);
create index if not exists idx_meals_category on public.meals (category_id);
create index if not exists idx_meals_available on public.meals (is_available) where deleted_at is null;
create index if not exists idx_orders_student on public.orders (student_id);
create index if not exists idx_orders_provider on public.orders (provider_id);
create index if not exists idx_orders_partner on public.orders (delivery_partner_id);
create index if not exists idx_orders_status on public.orders (status);
create index if not exists idx_order_items_order on public.order_items (order_id);
create index if not exists idx_order_items_meal on public.order_items (meal_id);
create index if not exists idx_delivery_offers_order on public.delivery_offers (order_id);
create index if not exists idx_delivery_offers_status on public.delivery_offers (status);
create index if not exists idx_delivery_transactions_order on public.delivery_transactions (order_id);
create index if not exists idx_delivery_transactions_partner on public.delivery_transactions (delivery_partner_id);
create index if not exists idx_reviews_order on public.reviews (order_id);
create index if not exists idx_reviews_provider on public.reviews (provider_id);
create index if not exists idx_notifications_user on public.notifications (user_id);
create index if not exists idx_notifications_order on public.notifications (order_id);
create index if not exists idx_complaints_complainant on public.complaints (complainant_id);
create index if not exists idx_complaints_order on public.complaints (order_id);
create index if not exists idx_lokma_box_leads_user on public.lokma_box_leads (user_id);
create index if not exists idx_lokma_box_surveys_user on public.lokma_box_surveys (user_id);

-- Uniqueness backstops (added in review — the app checks these first, the DB enforces them):
-- one account per phone (empty phones excluded: Google users without a phone store '');
-- one Lokma Box lead per phone (restores the old Firestore deterministic-doc-id dedupe).
create unique index if not exists users_phone_unique on public.users (phone) where phone <> '';
create unique index if not exists lokma_box_leads_phone_unique on public.lokma_box_leads (phone);

-- ---------------------------------------------------------------------------
-- 13. Realtime — tables the app subscribes to live
--     (replica identity full so UPDATE/DELETE payloads carry the whole row)
-- ---------------------------------------------------------------------------

alter table public.meals            replica identity full;
alter table public.orders           replica identity full;
alter table public.notifications    replica identity full;
alter table public.reviews          replica identity full;
alter table public.delivery_offers  replica identity full;

do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public'
                   and tablename = 'meals') then
    alter publication supabase_realtime add table public.meals;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public'
                   and tablename = 'orders') then
    alter publication supabase_realtime add table public.orders;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public'
                   and tablename = 'notifications') then
    alter publication supabase_realtime add table public.notifications;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public'
                   and tablename = 'reviews') then
    alter publication supabase_realtime add table public.reviews;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public'
                   and tablename = 'delivery_offers') then
    alter publication supabase_realtime add table public.delivery_offers;
  end if;
end $$;

-- ============================================================================
-- END 0001_init — 21 tables, RLS on all, no seed data.
--
-- AFTER RUNNING, the user still has to (in the Supabase Dashboard):
--   1. Create the FIRST admin: sign the admin up (Auth), then in the SQL
--      Editor run, with the admin's auth uid:
--        insert into public.users (id, full_name, email, phone, role, status)
--          values ('<auth-uid>', '<name>', '<email>', '<phone>', 'admin', 'active');
--        insert into public.user_roles (user_id, email, role)
--          values ('<auth-uid>', '<email>', 'admin');
--      (service_role / SQL Editor bypasses RLS, so this works even though
--      no admin exists yet. There is no hardcoded admin email backdoor.)
--   2. Fill the reference tables (universities, meal_categories, allergens,
--      dietary_preferences) and the config row:
--        insert into public.config (id) values ('delivery_pricing');
--      (defaults 15 / 12 / 3 apply; adjust the three amounts if needed.)
--   3. Verify in Table Editor that RLS is enabled on all 21 tables.
--
-- KNOWN LIMITS (could not be expressed in RLS — app/server must enforce):
--   * Order state machine (pending -> accepted -> preparing ->
--     ready_for_pickup -> assigned -> picked_up -> out_for_delivery ->
--     delivered; student cancel only while pending; payment_status flips
--     only on delivery) and the rule that money fields / item lists never
--     change after creation.
--   * Price/total arithmetic (line_total = unit_price * qty,
--     total = subtotal + delivery_fee, delivery_fee from config).
--   * Field-level update guards (owner may not change own role/status/
--     email; provider may not change verification_status/avg_rating/
--     review_count; partner may not change verification_status/ids).
--   * Review provider_response may only be set once by the provider.
--   * Delivery-transaction amounts must equal the config pricing.
-- ============================================================================
