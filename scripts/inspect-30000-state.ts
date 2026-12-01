import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT
        key,
        value
      FROM public.ecasti_application_state,
      LATERAL jsonb_each(state) AS entry(key, value)
      WHERE value::text LIKE '%30000%'
         OR value::text LIKE '%30,000%'
    `);

    console.log("STATE SECTIONS CONTAINING 30000:");
    console.log(r.rows.map(x => x.key));
  } finally {
    c.release();
  }
}

main().catch(console.error);
