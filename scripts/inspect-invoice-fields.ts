import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT jsonb_object_keys(item) AS field_name
      FROM public.ecasti_application_state,
      LATERAL jsonb_array_elements(state->'invoices') AS item
      WHERE item->>'id' = 'inv-1796048710303'
    `);

    console.log("INVOICE FIELD NAMES:");
    console.log(r.rows.map(x => x.field_name));
  } finally {
    c.release();
  }
}

main().catch(console.error);
