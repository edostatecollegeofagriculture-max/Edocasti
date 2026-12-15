export interface ProductionReadinessConfig {
  databaseUrl: string;
  expectedDatabaseName: string;
  jwtSecret: string;
  corsOrigins: string[];
}

/**
 * Validate deployment configuration before any database connection or migration.
 * Production intentionally refuses JSON/in-memory fallback and implicit migrations.
 */
export function validateProductionEnvironment(env: NodeJS.ProcessEnv = process.env): ProductionReadinessConfig | null {
  if (env.NODE_ENV !== 'production') return null;

  const errors: string[] = [];
  const databaseUrl = (env.DATABASE_URL || '').trim();
  const expectedDatabaseName = (env.EDOCASTI_EXPECTED_DATABASE_NAME || '').trim();
  const jwtSecret = env.JWT_SECRET || '';
  const corsRaw = (env.CORS_ORIGIN || '').trim();

  if (env.EDOCASTI_READ_ONLY_DATA === 'true') {
    errors.push('EDOCASTI_READ_ONLY_DATA is an inspection-only mode and cannot be used for production service startup.');
  }
  if (!databaseUrl) errors.push('DATABASE_URL is required; local JSON fallback is prohibited.');
  if (env.EDOCASTI_USE_POSTGRES_STATE !== 'true') {
    errors.push('EDOCASTI_USE_POSTGRES_STATE must be true in production.');
  }
  if (!expectedDatabaseName) errors.push('EDOCASTI_EXPECTED_DATABASE_NAME must identify the approved production database.');
  if (jwtSecret.length < 32) errors.push('JWT_SECRET must contain at least 32 characters.');
  if (!corsRaw) errors.push('CORS_ORIGIN must contain one or more explicitly approved origins.');

  const corsOrigins = corsRaw ? corsRaw.split(',').map((item) => item.trim()).filter(Boolean) : [];
  for (const origin of corsOrigins) {
    try {
      const parsed = new URL(origin);
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.origin !== origin || parsed.pathname !== '/' || parsed.search || parsed.hash) {
        errors.push(`CORS_ORIGIN entry is not a bare origin: ${origin}`);
      }
      if (parsed.protocol !== 'https:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
        errors.push(`Non-local production CORS origins must use HTTPS: ${origin}`);
      }
    } catch {
      errors.push(`CORS_ORIGIN entry is not a valid origin: ${origin}`);
    }
  }

  if (env.FEE_MANAGEMENT_ENABLED !== 'false') {
    errors.push('FEE_MANAGEMENT_ENABLED must remain false until financial controls are formally approved.');
  }
  if (env.EDOCASTI_ALLOW_STARTUP_MIGRATIONS !== 'true') {
    errors.push('EDOCASTI_ALLOW_STARTUP_MIGRATIONS must be explicitly true only after migration review and backup approval.');
  }

  if (errors.length) {
    throw new Error('[EDOCASTI] Production configuration rejected:\n- ' + errors.join('\n- '));
  }

  return { databaseUrl, expectedDatabaseName, jwtSecret, corsOrigins };
}
