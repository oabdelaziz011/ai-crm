/**
 * Local-only: apply migration 553, keep published burger extras, and add تربل.
 */
import pg from "../lib/db/node_modules/pg/lib/index.js";
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "553",
  migrationFile: "553_restaurant_pos_draft_adjustments.sql",
  verifySql: async (c) => {
    const permission = await c.query(
      "select 1 from public.permissions where code = 'restaurant.pos.adjust'",
    );
    const columns = await c.query(`
      select column_name
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'restaurant_carts'
        and column_name in ('pos_discount_amount', 'pos_tax_percent')
    `);
    return {
      hasAdjustPermission: (permission.rowCount ?? 0) > 0,
      hasAdjustmentColumns: (columns.rowCount ?? 0) === 2,
    };
  },
});

const connectionString =
  process.env.DATABASE_URL?.trim() || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (!/127\.0\.0\.1|localhost/.test(connectionString)) {
  throw new Error("Refusing to update published menu sizes against a non-local database.");
}
const c = new pg.Client({ connectionString });
await c.connect();
try {
  const inserted = await c.query(`
    insert into public.restaurant_variants (
      company_id, group_id, name, price_delta, is_available, sort_order
    )
    select g.company_id, g.id, 'تربل', 40.00, true, coalesce((
      select max(v.sort_order) + 1 from public.restaurant_variants v where v.group_id = g.id
    ), 0)
    from public.restaurant_menu_versions mv
    join public.restaurant_item_profiles ip on ip.menu_version_id = mv.id and ip.is_published = true
    join public.catalog_products p on p.id = ip.product_id
    join public.restaurant_variant_groups g on g.product_id = p.id and g.company_id = p.company_id
    where mv.status = 'published'
      and p.name = 'Validation Burger'
      and not exists (
        select 1
        from public.restaurant_variants existing
        where existing.group_id = g.id
          and existing.name = 'تربل'
      )
    returning name, price_delta
  `);
  const sizes = await c.query(`
    select v.name
    from public.restaurant_menu_versions mv
    join public.restaurant_item_profiles ip on ip.menu_version_id = mv.id and ip.is_published = true
    join public.catalog_products p on p.id = ip.product_id
    join public.restaurant_variant_groups g on g.product_id = p.id
    join public.restaurant_variants v on v.group_id = g.id
    where mv.status = 'published' and p.name = 'Validation Burger'
    order by v.sort_order, v.name
  `);
  const extras = await c.query(`
    select m.name
    from public.restaurant_menu_versions mv
    join public.restaurant_item_profiles ip on ip.menu_version_id = mv.id and ip.is_published = true
    join public.catalog_products p on p.id = ip.product_id
    join public.restaurant_modifier_groups g on g.product_id = p.id
    join public.restaurant_modifiers m on m.group_id = g.id
    where mv.status = 'published' and p.name = 'Validation Burger'
    order by m.name
  `);
  console.log(JSON.stringify({
    addedTriple: inserted.rowCount ?? 0,
    publishedSizes: sizes.rows.map((row) => row.name),
    publishedExtras: extras.rows.map((row) => row.name),
  }, null, 2));
} finally {
  await c.end();
}
