import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT
        o->>'fee_name_snapshot' AS fee_name,
        o->>'amount_due' AS amount_due,
        o->>'amount_paid' AS amount_paid,
        o->>'balance' AS balance,
        o->>'status' AS status,
        o->>'source' AS source
      FROM public.ecasti_application_state s
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE
          WHEN jsonb_typeof(s.state->'studentFeeObligations') = 'array'
          THEN s.state->'studentFeeObligations'
          ELSE '[]'::jsonb
        END
      ) o
      WHERE o->>'studentId' = (
        SELECT i->>'studentId'
        FROM jsonb_array_elements(s.state->'invoices') i
        WHERE i->>'id' = 'inv-1796048710303'
      )
    `);

    console.table(r.rows);
  } finally {
    c.release();
  }
}

main().catch(console.error);
