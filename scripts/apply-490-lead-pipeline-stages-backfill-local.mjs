/** Local-only: apply migration 490 lead pipeline stages backfill. */
import { applyLocalMigration } from "./_lib-apply-migration-local.mjs";

await applyLocalMigration({
  version: "490",
  migrationFile: "490_lead_pipeline_stages_backfill.sql",
  verifySql: async (c) => {
    const rows = await c.query(
      `select p.name as pipeline, count(s.id)::int as stages
       from public.lead_pipelines p
       left join public.lead_stages s
         on s.pipeline_id = p.id and s.deleted_at is null
       where p.is_default = true and p.deleted_at is null
       group by p.id, p.name
       order by p.name
       limit 10`,
    );
    return { defaultPipelines: rows.rows };
  },
});
