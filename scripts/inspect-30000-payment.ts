import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT
        item->>'type' AS type,
        item->>'description' AS description,
        item->>'status' AS status,
        item->>'amount' AS amount,
        item->>'feeName' AS fee_name,
        item->>'category' AS category
      FROM public.ecasti_application_state,
      LATERAL jsonb_array_elements(state->'payments') AS item
      WHERE item::text LIKE '%30000%'
         OR item::text LIKE '%30,000%'
    `);

    console.table(r.rows);
  } finally {
    c.release();
  }
}

main().catch(console.error);
