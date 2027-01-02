-- First-time Messenger / Instagram settings inserts run through the API service role.
-- auth.uid() can be a non-user UUID in that path, which fails
-- company_*_settings_updated_by_fkey. Keep updated_by only when it is a real auth user.

do $$
declare
  def text;
  safe_uid constant text := '(select u.id from auth.users u where u.id = auth.uid())';
begin
  select pg_get_functiondef(
    'internal.upsert_company_messenger_settings(uuid,boolean,text,text,text,text,text,text)'::regprocedure
  ) into def;
  if def is null then
    raise exception 'internal.upsert_company_messenger_settings is missing';
  end if;
  if position(safe_uid in def) = 0 then
    execute replace(def, 'auth.uid()', safe_uid);
  end if;

  select pg_get_functiondef(
    'internal.upsert_company_instagram_settings(uuid,boolean,text,text,text,text,text,text,text)'::regprocedure
  ) into def;
  if def is null then
    raise exception 'internal.upsert_company_instagram_settings is missing';
  end if;
  if position(safe_uid in def) = 0 then
    execute replace(def, 'auth.uid()', safe_uid);
  end if;
end;
$$;
