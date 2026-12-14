import { getPgClient } from "../server/neon";
import bcrypt from "bcryptjs";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`${name} is required.`);
  }
  return value;
}

async function main(): Promise<void> {
  if ((process.env.NODE_ENV || "").trim().toLowerCase() === "production") {
    throw new Error("Admin password reset is disabled in production.");
  }
  const expectedDatabase = requiredEnv("EDOCASTI_EXPECTED_DATABASE_NAME").trim();
  const targetEmail = requiredEnv("EDOCASTI_RESET_TARGET_EMAIL")
    .trim()
    .toLowerCase();
  const newPassword = requiredEnv("EDOCASTI_RESET_PASSWORD");

  if (newPassword.length < 12) {
    throw new Error("New password must contain at least 12 characters.");
  }

  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(targetEmail)) {
    throw new Error("Invalid target email.");
  }

  if (expectedDatabase !== "ecasti_staging_db") {
    throw new Error("Admin password reset is restricted to ecasti_staging_db.");
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  const client = await getPgClient();

  if (!client) {
    throw new Error("Verified PostgreSQL connection unavailable.");
  }

  let transactionStarted = false;

  try {
    await client.query("BEGIN");
    transactionStarted = true;

    const read = await client.query(
      `SELECT state, revision
         FROM ecasti_application_state
        WHERE singleton_id = 1
        FOR UPDATE`
    );

    if (read.rows.length !== 1) {
      throw new Error("Expected exactly one application-state row.");
    }

    const revision = Number(read.rows[0].revision);
    if (!Number.isSafeInteger(revision) || revision < 1) {
      throw new Error("Invalid application-state revision.");
    }

    const raw = read.rows[0].state;
    const state = (
      typeof raw === "string" ? JSON.parse(raw) : raw
    ) as Record<string, any>;

    if (!Array.isArray(state?.users)) {
      throw new Error("Invalid users collection.");
    }

    const matches = state.users.filter(
      (u: any) => String(u?.email || "").trim().toLowerCase() === targetEmail
    );

    if (matches.length !== 1) {
      throw new Error("Expected exactly one matching account.");
    }

    matches[0].passwordHash = passwordHash;
    matches[0].failedLoginAttempts = 0;
    matches[0].isLocked = false;

    const update = await client.query(
      `UPDATE ecasti_application_state
          SET state = $1::jsonb,
              revision = revision + 1,
              updated_at = NOW()
        WHERE singleton_id = 1
          AND revision = $2
        RETURNING revision`,
      [JSON.stringify(state), revision]
    );

    if (
      update.rowCount !== 1 ||
      update.rows.length !== 1 ||
      Number(update.rows[0].revision) !== revision + 1
    ) {
      throw new Error("Update or revision verification failed.");
    }

    const verify = await client.query(
      `SELECT state, revision
         FROM ecasti_application_state
        WHERE singleton_id = 1`
    );

    if (
      verify.rows.length !== 1 ||
      Number(verify.rows[0].revision) !== revision + 1
    ) {
      throw new Error("Persisted state verification failed.");
    }

    const persistedRaw = verify.rows[0].state;
    const persisted = (
      typeof persistedRaw === "string"
        ? JSON.parse(persistedRaw)
        : persistedRaw
    ) as Record<string, any>;

    const persistedMatches = (persisted.users || []).filter(
      (u: any) => String(u?.email || "").trim().toLowerCase() === targetEmail
    );

    if (
      persistedMatches.length !== 1 ||
      persistedMatches[0].passwordHash !== passwordHash ||
      persistedMatches[0].failedLoginAttempts !== 0 ||
      persistedMatches[0].isLocked !== false
    ) {
      throw new Error("Persisted account verification failed.");
    }

    await client.query("COMMIT");
    transactionStarted = false;

    console.log("Password reset completed and verified.");
    console.log("Target account:", targetEmail);
    console.log("New revision:", revision + 1);
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error("Rollback failed.", rollbackError);
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

main().catch(error => {
  console.error("[PASSWORD RESET FAILED]", error?.message || "Unknown error.");
  process.exitCode = 1;
});