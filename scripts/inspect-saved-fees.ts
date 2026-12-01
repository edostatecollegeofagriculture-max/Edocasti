import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT
        item->>'id' AS id,
        item->>'title' AS title,
        item->>'category' AS category,
        item->>'amount' AS amount,
        item->>'programmeId' AS programme_id,
        item->>'level' AS level,
        item->>'session' AS session
      FROM public.ecasti_application_state,
      LATERAL jsonb_array_elements(state->'feeSchedules') AS item
    `);
    console.table(r.rows);
  } finally {
    c.release();
  }
}

main().catch(console.error);
