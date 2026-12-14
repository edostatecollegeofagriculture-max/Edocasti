const { neonPool } = require("../server/neon");
(async () => {
  const r = await neonPool.query(
    "SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = ANY($2) ORDER BY table_name, ordinal_position",
    ["public", ["fee_catalog", "program_fee_schedule", "program_fee_schedule_items"]]
  );
  console.table(r.rows);
})().catch(e => console.error(e.message)).finally(() => neonPool.end());

