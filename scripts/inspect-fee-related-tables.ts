import { getPgClient } from "../server/neon";

async function main() {
  const client = await getPgClient();
  if (!client) return console.log("Database unavailable.");

  try {
    const r = await client.query(
      "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND (table_name ILIKE '%fee%' OR table_name ILIKE '%obligation%' OR table_name ILIKE '%invoice%') ORDER BY table_name, ordinal_position"
    );
    console.table(r.rows);
  } finally {
    client.release();
  }
}

main().catch(console.error);
