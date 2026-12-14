/**
 * Controlled correction of four course classifications in PostgreSQL.
 *
 * SAFETY:
 *   - Dry-run by default.
 *   - Requires --apply for persistent changes.
 *   - Requires an exact EDOCASTI_EXPECTED_DATABASE_NAME match.
 *   - Restricts expected database names to the approved staging databases.
 *   - Uses a row lock and transaction during apply.
 *   - Verifies unique course IDs and exactly one state row.
 *   - Checks revision increment and reads back the persisted values.
 *   - Always closes the PostgreSQL client.
 */

require('dotenv').config({ override: true });

const { Client } = require('pg');

const ALLOWED_DBS = new Set([
  'edocasti_pg',
  'ecasti_staging_db'
]);

const FIXES = [
  { id: 'crs-com111', programmeId: 'prog-nd-cs', departmentId: 'dept-cs' },
  { id: 'crs-com112', programmeId: 'prog-nd-cs', departmentId: 'dept-cs' },
  { id: 'crs-slt111', programmeId: 'prog-nd-slt', departmentId: 'dept-slt' },
  { id: 'crs-ahp111', programmeId: 'prog-nd-animal', departmentId: 'dept-animal' }
];

function requireDatabaseConfiguration() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to run with NODE_ENV=production.');
  }

  const expected = String(
    process.env.EDOCASTI_EXPECTED_DATABASE_NAME || ''
  ).trim();

  if (!expected) {
    throw new Error('EDOCASTI_EXPECTED_DATABASE_NAME is required.');
  }

  if (!ALLOWED_DBS.has(expected)) {
    throw new Error('Expected database is not in the approved allowlist.');
  }

  const url = String(
    process.env.EDOCASTI_LOCAL_DATABASE_URL ||
    process.env.DATABASE_URL ||
    ''
  ).trim();

  if (!url) {
    throw new Error('No database connection URL is configured.');
  }

  return { expected, url };
}

function parseState(raw) {
  const state = typeof raw === 'string' ? JSON.parse(raw) : raw;

  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('Application state is not a valid object.');
  }

  if (!Array.isArray(state.courses)) {
    throw new Error('Application state courses collection is invalid.');
  }

  return state;
}

function buildCourseIndex(courses) {
  const index = new Map();

  for (const course of courses) {
    if (!course || typeof course.id !== 'string' || !course.id) {
      throw new Error('A course has a missing or invalid ID.');
    }

    if (index.has(course.id)) {
      throw new Error('Duplicate course ID detected: ' + course.id);
    }

    index.set(course.id, course);
  }

  return index;
}

function verifyTargetValues(state) {
  const index = buildCourseIndex(state.courses);

  for (const fix of FIXES) {
    const course = index.get(fix.id);

    if (!course) {
      throw new Error('Required course not found: ' + fix.id);
    }

    if (
      course.programmeId !== fix.programmeId ||
      course.departmentId !== fix.departmentId
    ) {
      throw new Error('Persisted course values did not match: ' + fix.id);
    }
  }
}

async function main() {
  const apply = process.argv.includes('--apply');

  const { expected, url } = requireDatabaseConfiguration();

  const client = new Client({ connectionString: url });
  let connected = false;
  let transactionStarted = false;

  try {
    await client.connect();
    connected = true;

    const identity = await client.query(
      'SELECT current_database() AS database_name'
    );

    if (identity.rows.length !== 1) {
      throw new Error('Could not establish database identity.');
    }

    const actual = String(identity.rows[0].database_name || '');

    if (actual !== expected) {
      throw new Error('Actual database does not match expected database.');
    }

    console.log('Database identity verified:', actual);

    if (apply) {
      await client.query('BEGIN');
      transactionStarted = true;
    }

    const read = await client.query(
      `SELECT state, revision
         FROM ecasti_application_state
        WHERE singleton_id = 1
        ${apply ? 'FOR UPDATE' : ''}`
    );

    if (read.rows.length !== 1) {
      throw new Error('Expected exactly one application-state row.');
    }

    const originalRevision = Number(read.rows[0].revision);

    if (!Number.isSafeInteger(originalRevision) || originalRevision < 1) {
      throw new Error('Application-state revision is invalid.');
    }

    const state = parseState(read.rows[0].state);
    const courseIndex = buildCourseIndex(state.courses);
    const changes = [];

    for (const fix of FIXES) {
      const course = courseIndex.get(fix.id);

      if (!course) {
        throw new Error('Required course not found: ' + fix.id);
      }

      const before = {
        programmeId: course.programmeId,
        departmentId: course.departmentId
      };

      if (
        before.programmeId === fix.programmeId &&
        before.departmentId === fix.departmentId
      ) {
        continue;
      }

      changes.push({
        id: fix.id,
        before,
        after: {
          programmeId: fix.programmeId,
          departmentId: fix.departmentId
        }
      });

      course.programmeId = fix.programmeId;
      course.departmentId = fix.departmentId;
    }

    console.log('Current revision:', originalRevision);
    console.log('Courses requiring correction:', changes.length);

    for (const change of changes) {
      console.log('Course:', change.id);
      console.log(
        '  programmeId:',
        String(change.before.programmeId),
        '->',
        change.after.programmeId
      );
      console.log(
        '  departmentId:',
        String(change.before.departmentId),
        '->',
        change.after.departmentId
      );
    }

    if (changes.length === 0) {
      console.log('All four target courses are already correct.');
      if (transactionStarted) {
        await client.query('ROLLBACK');
        transactionStarted = false;
      }
      return;
    }

    if (!apply) {
      console.log('DRY-RUN: no persistent changes performed.');
      return;
    }

    const update = await client.query(
      `UPDATE ecasti_application_state
          SET state = $1::jsonb,
              revision = revision + 1,
              updated_at = NOW()
        WHERE singleton_id = 1
          AND revision = $2
        RETURNING revision`,
      [JSON.stringify(state), originalRevision]
    );

    if (
      update.rowCount !== 1 ||
      update.rows.length !== 1 ||
      Number(update.rows[0].revision) !== originalRevision + 1
    ) {
      throw new Error('State update or revision verification failed.');
    }

    const readBack = await client.query(
      `SELECT state, revision
         FROM ecasti_application_state
        WHERE singleton_id = 1`
    );

    if (readBack.rows.length !== 1) {
      throw new Error('Could not read back exactly one state row.');
    }

    if (Number(readBack.rows[0].revision) !== originalRevision + 1) {
      throw new Error('Persisted revision does not match expected revision.');
    }

    const verifiedState = parseState(readBack.rows[0].state);
    verifyTargetValues(verifiedState);

    await client.query('COMMIT');
    transactionStarted = false;

    console.log('Persisted course values verified.');
    console.log('New revision:', originalRevision + 1);
    console.log('Status: STATE_COURSES_PATCHED');
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error('[ROLLBACK ERROR]', rollbackError.message);
      }
      transactionStarted = false;
    }

    throw error;
  } finally {
    if (connected) {
      await client.end();
    }
  }
}

main().catch(error => {
  console.error('[FATAL]', error.message);
  process.exitCode = 1;
});