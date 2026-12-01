import { getPgClient } from "../server/neon";

async function main() {
  const c = await getPgClient();
  if (!c) return console.log("Database unavailable");

  try {
    const r = await c.query(`
      SELECT key
      FROM public.ecasti_application_state,
      LATERAL jsonb_object_keys(state) AS entry(key)
      WHERE key ILIKE '%alloc%'
         OR key ILIKE '%invoice%'
         OR key ILIKE '%obligation%'
    `);

    console.log("RELATED STATE SECTIONS:");
    console.log(r.rows.map(x => x.key));
  } finally {
    c.release();
  }
}

main().catch(console.error);
