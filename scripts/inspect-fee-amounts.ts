import { getPgClient } from "../server/neon";

async function main() {
  const client = await getPgClient();
  if (!client) {
    console.log("PostgreSQL connection unavailable.");
    return;
  }

  try {
    console.log("\n=== FEE CATALOG ===");
    const catalog = await client.query(
      "SELECT fee_code, name, amount, fee_type, category, is_active FROM fee_catalog ORDER BY name"
    );
    console.table(catalog.rows);

    console.log("\n=== SCHEDULE FEE ITEMS ===");
    const schedules = await client.query(`
      SELECT
        s.session,
        s.level,
        s.status,
        s.is_active,
        i.fee_name_snapshot,
        i.fee_type_snapshot,
        i.base_amount_snapshot,
        i.amount_override,
        COALESCE(i.amount_override, i.base_amount_snapshot) AS effective_amount
      FROM program_fee_schedule s
      JOIN program_fee_schedule_items i ON i.schedule_id = s.id
      ORDER BY s.session, s.level, i.fee_name_snapshot
      LIMIT 100
    `);
    console.table(schedules.rows);
  } finally {
    client.release();
  }
}

main().catch(console.error);
