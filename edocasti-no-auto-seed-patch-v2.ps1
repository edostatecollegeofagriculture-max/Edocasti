$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Repo = Join-Path $env:USERPROFILE 'Documents\Apps\EDOCASTI-LOCAL-TEST'
Set-Location $Repo

$Files = @(
  'server\db.ts',
  'server\persistence\sqliteStateStore.ts',
  'scripts\test-sqlite-state-store.ts',
  'scripts\test-db-persistence-offline.ts'
)

Write-Host "`n=== PREFLIGHT: REPOSITORY AND FILES ===" -ForegroundColor Cyan
if (-not (Test-Path '.git')) { throw "Not a Git repository: $Repo" }
foreach ($File in $Files) {
  if (-not (Test-Path $File -PathType Leaf)) { throw "Required file missing: $File" }
}
git status --short

# Read all files before changing anything.
$Original = @{}
foreach ($File in $Files) {
  $Original[$File] = [System.IO.File]::ReadAllText((Join-Path $Repo $File))
}

# Exact anchors prevent applying this patch to a different source revision.
$Checks = @(
  @{ File='server\db.ts'; Text='return this.generateSeedData();'; Count=1; Name='persistent adapter seed placeholder' },
  @{ File='server\db.ts'; Text='fs.mkdirSync(DATA_DIR, { recursive: true });'; Count=1; Name='constructor directory creation' },
  @{ File='server\db.ts'; Text='const snapshot = store.initialize(this.generateSeedData());'; Count=1; Name='SQLite startup seed call' },
  @{ File='server\db.ts'; Text='private loadDatabase(): Record<string, any> {'; Count=1; Name='JSON loader method' },
  @{ File='server\persistence\sqliteStateStore.ts'; Text='constructor(filePath: string) {'; Count=1; Name='SQLite store constructor' },
  @{ File='scripts\test-sqlite-state-store.ts'; Text='const { db } = await import(''../server/db'');'; Count=1; Name='SQLite integration import' },
  @{ File='scripts\test-db-persistence-offline.ts'; Text='storedState = JSON.parse(JSON.stringify(db.getState()));'; Count=1; Name='PostgreSQL fixture initialization' }
)
foreach ($Check in $Checks) {
  $Actual = ([regex]::Matches($Original[$Check.File], [regex]::Escape($Check.Text))).Count
  if ($Actual -ne $Check.Count) {
    throw "Preflight failed: $($Check.Name) expected $($Check.Count), found $Actual. No files changed."
  }
}

# Prepare every replacement in memory before creating backups or writing files.
$db = $Original['server\db.ts']

$db = $db.Replace(
  '      fs.mkdirSync(DATA_DIR, { recursive: true });',
  '      // Startup must never create missing application data directories.'
)
$db = $db.Replace(
  '      return this.generateSeedData();',
  '      return {};',
  [System.StringComparison]::Ordinal
)

$oldSqlite = @'
      const store = new SqliteStateStore(DB_FILE);
      try {
        const hadExistingState = store.hasState();
        const snapshot = store.initialize(this.generateSeedData());
        this.state = snapshot.state;
        this.sqliteRevision = snapshot.revision;

        if (this.reconcileLoadedState(this.state, hadExistingState)) {
          if (hadExistingState) {
            throw new Error(
              '[EDOCASTI] SQLite application state requires reconciliation. Startup will not modify durable records. Review and apply a separately approved maintenance operation before restarting.'
            );
          }

          // First-time local seed initialization only.
          this.sqliteRevision = store.save(this.state, this.sqliteRevision);
        }
'@
$newSqlite = @'
      if (!fs.existsSync(DB_FILE)) {
        throw new Error(`[EDOCASTI] SQLite database file is missing (${DB_FILE}). Startup will not create or seed it.`);
      }
      const store = new SqliteStateStore(DB_FILE, {
        createDirectory: false,
        initializeSchema: false,
        applyPragmas: false,
      });
      try {
        // No initial state is supplied: an empty or uninitialized store must fail closed.
        const snapshot = store.initialize();
        this.state = snapshot.state;
        this.sqliteRevision = snapshot.revision;

        // Preserve explicitly approved legacy in-memory defaults, but never persist them at startup.
        if (this.reconcileLoadedState(this.state, true)) {
          throw new Error(
            '[EDOCASTI] SQLite application state requires reconciliation. Startup will not modify durable records. Review and apply a separately approved maintenance operation before restarting.'
          );
        }
'@
if (-not $db.Contains($oldSqlite)) { throw 'SQLite initialization block did not match exactly. No files changed.' }
$db = $db.Replace($oldSqlite, $newSqlite)

$loaderPattern = '(?s)  private loadDatabase\(\): Record<string, any> \{.*?\n  \}\n\n  public isPersistentStoreReady'
$loaderReplacement = @'
  private loadDatabase(): Record<string, any> {
    // Durable adapters load their state only in initializePersistentStore().
    if (this.usePostgresState || this.useMysqlState || this.useSqliteState) {
      return {};
    }

    // JSON is an existing-state adapter, not an implicit seed/migration mechanism.
    if (!fs.existsSync(DB_FILE)) {
      throw new Error(`[EDOCASTI] JSON application state is missing (${DB_FILE}). Startup will not create or seed it.`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
    } catch (error) {
      throw new Error(`[EDOCASTI] Existing JSON application state is invalid (${DB_FILE}): ${String(error)}`);
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`[EDOCASTI] Existing JSON application state is not a valid database object (${DB_FILE}).`);
    }

    console.log('[EDOCASTI] Loaded existing JSON application state without automatic seeding or reconciliation.');
    return parsed as Record<string, any>;
  }

  public isPersistentStoreReady
'@
$db2 = [regex]::Replace($db, $loaderPattern, $loaderReplacement, 1)
if ($db2 -eq $db) { throw 'Could not replace complete loadDatabase method. No files changed.' }
$db = $db2

$sqliteStore = $Original['server\persistence\sqliteStateStore.ts']
$sqliteStore = $sqliteStore.Replace(
  'export class SqliteStateStore {' + "`r`n" + '  private readonly database: DatabaseSync;' + "`r`n" + "`r`n" + '  constructor(filePath: string) {' ,
  'export interface SqliteStateStoreOptions {' + "`r`n" +
  '  createDirectory?: boolean;' + "`r`n" +
  '  initializeSchema?: boolean;' + "`r`n" +
  '  applyPragmas?: boolean;' + "`r`n" +
  '}' + "`r`n`r`n" +
  'export class SqliteStateStore {' + "`r`n" +
  '  private readonly database: DatabaseSync;' + "`r`n`r`n" +
  '  constructor(filePath: string, options: SqliteStateStoreOptions = {}) {'
)
if ($sqliteStore -eq $Original['server\persistence\sqliteStateStore.ts']) {
  # Support LF line endings as well.
  $sqliteStore = $Original['server\persistence\sqliteStateStore.ts']
  $sqliteStore = [regex]::Replace(
    $sqliteStore,
    'export class SqliteStateStore \{\s+private readonly database: DatabaseSync;\s+constructor\(filePath: string\) \{',
    "export interface SqliteStateStoreOptions {`n  createDirectory?: boolean;`n  initializeSchema?: boolean;`n  applyPragmas?: boolean;`n}`n`nexport class SqliteStateStore {`n  private readonly database: DatabaseSync;`n`n  constructor(filePath: string, options: SqliteStateStoreOptions = {}) {",
    1
  )
}
if ($sqliteStore -eq $Original['server\persistence\sqliteStateStore.ts']) { throw 'SQLite constructor declaration did not match. No files changed.' }

$oldCtorBody = @'
    const resolved = path.resolve(filePath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    this.database = new DatabaseSync(resolved);
    this.database.exec('PRAGMA journal_mode = WAL;');
    this.database.exec('PRAGMA synchronous = FULL;');
    this.database.exec('PRAGMA busy_timeout = 5000;');
    this.database.exec('PRAGMA foreign_keys = ON;');
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS ecasti_application_state (
        singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
        state TEXT NOT NULL CHECK (json_valid(state)),
        revision INTEGER NOT NULL CHECK (revision >= 1),
        updated_at TEXT NOT NULL
      );
    `);
'@
$newCtorBody = @'
    const resolved = path.resolve(filePath);
    if (options.createDirectory !== false) {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
    }
    this.database = new DatabaseSync(resolved);
    if (options.applyPragmas !== false) {
      this.database.exec('PRAGMA journal_mode = WAL;');
      this.database.exec('PRAGMA synchronous = FULL;');
      this.database.exec('PRAGMA busy_timeout = 5000;');
      this.database.exec('PRAGMA foreign_keys = ON;');
    }
    if (options.initializeSchema !== false) {
      this.database.exec(`
        CREATE TABLE IF NOT EXISTS ecasti_application_state (
          singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
          state TEXT NOT NULL CHECK (json_valid(state)),
          revision INTEGER NOT NULL CHECK (revision >= 1),
          updated_at TEXT NOT NULL
        );
      `);
    }
'@
if (-not $sqliteStore.Contains($oldCtorBody)) { throw 'SQLite constructor body did not match exactly. No files changed.' }
$sqliteStore = $sqliteStore.Replace($oldCtorBody, $newCtorBody)

$sqliteTest = $Original['scripts\test-sqlite-state-store.ts']
$oldIntegration = @'
  const { db } = await import('../server/db');
  await db.initializePersistentStore();
'@
$newIntegration = @'
  const { db } = await import('../server/db');
  // Test fixture creation is explicit and separate from application startup.
  const integrationFixture = new SqliteStateStore(integratedPath);
  integrationFixture.initialize(db.generateSeedData());
  integrationFixture.close();
  await db.initializePersistentStore();
'@
if (-not $sqliteTest.Contains($oldIntegration)) { throw 'SQLite integration test anchor did not match. No files changed.' }
$sqliteTest = $sqliteTest.Replace($oldIntegration, $newIntegration)

# PostgreSQL mock fixture must be explicitly seeded by the test, not by DatabaseEngine constructor state.
$offlineTest = $Original['scripts\test-db-persistence-offline.ts']
$offlineTest = $offlineTest.Replace(
  'storedState = JSON.parse(JSON.stringify(db.getState()));',
  'storedState = JSON.parse(JSON.stringify(db.generateSeedData()));'
)

$Prepared = @{
  'server\db.ts' = $db
  'server\persistence\sqliteStateStore.ts' = $sqliteStore
  'scripts\test-sqlite-state-store.ts' = $sqliteTest
  'scripts\test-db-persistence-offline.ts' = $offlineTest
}

# Verify expected post-patch signatures before any filesystem writes.
if (-not $Prepared['server\db.ts'].Contains('return {};')) { throw 'Post-patch persistent placeholder check failed.' }
if ($Prepared['server\db.ts'].Contains('store.initialize(this.generateSeedData())')) { throw 'Automatic SQLite seed call remains.' }
if ($Prepared['server\db.ts'].Contains('const fresh = this.generateSeedData();')) { throw 'Automatic JSON seed merge remains.' }
if (-not $Prepared['server\db.ts'].Contains('JSON application state is missing')) { throw 'JSON fail-closed guard missing.' }
if (-not $Prepared['server\persistence\sqliteStateStore.ts'].Contains('initializeSchema?: boolean')) { throw 'SQLite options missing.' }
if (-not $Prepared['scripts\test-sqlite-state-store.ts'].Contains('integrationFixture.initialize(db.generateSeedData())')) { throw 'Explicit SQLite fixture missing.' }
if (-not $Prepared['scripts\test-db-persistence-offline.ts'].Contains('db.generateSeedData()')) { throw 'Explicit PostgreSQL fixture missing.' }

Write-Host "`n=== CREATE VERIFIED BACKUP ===" -ForegroundColor Cyan
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$BackupDir = "EDOCASTI-NO-AUTO-SEED-BACKUP-$Stamp"
New-Item -ItemType Directory -Path $BackupDir | Out-Null

foreach ($File in $Files) {
  $Destination = Join-Path $BackupDir $File
  New-Item -ItemType Directory -Force -Path (Split-Path $Destination -Parent) | Out-Null
  Copy-Item -LiteralPath $File -Destination $Destination
  $Before = (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash
  $BackupHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Destination).Hash
  if ($Before -ne $BackupHash) { throw "Backup hash mismatch: $File" }
  Write-Host "$File backup SHA256 verified: $Before"
}

Write-Host "`n=== APPLY ATOMIC SOURCE WRITES ===" -ForegroundColor Cyan
foreach ($File in $Files) {
  $Destination = Join-Path $Repo $File
  $Temp = "$Destination.$Stamp.tmp"
  $Encoding = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($Temp, $Prepared[$File], $Encoding)
  Move-Item -LiteralPath $Temp -Destination $Destination -Force
  Write-Host "Updated: $File"
}

Write-Host "`n=== POST-WRITE HASHES ===" -ForegroundColor Cyan
foreach ($File in $Files) {
  $Hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $File).Hash
  Write-Host "$File  $Hash"
}

Write-Host "`n=== DIFF VALIDATION (NO TESTS RUN) ===" -ForegroundColor Cyan
git diff --check
if ($LASTEXITCODE -ne 0) { throw 'git diff --check reported an issue.' }
git status --short
Write-Host "`nPatch applied. No server, database, migration, test, commit, or push was run." -ForegroundColor Green
Write-Host "Backup directory: $BackupDir"
