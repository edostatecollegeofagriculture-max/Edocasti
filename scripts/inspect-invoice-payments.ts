import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT
        p->>'amount' AS amount,
        p->>'status' AS status,
        p->>'channel' AS channel,
        p->>'paidAt' AS paid_at
      FROM public.ecasti_application_state s,
      LATERAL jsonb_array_elements(s.state->'payments') p
      WHERE p->>'invoiceId' = 'inv-1796048710303'
      ORDER BY p->>'paidAt'
    `);

    console.table(r.rows);
  } finally {
    c.release();
  }
}

main().catch(console.error);
