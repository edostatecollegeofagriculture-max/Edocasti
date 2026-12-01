<#
  patch-neon-pg-connection.ps1
  Fixes the pg-connection issues in server/neon.ts:
    1. connectionTimeoutMillis 3000 -> 15000 (Neon cold start)
    2. Add ssl: { rejectUnauthorized: false }
    3. Do not permanently disable Postgres on a transient pool error
    4. Retry in getPgClient instead of returning null on postgresDisabled
    5. Clear postgresDisabled on successful connect
    6. Only disable on hard auth/config failures
  Idempotent: refuses to run if already patched.
#>

$ErrorActionPreference = 'Stop'
$file = Join-Path $PSScriptRoot 'server\neon.ts'
if (-not (Test-Path $file)) { throw "File not found: $file" }

$content = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)

if ($content -match 'NEON_PG_PATCH_V2') {
    Write-Host "Already patched (NEON_PG_PATCH_V2 marker present). No changes." -ForegroundColor Yellow
    return
}

# --- Change 1 & 2: pool options + do not disable on transient pool error ---
$poolOld = @'
    const pool = new Pool({
      connectionString: DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 30000,
    });
    pool.on('error', (err) => {
      console.warn('[EDOCASTI] PostgreSQL pool error — falling back to local store:', err);
      postgresDisabled = true;
    });
'@

$poolNew = @'
    /* NEON_PG_PATCH_V2 */
    const pool = new Pool({
      connectionString: DATABASE_URL,
      max: 5,
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 30000,
      ssl: { rejectUnauthorized: false },
    });
    pool.on('error', (err) => {
      // Transient idle-connection drop — do NOT permanently disable Postgres.
      console.warn('[EDOCASTI] PostgreSQL pool idle-connection error:', (err as any)?.message || err);
    });
'@

if ($content -notmatch [regex]::Escape($poolOld)) {
    throw "Pool options block not found in expected form. Aborting so you can inspect manually."
}
$content = $content.Replace($poolOld, $poolNew)

# --- Change 3, 4, 5, 6: getPgClient retry + error classification ---
$clientOld = @'
export async function getPgClient(): Promise<PgClientLike | null> {
  if (pgPoolOverride) {
    return await pgPoolOverride.connect();
  }
  if (!pgPool || postgresDisabled) return null;
  try {
    return await pgPool.connect();
  } catch (err) {
    console.warn('[EDOCASTI] PostgreSQL connection failed — falling back to local store:', err);
    postgresDisabled = true;
    return null;
  }
}
'@

$clientNew = @'
export async function getPgClient(): Promise<PgClientLike | null> {
  if (pgPoolOverride) {
    return await pgPoolOverride.connect();
  }
  if (!pgPool) return null;
  try {
    const client = await pgPool.connect();
    postgresDisabled = false;
    return client;
  } catch (err: any) {
    const msg = String(err?.message || err || '');
    const isHardFailure =
      msg.includes('password authentication failed') ||
      (msg.includes('database') && msg.includes('does not exist')) ||
      (msg.includes('role') && msg.includes('does not exist'));
    if (isHardFailure) {
      console.warn(
        '[EDOCASTI] PostgreSQL hard-failure (auth/config) — disabling until restart:',
        msg
      );
      postgresDisabled = true;
    } else {
      console.warn(
        '[EDOCASTI] PostgreSQL transient connection failure — will retry next call:',
        msg
      );
    }
    return null;
  }
}
'@

if ($content -notmatch [regex]::Escape($clientOld)) {
    throw "getPgClient block not found in expected form. Aborting so you can inspect manually."
}
$content = $content.Replace($clientOld, $clientNew)

# --- Also relax testPostgresConnection so it doesn't permanently disable on transient failure ---
$testOld = @'
export async function testPostgresConnection(): Promise<boolean> {
  if (pgPoolOverride) {
    try {
      const res = await pgPoolOverride.query('SELECT 1 AS connected');
      return Boolean(res.rows?.[0]?.connected === 1);
    } catch {
      return false;
    }
  }
  if (!pgPool || postgresDisabled) return false;
  try {
    const res = await pgPool.query('SELECT 1 AS connected');
    return Boolean(res.rows?.[0]?.connected === 1);
  } catch {
    postgresDisabled = true;
    return false;
  }
}
'@

$testNew = @'
export async function testPostgresConnection(): Promise<boolean> {
  if (pgPoolOverride) {
    try {
      const res = await pgPoolOverride.query('SELECT 1 AS connected');
      return Boolean(res.rows?.[0]?.connected === 1);
    } catch {
      return false;
    }
  }
  if (!pgPool) return false;
  try {
    const res = await pgPool.query('SELECT 1 AS connected');
    postgresDisabled = false;
    return Boolean(res.rows?.[0]?.connected === 1);
  } catch (err: any) {
    const msg = String(err?.message || err || '');
    if (
      msg.includes('password authentication failed') ||
      (msg.includes('database') && msg.includes('does not exist')) ||
      (msg.includes('role') && msg.includes('does not exist'))
    ) {
      postgresDisabled = true;
    }
    return false;
  }
}
'@

if ($content -notmatch [regex]::Escape($testOld)) {
    throw "testPostgresConnection block not found in expected form. Aborting so you can inspect manually."
}
$content = $content.Replace($testOld, $testNew)

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($file, $content, $utf8NoBom)

Write-Host "Patched: $file" -ForegroundColor Green
Write-Host "Applied: timeout 3s -> 15s, ssl rejectUnauthorized=false, retry-on-transient-failure." -ForegroundColor Green