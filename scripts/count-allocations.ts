import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT
        jsonb_array_length(
          CASE
            WHEN jsonb_typeof(state->'studentPaymentAllocations') = 'array'
            THEN state->'studentPaymentAllocations'
            ELSE '[]'::jsonb
          END
        ) AS allocation_count
      FROM public.ecasti_application_state
    `);

    console.log("ALLOCATION COUNT:", r.rows);
  } finally {
    c.release();
  }
}

main().catch(console.error);
