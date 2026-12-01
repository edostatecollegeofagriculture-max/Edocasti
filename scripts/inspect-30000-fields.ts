import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT jsonb_object_keys(item) AS field_name
      FROM public.ecasti_application_state,
      LATERAL jsonb_array_elements(state->'payments') AS item
      WHERE item::text LIKE '%30000%'
         OR item::text LIKE '%30,000%'
    `);

    console.log("PAYMENT FIELD NAMES:");
    console.log([...new Set(r.rows.map(x => x.field_name))]);
  } finally {
    c.release();
  }
}

main().catch(console.error);
