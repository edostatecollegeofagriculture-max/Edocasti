import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT jsonb_pretty(x) AS audit_entry
      FROM public.ecasti_application_state s
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(s.state->'auditLogs') = 'array'
          THEN s.state->'auditLogs'
          ELSE '[]'::jsonb
        END
      ) x
      WHERE x::text LIKE '%30000%'
    `);

    console.log(r.rows);
  } finally {
    c.release();
  }
}

main().catch(console.error);
