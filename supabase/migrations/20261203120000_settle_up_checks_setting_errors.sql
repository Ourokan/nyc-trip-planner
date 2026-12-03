-- Applied to project jkehxprjvrivlzkgkvgw on 2026-12-03.
-- Batch 7: settle-up (expenses, shares, payments, receipt photos), hand-verified opening hours,
-- indoor/outdoor tags, suggestion packs (nerd pack), and client error reports.

-- ---------- places: indoor / outdoor tag ----------
alter table public.places add column if not exists setting text not null default ''
  check (setting in ('', 'indoor', 'outdoor', 'mixed'));
grant insert (setting), update (setting) on public.places to anon, authenticated;

-- ---------- seasonal_events: suggestion packs ----------
alter table public.seasonal_events add column if not exists pack text not null default 'holiday'
  check (pack in ('holiday', 'nerd'));
alter table public.seasonal_events add column if not exists near text not null default '';   -- "Next to the Rockefeller tree"
grant select (pack, near) on public.seasonal_events to anon, authenticated;

-- ---------- hand-verified hours: "I called, they're open Christmas Day 11–4" ----------
create table if not exists public.place_checks (
  place_id uuid not null references public.places(id) on delete cascade,
  day date not null,
  status text not null check (status in ('open', 'closed')),
  open_from time,
  open_to time,
  note text not null default '' check (char_length(note) <= 200),
  checked_by text not null default '' check (char_length(checked_by) <= 40),
  checked_at timestamptz not null default now(),
  primary key (place_id, day),
  check (open_to is null or open_from is null or open_to > open_from)
);
alter table public.place_checks enable row level security;
create policy "public read" on public.place_checks for select to anon, authenticated using (true);
create policy "public insert" on public.place_checks for insert to anon, authenticated with check (true);
create policy "public update" on public.place_checks for update to anon, authenticated using (true) with check (true);
create policy "public delete" on public.place_checks for delete to anon, authenticated using (true);
revoke all on public.place_checks from anon, authenticated;
grant select, delete on public.place_checks to anon, authenticated;
grant insert (place_id, day, status, open_from, open_to, note, checked_by, checked_at) on public.place_checks to anon, authenticated;
grant update (place_id, day, status, open_from, open_to, note, checked_by, checked_at) on public.place_checks to anon, authenticated;
alter publication supabase_realtime add table public.place_checks;

-- ---------- settle up ----------
-- Who paid, how much, and how it's split. Amounts are whole cents. Participants are people.device_id.
create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  description text not null check (char_length(description) between 1 and 120),
  merchant text not null default '' check (char_length(merchant) <= 120),
  total_cents integer not null check (total_cents >= 0 and total_cents <= 100000000),
  tax_cents integer check (tax_cents is null or (tax_cents >= 0 and tax_cents <= 100000000)),
  tip_cents integer check (tip_cents is null or (tip_cents >= 0 and tip_cents <= 100000000)),
  spent_on date not null,
  paid_by text not null check (char_length(paid_by) between 6 and 64),
  paid_by_name text not null default '' check (char_length(paid_by_name) <= 40),
  schedule_item_id uuid references public.schedule_items(id) on delete set null,
  receipt_path text check (receipt_path is null or char_length(receipt_path) <= 300),
  ocr jsonb,
  ocr_engine text not null default '' check (char_length(ocr_engine) <= 20),
  note text not null default '' check (char_length(note) <= 300),
  created_by text not null default '' check (char_length(created_by) <= 40),
  updated_by text not null default '' check (char_length(updated_by) <= 40),
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create table if not exists public.expense_shares (
  expense_id uuid not null references public.expenses(id) on delete cascade,
  person text not null check (char_length(person) between 6 and 64),
  person_name text not null default '' check (char_length(person_name) <= 40),
  cents integer not null check (cents >= 0 and cents <= 100000000),
  primary key (expense_id, person)
);
-- Money that actually changed hands ("Alex paid Tyler $40 on Venmo").
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  from_person text not null check (char_length(from_person) between 6 and 64),
  from_name text not null default '' check (char_length(from_name) <= 40),
  to_person text not null check (char_length(to_person) between 6 and 64),
  to_name text not null default '' check (char_length(to_name) <= 40),
  cents integer not null check (cents > 0 and cents <= 100000000),
  paid_on date not null default current_date,
  method text not null default '' check (char_length(method) <= 40),
  note text not null default '' check (char_length(note) <= 200),
  created_by text not null default '' check (char_length(created_by) <= 40),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (from_person <> to_person)
);
create index if not exists expenses_spent_on_idx on public.expenses (spent_on);
create index if not exists expense_shares_person_idx on public.expense_shares (person);

alter table public.expenses enable row level security;
alter table public.expense_shares enable row level security;
alter table public.payments enable row level security;
create policy "public read" on public.expenses for select to anon, authenticated using (true);
create policy "public insert" on public.expenses for insert to anon, authenticated with check (true);
create policy "public update" on public.expenses for update to anon, authenticated using (true) with check (true);
create policy "public delete" on public.expenses for delete to anon, authenticated using (true);
create policy "public read" on public.expense_shares for select to anon, authenticated using (true);
create policy "public insert" on public.expense_shares for insert to anon, authenticated with check (true);
create policy "public update" on public.expense_shares for update to anon, authenticated using (true) with check (true);
create policy "public delete" on public.expense_shares for delete to anon, authenticated using (true);
create policy "public read" on public.payments for select to anon, authenticated using (true);
create policy "public insert" on public.payments for insert to anon, authenticated with check (true);
create policy "public update" on public.payments for update to anon, authenticated using (true) with check (true);
create policy "public delete" on public.payments for delete to anon, authenticated using (true);
revoke all on public.expenses, public.expense_shares, public.payments from anon, authenticated;
grant select, delete on public.expenses, public.expense_shares, public.payments to anon, authenticated;
grant insert (description, merchant, total_cents, tax_cents, tip_cents, spent_on, paid_by, paid_by_name, schedule_item_id, receipt_path, ocr, ocr_engine, note, created_by, updated_by)
  on public.expenses to anon, authenticated;
grant update (description, merchant, total_cents, tax_cents, tip_cents, spent_on, paid_by, paid_by_name, schedule_item_id, receipt_path, ocr, ocr_engine, note, updated_by, deleted_at)
  on public.expenses to anon, authenticated;
grant insert (expense_id, person, person_name, cents) on public.expense_shares to anon, authenticated;
grant update (person, person_name, cents) on public.expense_shares to anon, authenticated;
grant insert (from_person, from_name, to_person, to_name, cents, paid_on, method, note, created_by) on public.payments to anon, authenticated;
grant update (from_person, from_name, to_person, to_name, cents, paid_on, method, note, deleted_at) on public.payments to anon, authenticated;
alter publication supabase_realtime add table public.expenses, public.expense_shares, public.payments;

-- Keep the tables small (same idea as the 500-place cap).
create or replace function public.cap_rows() returns trigger language plpgsql as $$
declare n int;
begin
  execute format('select count(*) from %I.%I', tg_table_schema, tg_table_name) into n;
  if n >= tg_argv[0]::int then raise exception '% is full', tg_table_name; end if;
  return new;
end $$;
drop trigger if exists expenses_cap on public.expenses;
create trigger expenses_cap before insert on public.expenses for each row execute function public.cap_rows('2000');
drop trigger if exists payments_cap on public.payments;
create trigger payments_cap before insert on public.payments for each row execute function public.cap_rows('2000');
drop trigger if exists place_checks_cap on public.place_checks;
create trigger place_checks_cap before insert on public.place_checks for each row execute function public.cap_rows('2000');

-- Merging devices now carries money across too.
create or replace function public.merge_device(p_from text, p_to text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_from is null or p_to is null or p_from = p_to
     or char_length(p_from) not between 6 and 64 or char_length(p_to) not between 6 and 64 then
    raise exception 'bad device ids';
  end if;
  if not exists (select 1 from public.people where device_id = p_to) then
    raise exception 'unknown device';
  end if;
  update public.votes v set voter_id = p_to
   where v.voter_id = p_from
     and not exists (select 1 from public.votes x where x.place_id = v.place_id and x.voter_id = p_to);
  delete from public.votes where voter_id = p_from;
  update public.comments set author_id = p_to where author_id = p_from;
  update public.expenses set paid_by = p_to where paid_by = p_from;
  -- shares: if both devices had a share of the same expense, add them together
  update public.expense_shares s set cents = s.cents + f.cents
    from public.expense_shares f where f.expense_id = s.expense_id and f.person = p_from and s.person = p_to;
  delete from public.expense_shares f where f.person = p_from
    and exists (select 1 from public.expense_shares s where s.expense_id = f.expense_id and s.person = p_to);
  update public.expense_shares set person = p_to where person = p_from;
  update public.payments set from_person = p_to where from_person = p_from and to_person <> p_to;
  update public.payments set to_person = p_to where to_person = p_from and from_person <> p_to;
  delete from public.payments where from_person = to_person;
  delete from public.people where device_id = p_from;
  update public.people set updated_at = now() where device_id = p_to;
end $$;

-- ---------- receipt photos ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', true, 8388608, array['image/jpeg','image/png','image/webp','image/heic'])
on conflict (id) do update set public = true, file_size_limit = 8388608, allowed_mime_types = array['image/jpeg','image/png','image/webp','image/heic'];
create policy "receipts public read" on storage.objects for select to anon, authenticated using (bucket_id = 'receipts');
create policy "receipts upload" on storage.objects for insert to anon, authenticated with check (bucket_id = 'receipts');
create policy "receipts delete" on storage.objects for delete to anon, authenticated using (bucket_id = 'receipts');

-- ---------- client error reports ----------
create table if not exists public.client_errors (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  kind text not null default '' check (char_length(kind) <= 20),
  message text not null default '' check (char_length(message) <= 500),
  stack text not null default '' check (char_length(stack) <= 2000),
  page text not null default '' check (char_length(page) <= 40),
  build text not null default '' check (char_length(build) <= 40),
  who text not null default '' check (char_length(who) <= 40),
  ua text not null default '' check (char_length(ua) <= 200),
  online boolean
);
alter table public.client_errors enable row level security;
create policy "public insert" on public.client_errors for insert to anon, authenticated with check (true);
revoke all on public.client_errors from anon, authenticated;
grant insert (kind, message, stack, page, build, who, ua, online) on public.client_errors to anon, authenticated;
-- write-only for visitors; read it in the Supabase dashboard. Keep the newest 5000.
create or replace function public.trim_client_errors() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.client_errors where id < (select coalesce(max(id),0) - 5000 from public.client_errors);
  return null;
end $$;
drop trigger if exists client_errors_trim on public.client_errors;
create trigger client_errors_trim after insert on public.client_errors for each statement execute function public.trim_client_errors();

-- ---------- edge-function lookup cap (per UTC day) ----------
create table if not exists public.api_usage (
  day date primary key,
  lookups integer not null default 0,
  routes integer not null default 0,
  ocr integer not null default 0
);
alter table public.api_usage enable row level security;   -- service role only
