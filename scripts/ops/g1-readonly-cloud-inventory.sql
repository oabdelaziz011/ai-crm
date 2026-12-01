-- ValueOR G1 — ONE paste / ONE run in Supabase SQL Editor (READ ONLY)
-- Dashboard: https://supabase.com/dashboard/project/lfbtnskmvibikalsxwsm/sql/new
-- Returns a single JSON row. Share that JSON only (no emails/hashes/paths/secrets).
-- No INSERT/UPDATE/DELETE/DDL.

select jsonb_build_object(
  'gate', 'G1',
  'mode', 'read_only',
  'captured_at_utc', timezone('utc', now()),
  'database', (
    select jsonb_build_object(
      'name', current_database(),
      'size_pretty', pg_size_pretty(pg_database_size(current_database())),
      'size_bytes', pg_database_size(current_database())::bigint,
      'table_count', (
        select count(*)::int
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where c.relkind = 'r'
          and n.nspname not in ('pg_catalog', 'information_schema')
      )
    )
  ),
  'top20_tables', coalesce((
    select jsonb_agg(to_jsonb(t) order by t.total_bytes desc)
    from (
      select n.nspname as schema,
             c.relname as table_name,
             pg_table_size(c.oid)::bigint as table_heap_bytes,
             pg_size_pretty(pg_table_size(c.oid)) as table_heap_pretty,
             pg_indexes_size(c.oid)::bigint as indexes_bytes,
             pg_size_pretty(pg_indexes_size(c.oid)) as indexes_pretty,
             pg_total_relation_size(c.oid)::bigint as total_bytes,
             pg_size_pretty(pg_total_relation_size(c.oid)) as total_pretty
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r'
        and n.nspname not in ('pg_catalog', 'information_schema')
      order by pg_total_relation_size(c.oid) desc
      limit 20
    ) t
  ), '[]'::jsonb),
  'storage_buckets', coalesce((
    select jsonb_agg(to_jsonb(s) order by s.bucket_id)
    from (
      select b.id as bucket_id,
             b.public as is_public,
             count(o.id)::int as object_count,
             coalesce(sum(nullif(o.metadata->>'size', '')::bigint), 0)::bigint as bytes_from_metadata,
             pg_size_pretty(
               coalesce(sum(nullif(o.metadata->>'size', '')::bigint), 0)
             ) as size_pretty
      from storage.buckets b
      left join storage.objects o on o.bucket_id = b.id
      group by b.id, b.public
    ) s
  ), '[]'::jsonb),
  'auth', (
    select jsonb_build_object(
      'users_total', (select count(*)::int from auth.users),
      'email_confirmed', (
        select count(*)::int from auth.users where email_confirmed_at is not null
      ),
      'providers', coalesce((
        select jsonb_agg(jsonb_build_object(
          'provider', p.provider,
          'identity_count', p.identity_count
        ) order by p.identity_count desc)
        from (
          select provider, count(*)::int as identity_count
          from auth.identities
          group by provider
        ) p
      ), '[]'::jsonb)
    )
  )
) as g1_inventory;
