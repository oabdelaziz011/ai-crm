-- Restaurant menu stays available when the website shop or order button is on,
-- even if the homepage restaurant section is hidden.

create or replace function internal.restaurant_website_section_enabled(p_sections jsonb)
returns boolean
language sql
immutable
as $$
  select coalesce((p_sections->>'restaurant')::boolean, false)
      or coalesce((p_sections->>'restaurant_menu')::boolean, false);
$$;

create or replace function internal.restaurant_website_commerce_enabled(p_company_id uuid, p_sections jsonb)
returns boolean
language sql
stable
security definer
set search_path = public, internal
as $$
  select internal.restaurant_website_section_enabled(p_sections)
      or exists (
        select 1
        from public.web_presence_pages p
        where p.company_id = p_company_id
          and (
            coalesce((p.content #>> '{shop,enabled}')::boolean, false)
            or coalesce((p.content #>> '{restaurant,orderButton,enabled}')::boolean, false)
            or coalesce(p.content #>> '{hero,primaryAction}', '') = 'restaurant'
            or coalesce(p.content #>> '{hero,secondaryAction}', '') = 'restaurant'
          )
      );
$$;

revoke all on function internal.restaurant_website_commerce_enabled(uuid, jsonb) from public, anon, authenticated;
grant execute on function internal.restaurant_website_commerce_enabled(uuid, jsonb) to service_role;

do $$
declare
  def text;
begin
  def := pg_get_functiondef('public.website_public_restaurant_menu(text,text,uuid)'::regprocedure);
  if position('restaurant_website_commerce_enabled' in def) = 0 then
    def := replace(
      def,
      'if not internal.restaurant_website_section_enabled(v_ctx.sections) then',
      'if not internal.restaurant_website_commerce_enabled(v_ctx.company_id, v_ctx.sections) then'
    );
    execute def;
  end if;

  def := pg_get_functiondef('public.restaurant_website_service_context(text)'::regprocedure);
  if position('restaurant_website_commerce_enabled' in def) = 0 then
    def := replace(
      def,
      'if not internal.restaurant_website_section_enabled(v_ctx.sections) then',
      'if not internal.restaurant_website_commerce_enabled(v_ctx.company_id, v_ctx.sections) then'
    );
    execute def;
  end if;
end
$$;
