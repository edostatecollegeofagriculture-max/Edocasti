import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT
        i->>'amount' AS invoice_amount,
        i->>'amountPaid' AS invoice_amount_paid,
        i->>'legacyCredit' AS legacy_credit,
        i->>'includesAcceptance' AS includes_acceptance,
        i->>'isConsolidatedGrouping' AS consolidated,
        (
          SELECT COUNT(*)::int
          FROM jsonb_array_elements(s.state->'payments') p
          WHERE p->>'invoiceId' = i->>'id'
        ) AS linked_payment_count,
        (
          SELECT COALESCE(SUM((p->>'amount')::numeric), 0)
          FROM jsonb_array_elements(s.state->'payments') p
          WHERE p->>'invoiceId' = i->>'id'
            AND p->>'status' = 'VERIFIED'
        ) AS verified_payment_total
      FROM public.ecasti_application_state s,
      LATERAL jsonb_array_elements(s.state->'invoices') i
      WHERE i->>'id' = 'inv-1796048710303'
    `);

    console.table(r.rows);
  } finally {
    c.release();
  }
}

main().catch(console.error);
