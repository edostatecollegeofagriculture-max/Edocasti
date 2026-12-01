import { getPgClient } from "../server/neon";

async function main() {
  const client = await getPgClient();
  if (!client) {
    console.log("PostgreSQL connection unavailable.");
    return;
  }

  try {
    const r = await client.query(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = ANY($2) ORDER BY table_name, ordinal_position",
      ["public", ["fee_catalog", "program_fee_schedule", "program_fee_schedule_items"]]
    );
    console.table(r.rows);
  } finally {
    client.release();
  }
}

main().catch(console.error);
