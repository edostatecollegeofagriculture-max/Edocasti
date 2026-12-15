export interface ProductionReadinessConfig {
  databaseUrl: string;
  expectedDatabaseName: string;
  expectedDatabaseHost: string;
  jwtSecret: string;
  corsOrigins: string[];
  mysqlSsl: boolean;
}

export function validateProductionEnvironment(
  env: NodeJS.ProcessEnv = process.env
): ProductionReadinessConfig | null {
  if (env.NODE_ENV !== 'production') return null;

  const errors: string[] = [];
  const databaseUrl = (env.DATABASE_URL || '').trim();
  const adapter = (env.EDOCASTI_DATABASE_ADAPTER || '').trim().toLowerCase();
  const expectedDatabaseName = (env.EDOCASTI_EXPECTED_DATABASE_NAME || '').trim();
  const expectedDatabaseHost = (env.EDOCASTI_EXPECTED_DATABASE_HOST || '').trim().toLowerCase();
  const jwtSecret = env.JWT_SECRET || '';
  const corsRaw = (env.CORS_ORIGIN || '').trim();
  const mysqlSsl = env.MYSQL_SSL === 'true';

  if (env.EDOCASTI_READ_ONLY_DATA === 'true') {
    errors.push('EDOCASTI_READ_ONLY_DATA is an inspection-only mode and cannot be used for production service startup.');
  }
  if (adapter !== 'mysql') errors.push('EDOCASTI_DATABASE_ADAPTER must be mysql in production.');
  if (!databaseUrl) errors.push('DATABASE_URL is required and must identify the approved MySQL database.');

  let parsedDatabaseUrl: URL | null = null;
  if (databaseUrl) {
    try {
      parsedDatabaseUrl = new URL(databaseUrl);
      if (!['mysql:', 'mysql2:'].includes(parsedDatabaseUrl.protocol)) {
        errors.push('Production DATABASE_URL must use the MySQL protocol.');
      }
    } catch {
      errors.push('Production DATABASE_URL is not a valid MySQL URL.');
    }
  }

  if (!expectedDatabaseName) {
    errors.push('EDOCASTI_EXPECTED_DATABASE_NAME must identify the approved production database.');
  }
  if (!expectedDatabaseHost) {
    errors.push('EDOCASTI_EXPECTED_DATABASE_HOST must identify the approved production database host.');
  }
  if (parsedDatabaseUrl && expectedDatabaseHost && parsedDatabaseUrl.hostname.toLowerCase() !== expectedDatabaseHost) {
    errors.push('DATABASE_URL host must match EDOCASTI_EXPECTED_DATABASE_HOST.');
  }
  if (parsedDatabaseUrl && expectedDatabaseName) {
    const urlDatabaseName = decodeURIComponent(parsedDatabaseUrl.pathname.replace(/^\/+/, ''));
    if (urlDatabaseName !== expectedDatabaseName) {
      errors.push('DATABASE_URL database name must match EDOCASTI_EXPECTED_DATABASE_NAME.');
    }
    const localHosts = ['localhost', '127.0.0.1', '::1'];
    if (!localHosts.includes(parsedDatabaseUrl.hostname) && !mysqlSsl) {
      errors.push('Remote production MySQL connections must enable MYSQL_SSL=true.');
    }
  }
  if (env.EDOCASTI_USE_POSTGRES_STATE === 'true') {
    errors.push('PostgreSQL state persistence is not permitted as the production runtime adapter.');
  }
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

  if (env.NODE_ENV === 'production' && env.EDOCASTI_PAYMENT_SIMULATION === 'true') {
    errors.push('EDOCASTI_PAYMENT_SIMULATION must not be enabled in production.');
  }

  const paystackEnabled = env.PAYSTACK_ENABLED === 'true';
  if (paystackEnabled && env.NODE_ENV === 'production' && adapter === 'mysql' && env.PAYSTACK_MYSQL_LEDGER_APPROVED !== 'true') {
    errors.push('PAYSTACK_MYSQL_LEDGER_APPROVED must be true only after the MySQL provider ledger, acceptance-fee workflow, per-request transcript/certificate fee ledger, document release gates, and downstream payment controls have passed production acceptance testing.');
  }

  if (paystackEnabled) {
    const paystackSecret = (env.PAYSTACK_SECRET_KEY || '').trim();
    const paystackWebhookSecret = (env.PAYSTACK_WEBHOOK_SECRET || '').trim();
    const paystackCallbackUrl = (env.PAYSTACK_CALLBACK_URL || '').trim();

    if (!/^sk_(test|live)_[A-Za-z0-9]+$/.test(paystackSecret)) {
      errors.push('PAYSTACK_SECRET_KEY must be configured with a valid Paystack secret key when Paystack is enabled.');
    }
    if (!paystackWebhookSecret.startsWith('whsec_')) {
      errors.push('PAYSTACK_WEBHOOK_SECRET must be configured with a Paystack webhook signing secret when Paystack is enabled.');
    }
    if (env.NODE_ENV === 'production') {
      if (!paystackSecret.startsWith('sk_live_')) {
        errors.push('Production Paystack payments require PAYSTACK_SECRET_KEY with the live-key prefix.');
      }
      if (env.PAYSTACK_MODE && env.PAYSTACK_MODE.trim().toLowerCase() !== 'live') {
        errors.push('Production PAYSTACK_MODE must be live when Paystack payments are enabled.');
      }
      if (env.PAYSTACK_LIVE_PAYMENTS_APPROVED !== 'true') {
        errors.push('PAYSTACK_LIVE_PAYMENTS_APPROVED must be true before production Paystack payments can be enabled.');
      }
      if (!paystackCallbackUrl) {
        errors.push('PAYSTACK_CALLBACK_URL must be configured for production Paystack payments.');
      } else {
        try {
          if (new URL(paystackCallbackUrl).protocol !== 'https:') {
            errors.push('Production PAYSTACK_CALLBACK_URL must use HTTPS.');
          }
        } catch {
          errors.push('PAYSTACK_CALLBACK_URL must be a valid absolute HTTPS URL.');
        }
      }
    } else if (!paystackSecret.startsWith('sk_test_')) {
      errors.push('Non-production Paystack environments must use a test secret key.');
    }
  }

  if (env.FEE_MANAGEMENT_ENABLED !== 'false') {
    errors.push('FEE_MANAGEMENT_ENABLED must remain false until financial controls are formally approved.');
  }
  if (env.EDOCASTI_ALLOW_STARTUP_MIGRATIONS !== 'false') {
    errors.push('EDOCASTI_ALLOW_STARTUP_MIGRATIONS must be false; apply reviewed MySQL schema changes separately.');
  }

  if (errors.length) {
    throw new Error('[EDOCASTI] Production configuration rejected:\n- ' + errors.join('\n- '));
  }
  return { databaseUrl, expectedDatabaseName, expectedDatabaseHost, jwtSecret, corsOrigins, mysqlSsl };
}
