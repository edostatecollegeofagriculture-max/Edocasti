import { getPgClient } from "../server/neon";

async function main() {
  const client = await getPgClient();
  if (!client) return console.log("Database unavailable.");

  try {
    const r = await client.query(
      "SELECT fee_name_snapshot, session, level, source, amount_due, COUNT(*) AS records FROM student_fee_obligations GROUP BY fee_name_snapshot, session, level, source, amount_due ORDER BY amount_due DESC LIMIT 40"
    );
    console.table(r.rows);
  } finally {
    client.release();
  }
}

main().catch(console.error);
