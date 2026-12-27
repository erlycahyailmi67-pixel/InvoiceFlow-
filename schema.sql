-- Jalankan sekali di Supabase > SQL Editor (project baru)
create table public.users (
  id uuid primary key references auth.users on delete cascade,
  name text, email text, phone text, created_at timestamptz not null default now()
);
create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users on delete cascade,
  share_token uuid not null unique default gen_random_uuid(),
  business_name text not null, business_email text, business_phone text,
  invoice_number text not null,
  client_name text not null check (trim(client_name) <> ''), client_email text, client_phone text,
  issue_date date not null, due_date date not null,
  subtotal numeric not null default 0, total numeric not null default 0,
  status text not null default 'pending' check (status in ('pending','paid')), -- overdue dihitung otomatis
  notes text, payment_instructions text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (user_id, invoice_number)
);
create table public.invoice_items (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices on delete cascade,
  description text not null check (trim(description) <> ''),
  quantity numeric not null check (quantity > 0),
  unit_price numeric not null check (unit_price >= 0),
  subtotal numeric not null
);
-- Kuota tidak berkurang saat invoice dihapus
create table public.invoice_usage (user_id uuid references public.users on delete cascade, month text, used int not null, primary key (user_id, month));

alter table public.users enable row level security;
alter table public.invoices enable row level security;
alter table public.invoice_items enable row level security;
alter table public.invoice_usage enable row level security;
revoke all on public.users, public.invoices, public.invoice_items, public.invoice_usage from anon, authenticated;
grant select on public.users, public.invoices, public.invoice_items, public.invoice_usage to authenticated;
grant delete on public.invoices to authenticated;
grant update (status) on public.invoices to authenticated;
create policy own on public.users for select using (id = auth.uid());
create policy own on public.invoices for all using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own on public.invoice_items for select using (exists (select 1 from public.invoices i where i.id = invoice_id and i.user_id = auth.uid()));
create policy own on public.invoice_usage for select using (user_id = auth.uid());

-- Simpan invoice + item dalam satu transaksi; total dihitung di server
create function public.save_invoice(p_id uuid, p jsonb, p_items jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); inv uuid := p_id; n int; sum_ numeric;
begin
  if uid is null then raise exception 'NOT_LOGGED_IN'; end if;
  if coalesce(jsonb_array_length(p_items), 0) = 0 then raise exception 'NO_ITEMS'; end if;
  insert into users (id, name, email, phone)
    select id, raw_user_meta_data->>'name', email, raw_user_meta_data->>'phone' from auth.users where id = uid
    on conflict (id) do nothing;
  if inv is null then
    insert into invoice_usage values (uid, to_char(now() at time zone 'Asia/Jakarta', 'YYYY-MM'), 1)
      on conflict (user_id, month) do update set used = invoice_usage.used + 1
      returning used into n;
    if n > 5 then raise exception 'FREE_LIMIT'; end if;
    insert into invoices (user_id, business_name, invoice_number, client_name, issue_date, due_date)
      values (uid, p->>'business_name', p->>'invoice_number', p->>'client_name', (p->>'issue_date')::date, (p->>'due_date')::date)
      returning id into inv;
  end if;
  update invoices set business_name = p->>'business_name', business_email = p->>'business_email', business_phone = p->>'business_phone',
    invoice_number = p->>'invoice_number', client_name = p->>'client_name', client_email = p->>'client_email', client_phone = p->>'client_phone',
    issue_date = (p->>'issue_date')::date, due_date = (p->>'due_date')::date, notes = p->>'notes',
    payment_instructions = p->>'payment_instructions', updated_at = now()
    where id = inv and user_id = uid;
  if not found then raise exception 'NOT_FOUND'; end if;
  delete from invoice_items where invoice_id = inv;
  insert into invoice_items (invoice_id, description, quantity, unit_price, subtotal)
    select inv, x.description, x.quantity, x.unit_price, round(x.quantity * x.unit_price)
    from jsonb_to_recordset(p_items) as x(description text, quantity numeric, unit_price numeric);
  select sum(subtotal) into sum_ from invoice_items where invoice_id = inv;
  update invoices set subtotal = sum_, total = sum_ where id = inv;
  return inv;
end $$;

-- Halaman publik: hanya satu invoice sesuai token
create function public.get_public_invoice(p_token uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select (to_jsonb(i) - 'id' - 'user_id' - 'share_token' - 'client_email' - 'client_phone') ||
    jsonb_build_object('invoice_items', (select jsonb_agg(to_jsonb(t) - 'id' - 'invoice_id') from invoice_items t where t.invoice_id = i.id))
  from invoices i where share_token = p_token
$$;
revoke execute on function public.save_invoice from public, anon;
grant execute on function public.save_invoice to authenticated;
grant execute on function public.get_public_invoice to anon, authenticated;
