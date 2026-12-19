-- Company hosts must be derived from the company name.
-- Arabic names were stripped to an empty label and fell back to company, company-2, company-3.
-- Latin host labels stay required. The previous fallback host keeps resolving and redirects.

alter table public.companies
  add column if not exists previous_subdomain text;

create unique index if not exists companies_previous_subdomain_unique
  on public.companies (lower(previous_subdomain))
  where previous_subdomain is not null;

create or replace function public.transliterate_company_subdomain_source(p_value text)
returns text
language plpgsql
immutable
as $$
declare
  v text := coalesce(p_value, '');
  out text := '';
  ch text;
  i integer;
begin
  for i in 1..char_length(v) loop
    ch := substr(v, i, 1);
    out := out || case ch
      when 'ا' then 'a' when 'أ' then 'a' when 'إ' then 'i' when 'آ' then 'a' when 'ٱ' then 'a' when 'ى' then 'a'
      when 'ب' then 'b'
      when 'ت' then 't' when 'ة' then 't'
      when 'ث' then 'th'
      when 'ج' then 'j'
      when 'ح' then 'h'
      when 'خ' then 'kh'
      when 'د' then 'd'
      when 'ذ' then 'dh'
      when 'ر' then 'r'
      when 'ز' then 'z'
      when 'س' then 's'
      when 'ش' then 'sh'
      when 'ص' then 's'
      when 'ض' then 'd'
      when 'ط' then 't'
      when 'ظ' then 'z'
      when 'ع' then 'a'
      when 'غ' then 'gh'
      when 'ف' then 'f'
      when 'ق' then 'q'
      when 'ك' then 'k'
      when 'ل' then 'l'
      when 'م' then 'm'
      when 'ن' then 'n'
      when 'ه' then 'h'
      when 'و' then 'w'
      when 'ي' then 'y'
      when 'ئ' then '' when 'ؤ' then '' when 'ء' then '' when 'ـ' then ''
      when 'ً' then '' when 'ٌ' then '' when 'ٍ' then '' when 'َ' then '' when 'ُ' then ''
      when 'ِ' then '' when 'ّ' then '' when 'ْ' then '' when 'ٰ' then ''
      when '٠' then '0' when '١' then '1' when '٢' then '2' when '٣' then '3' when '٤' then '4'
      when '٥' then '5' when '٦' then '6' when '٧' then '7' when '٨' then '8' when '٩' then '9'
      else ch
    end;
  end loop;
  return out;
end;
$$;

create or replace function public.normalize_company_subdomain(p_value text)
returns text
language plpgsql
immutable
as $$
declare
  v text;
  reserved text[] := array[
    'app','api','admin','www','mail','smtp','ftp','localhost','valueor','platform',
    'support','billing','webhook','webhooks','static','cdn','status','docs','help',
    'auth','login','dashboard','superadmin','root','ns1','ns2','staging','test','dev',
    'supabase'
  ];
begin
  v := lower(trim(public.transliterate_company_subdomain_source(p_value)));
  v := regexp_replace(v, '[^a-z0-9]+', '-', 'g');
  v := regexp_replace(v, '(^-+|-+$)', '', 'g');
  v := left(v, 40);
  v := regexp_replace(v, '-+$', '', 'g');
  if v is null or length(v) < 3 then
    return null;
  end if;
  if v = any (reserved) then
    return null;
  end if;
  if v !~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$' then
    return null;
  end if;
  return v;
end;
$$;

create or replace function public.allocate_company_subdomain(p_name text, p_exclude uuid default null)
returns text
language plpgsql
as $$
declare
  base text;
  candidate text;
  n integer := 2;
begin
  perform pg_advisory_xact_lock(hashtext('company_subdomain'));
  base := public.normalize_company_subdomain(p_name);
  if base is null then
    base := 'company';
  end if;
  candidate := base;
  while exists (
    select 1
    from public.companies c
    where (
        lower(c.subdomain) = candidate
        or lower(coalesce(c.previous_subdomain, '')) = candidate
      )
      and (p_exclude is null or c.id <> p_exclude)
  ) loop
    candidate := left(base, 36) || '-' || n::text;
    n := n + 1;
    if n > 100 then
      raise exception 'subdomain_collision';
    end if;
  end loop;
  return candidate;
end;
$$;

create or replace function public.resolve_company_by_host(p_host text)
returns table (
  company_id uuid,
  subdomain text,
  status text,
  reason text
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_host text := lower(split_part(trim(coalesce(p_host, '')), ':', 1));
  v_label text;
  v_root text;
  v_reserved text[] := array[
    'app','api','admin','www','mail','smtp','ftp','localhost','valueor','platform',
    'support','billing','webhook','webhooks','static','cdn','status','docs','help',
    'auth','login','dashboard','superadmin','root','ns1','ns2','staging','test','dev',
    'supabase'
  ];
begin
  if v_host in ('', 'localhost', '127.0.0.1', '[::1]') then
    return query select null::uuid, null::text, null::text, 'platform'::text;
    return;
  end if;

  if v_host = 'valueor.org' or v_host like '%.localhost' or v_host like '%.valueor.org' then
    if v_host like '%.localhost' then
      v_root := 'localhost';
    elsif v_host = 'valueor.org' then
      return query select null::uuid, null::text, null::text, 'platform'::text;
      return;
    else
      v_root := 'valueor.org';
    end if;
    v_label := left(v_host, length(v_host) - length(v_root) - 1);
    if v_label like '%.%' or v_label = any (v_reserved) or v_label in ('app', 'www') then
      return query select null::uuid, null::text, null::text, 'platform'::text;
      return;
    end if;
    return query
      select c.id, c.subdomain, c.status,
        case
          when c.id is null then 'unknown_host'
          when c.status = 'Suspended' then 'inactive'
          when coalesce(c.approval_status, '') = 'rejected' then 'inactive'
          when coalesce(c.subdomain_status, '') <> 'assigned' then 'unprovisioned'
          else 'ok'
        end
      from (select 1) seed
      left join lateral (
        select matched.*
        from public.companies matched
        where lower(matched.subdomain) = v_label
        union all
        select matched.*
        from public.companies matched
        where lower(coalesce(matched.previous_subdomain, '')) = v_label
          and not exists (
            select 1 from public.companies current_host
            where lower(current_host.subdomain) = v_label
          )
        limit 1
      ) c on true;
    return;
  end if;

  return query select null::uuid, null::text, null::text, 'ignore'::text;
end;
$$;

create or replace function public.resolve_public_company_host(p_host text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row record;
  v_host text := lower(split_part(trim(coalesce(p_host, '')), ':', 1));
  v_label text;
begin
  select * into v_row from public.resolve_company_by_host(p_host) limit 1;
  if v_row.reason = 'ok' and v_row.subdomain is not null then
    if v_host like '%.localhost' then
      v_label := left(v_host, length(v_host) - length('localhost') - 1);
    elsif v_host like '%.valueor.org' then
      v_label := left(v_host, length(v_host) - length('valueor.org') - 1);
    end if;
    if v_label is not null and lower(v_row.subdomain) <> v_label then
      return 'redirect:' || v_row.subdomain;
    end if;
  end if;
  return coalesce(v_row.reason, 'ignore');
end;
$$;

create or replace function public.assert_tenant_host_access(p_host text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row record;
  v_uid uuid := auth.uid();
  v_company uuid;
  v_host text := lower(split_part(trim(coalesce(p_host, '')), ':', 1));
  v_label text;
begin
  select * into v_row from public.resolve_company_by_host(p_host) limit 1;
  if v_row.reason in ('platform', 'ignore') then
    return v_row.reason;
  end if;
  if v_row.reason in ('unknown_host', 'inactive', 'unprovisioned') then
    return v_row.reason;
  end if;
  if v_host like '%.localhost' then
    v_label := left(v_host, length(v_host) - length('localhost') - 1);
  elsif v_host like '%.valueor.org' then
    v_label := left(v_host, length(v_host) - length('valueor.org') - 1);
  end if;
  if v_row.reason = 'ok' and v_label is not null and lower(v_row.subdomain) <> v_label then
    return 'redirect:' || v_row.subdomain;
  end if;
  if v_uid is null then
    return 'unauthenticated';
  end if;

  select p.company_id into v_company
  from public.profiles p
  where p.id = v_uid or p.user_id = v_uid
  order by case when p.id = v_uid then 0 else 1 end
  limit 1;

  if v_company = v_row.company_id
     or (
       public.is_super_admin() and exists (
         select 1
         from public.platform_admin_contexts ctx
         where ctx.actor_id = v_uid
           and ctx.company_id = v_row.company_id
           and ctx.revoked_at is null
           and ctx.expires_at > now()
       )
     ) then
    return 'ok';
  end if;

  return 'forbidden';
end;
$$;

do $$
declare
  r record;
  v_next text;
begin
  for r in
    select id, name, subdomain
    from public.companies
    where subdomain ~ '^company(-[0-9]+)?$'
    order by created_at, id
  loop
    if public.normalize_company_subdomain(r.name) is null then
      continue;
    end if;
    v_next := public.allocate_company_subdomain(r.name, r.id);
    if v_next is null or v_next = r.subdomain or v_next ~ '^company(-[0-9]+)?$' then
      continue;
    end if;
    update public.companies
    set previous_subdomain = r.subdomain,
        subdomain = v_next,
        subdomain_status = 'assigned'
    where id = r.id
      and subdomain = r.subdomain;
  end loop;
end $$;

revoke all on function public.transliterate_company_subdomain_source(text) from public, anon;
revoke all on function public.normalize_company_subdomain(text) from public, anon;
revoke all on function public.allocate_company_subdomain(text, uuid) from public, anon;
