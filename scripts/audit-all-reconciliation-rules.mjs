import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const dbPath = path.join(root, 'data', 'edocasti-compatibility-test-20261215.sqlite');
const sourcePath = path.join(root, 'server', 'db.ts');

const expectedDbHash =
  'CF5EFA318FD69155BCBCB0ADD511D7253D8ECF2465EE9DFAA08AD6E50F0DC97C';

function hashFile(file) {
  return crypto.createHash('sha256')
    .update(fs.readFileSync(file))
    .digest('hex')
    .toUpperCase();
}

function decodeLiteral(value) {
  return value.replace(/\\u([0-9a-fA-F]{4})|\\(.)/g, (_, hex, escaped) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : escaped
  );
}

function extractFunction(source, functionName) {
  const marker = `function ${functionName}`;
  const start = source.indexOf(marker);

  if (start < 0) {
    throw new Error(`Cannot locate ${functionName} in server/db.ts.`);
  }

  const open = source.indexOf('{', start);

  if (open < 0) {
    throw new Error(`Cannot locate function body for ${functionName}.`);
  }

  let depth = 0;
  let quote = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let i = open; i < source.length; i++) {
    const c = source[i];
    const next = source[i + 1];

    if (lineComment) {
      if (c === '\n') lineComment = false;
      continue;
    }

    if (blockComment) {
      if (c === '*' && next === '/') {
        blockComment = false;
        i++;
      }
      continue;
    }

    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (c === '\\') {
        escaped = true;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }

    if (c === '/' && next === '/') {
      lineComment = true;
      i++;
      continue;
    }

    if (c === '/' && next === '*') {
      blockComment = true;
      i++;
      continue;
    }

    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      continue;
    }

    if (c === '{') depth++;
    if (c === '}' && --depth === 0) {
      return source.slice(open + 1, i);
    }
  }

  throw new Error(`Could not safely extract ${functionName}.`);
}

function walk(value, currentPath, callback) {
  if (typeof value === 'string') {
    callback(value, currentPath);
    return;
  }

  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      walk(item, `${currentPath}[${index}]`, callback)
    );
    return;
  }

  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      walk(child, `${currentPath}.${key}`, callback);
    }
  }
}

function recordId(record) {
  return record?.id ?? record?.registrationId ?? '(no id)';
}

function showFindings(title, findings) {
  console.log(`\n=== ${title} ===`);
  console.log(`Affected records: ${findings.length}`);

  if (!findings.length) {
    console.log('No affected records.');
    return;
  }

  for (const finding of findings) {
    console.log(JSON.stringify(finding));
  }
}

const initialDbHash = hashFile(dbPath);
const initialSourceHash = hashFile(sourcePath);

if (initialDbHash !== expectedDbHash) {
  throw new Error('Database hash mismatch before audit.');
}

const source = fs.readFileSync(sourcePath, 'utf8');

const replacementStart = source.indexOf('const MOJIBAKE_REPLACEMENTS');
const replacementEnd = source.indexOf('];', replacementStart);

if (replacementStart < 0 || replacementEnd < 0) {
  throw new Error('Cannot locate MOJIBAKE_REPLACEMENTS.');
}

const replacementBlock = source.slice(replacementStart, replacementEnd + 2);
const pairRegex = /\[\s*'((?:\\.|[^'\\])*)'\s*,\s*'((?:\\.|[^'\\])*)'\s*\]/g;
const pairs = [...replacementBlock.matchAll(pairRegex)].map(match => ({
  bad: decodeLiteral(match[1]),
  replacement: decodeLiteral(match[2])
}));

if (pairs.length !== 12) {
  throw new Error(`Expected 12 mojibake pairs; found ${pairs.length}.`);
}

const invoiceBody = extractFunction(
  source,
  'isConsolidatedSessionInvoiceTitle'
);

const invoicePredicate = new Function(
  'title',
  invoiceBody
);

const db = new DatabaseSync(dbPath, { readOnly: true });

try {
  const row = db.prepare(
    'SELECT revision, state FROM ecasti_application_state WHERE singleton_id = 1'
  ).get();

  if (!row || row.revision !== 1 || typeof row.state !== 'string') {
    throw new Error('Unexpected application-state row or revision.');
  }

  const state = JSON.parse(row.state);

  const mojibakeFindings = [];

  walk(state, 'state', (value, location) => {
    for (let i = 0; i < pairs.length; i++) {
      let offset = 0;
      let count = 0;

      while (true) {
        const found = value.indexOf(pairs[i].bad, offset);
        if (found < 0) break;
        count++;
        offset = found + pairs[i].bad.length;
      }

      if (count) {
        mojibakeFindings.push({
          pair: i + 1,
          occurrences: count,
          location
        });
      }
    }
  });

  const invoiceFindings = (state.invoices || [])
    .filter(inv =>
      inv &&
      !inv.isConsolidatedGrouping &&
      invoicePredicate(inv.title)
    )
    .map(inv => ({
      id: recordId(inv),
      title: inv.title,
      isConsolidatedGrouping: inv.isConsolidatedGrouping
    }));

  const courseLevelById = new Map(
    (state.courses || []).map(course => [
      String(course.id),
      String(course.level || '')
    ])
  );

  const registrationFindings = (state.registrations || [])
    .filter(reg => {
      if (!reg || reg.level !== 'ND II' ||
          reg.status !== 'APPROVED_BY_HOD') return false;

      const hasGenuineApproval = Boolean(reg.approvedBy || reg.approvedAt);
      const courseIds = Array.isArray(reg.courseIds) ? reg.courseIds : [];

      const allCoursesAreNd1 =
        courseIds.length > 0 &&
        courseIds.every(id => courseLevelById.get(String(id)) === 'ND I');

      return !hasGenuineApproval && allCoursesAreNd1;
    })
    .map(reg => ({
      id: recordId(reg),
      level: reg.level,
      status: reg.status,
      approvedBy: reg.approvedBy ?? null,
      approvedAt: reg.approvedAt ?? null,
      courseIds: reg.courseIds ?? []
    }));

  const programmeFindings = (state.programmes || [])
    .filter(p =>
      p &&
      (!p.certificationLevel || p.isActive === undefined)
    )
    .map(p => ({
      id: recordId(p),
      certificationLevel: p.certificationLevel ?? '(missing)',
      qualification: p.qualification ?? null,
      isActive: p.isActive === undefined ? '(missing)' : p.isActive
    }));

  const courseFindings = (state.courses || [])
    .filter(c => c && c.isPublished === undefined)
    .map(c => ({
      id: recordId(c),
      code: c.code ?? null,
      isPublished: '(missing)'
    }));

  const schoolFindings = [];

  for (const collection of [
    'departments',
    'programmes',
    'courses',
    'students'
  ]) {
    for (const item of state[collection] || []) {
      if (item && !item.schoolId) {
        schoolFindings.push({
          collection,
          id: recordId(item),
          schoolId: '(missing)'
        });
      }
    }
  }

  console.log('\n==========================================');
  console.log('EDOCASTI RECONCILIATION IMPACT AUDIT');
  console.log('READ ONLY — NO REPAIRS OR WRITES');
  console.log('==========================================');
  console.log(`Database revision: ${row.revision}`);
  console.log(`Mojibake replacement pairs: ${pairs.length}`);

  showFindings('1. MOJIBAKE REPAIR', mojibakeFindings);
  showFindings('2. CONSOLIDATED INVOICE CLASSIFICATION', invoiceFindings);
  showFindings('3. ND II REGISTRATION FILTER', registrationFindings);
  showFindings('4A. PROGRAMME DEFAULTS', programmeFindings);
  showFindings('4B. COURSE PUBLISHING DEFAULTS', courseFindings);
  showFindings('5. SCHOOL RELATIONSHIP DEFAULTS', schoolFindings);

  const afterDbHash = hashFile(dbPath);
  const afterSourceHash = hashFile(sourcePath);

  console.log('\n=== PROTECTED FILE VERIFICATION ===');
  console.log(`Database hash unchanged: ${afterDbHash === initialDbHash}`);
  console.log(`Source hash unchanged: ${afterSourceHash === initialSourceHash}`);
  console.log(`Database SHA256: ${afterDbHash}`);

  if (afterDbHash !== initialDbHash ||
      afterSourceHash !== initialSourceHash) {
    throw new Error('Protected file hash changed during audit.');
  }

  console.log('\n[PASS] All reconciliation impact checks completed.');
} finally {
  db.close();
}