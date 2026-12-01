import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) {
    console.log("Database unavailable");
    return;
  }

  try {
    const r = await c.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2",
      ["public", "ecasti_application_state"]
    );

    console.log("STATE TABLE:", r.rows);

    if (r.rows.length > 0) {
      const s = await c.query(
        "SELECT COUNT(*)::int AS row_count FROM public.ecasti_application_state"
      );
      console.log("SAVED STATE ROWS:", s.rows);
    }
  } finally {
    c.release();
  }
}

main().catch(console.error);

