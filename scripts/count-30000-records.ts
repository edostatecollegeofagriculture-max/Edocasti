import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT
        'payments' AS section,
        COUNT(*)::int AS matching_records
      FROM public.ecasti_application_state,
      LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(state->'payments') = 'array'
        THEN state->'payments' ELSE '[]'::jsonb END
      ) AS item
      WHERE item::text LIKE '%30000%'
         OR item::text LIKE '%30,000%'

      UNION ALL

      SELECT
        'auditLogs',
        COUNT(*)::int
      FROM public.ecasti_application_state,
      LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(state->'auditLogs') = 'array'
        THEN state->'auditLogs' ELSE '[]'::jsonb END
      ) AS item
      WHERE item::text LIKE '%30000%'
         OR item::text LIKE '%30,000%'
    `);

    console.table(r.rows);
  } finally {
    c.release();
  }
}

main().catch(console.error);
