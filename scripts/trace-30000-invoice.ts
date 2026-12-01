import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT
        p->>'invoiceId' AS invoice_id,
        p->>'amount' AS payment_amount,
        p->>'status' AS payment_status,
        i.key AS invoice_section,
        i.item->>'amount' AS invoice_amount,
        i.item->>'description' AS invoice_description,
        i.item->>'status' AS invoice_status
      FROM public.ecasti_application_state s
      CROSS JOIN LATERAL jsonb_array_elements(s.state->'payments') p
      LEFT JOIN LATERAL (
        SELECT 'invoices' AS key, x AS item
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(s.state->'invoices') = 'array'
          THEN s.state->'invoices' ELSE '[]'::jsonb END
        ) x
        WHERE x->>'id' = p->>'invoiceId'
      ) i ON true
      WHERE p->>'amount' = '30000'
    `);

    console.table(r.rows);
  } finally {
    c.release();
  }
}

main().catch(console.error);
