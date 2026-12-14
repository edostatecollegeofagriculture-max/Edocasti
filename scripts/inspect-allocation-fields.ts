import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT DISTINCT jsonb_object_keys(a) AS field_name
      FROM public.ecasti_application_state s,
      LATERAL jsonb_array_elements(s.state->'studentPaymentAllocations') a
      WHERE a->>'invoiceId' = 'inv-1796048710303'
    `);

    console.log("ALLOCATION FIELD NAMES:");
    console.log(r.rows.map(x => x.field_name));
  } finally {
    c.release();
  }
}

main().catch(console.error);
