import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const root = process.cwd();
const sourcePath = path.join(root, 'server', 'db.ts');
const dbPath = path.join(root, 'data', 'edocasti-compatibility-test-20261215.sqlite');

const expectedHash = 'CF5EFA318FD69155BCBCB0ADD511D7253D8ECF2465EE9DFAA08AD6E50F0DC97C';

function hashFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
}

function decodeLiteral(value) {
  return value
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\\/g, '\\')
    .replace(/\\'/g, "'");
}

function codePoints(value) {
  return [...value].map(ch =>
    'U+' + ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')
  ).join(' ');
}

if (!fs.existsSync(sourcePath) || !fs.existsSync(dbPath)) {
  throw new Error('Required source or disposable database is missing.');
}

const walPath = `${dbPath}-wal`;
if (fs.existsSync(walPath) && fs.statSync(walPath).size !== 0) {
  throw new Error('WAL contains data. Audit stopped for safety.');
}

const initialHash = hashFile(dbPath);
if (initialHash !== expectedHash) {
  throw new Error('Disposable database hash differs from verified baseline.');
}

const source = fs.readFileSync(sourcePath, 'utf8');
const start = source.indexOf('const MOJIBAKE_REPLACEMENTS');
const end = source.indexOf('];', start);

if (start < 0 || end < 0) {
  throw new Error('Could not locate the replacement array in server/db.ts.');
}

const block = source.slice(start, end + 2);
const pairRegex = /\[\s*'((?:\\.|[^'\\])*)'\s*,\s*'((?:\\.|[^'\\])*)'\s*\]/g;

const pairs = [];
for (const match of block.matchAll(pairRegex)) {
  pairs.push({
    bad: decodeLiteral(match[1]),
    replacement: decodeLiteral(match[2])
  });
}

if (pairs.length !== 12) {
  throw new Error(`Expected 12 replacement pairs; extracted ${pairs.length}.`);
}

const db = new DatabaseSync(dbPath, { readOnly: true });

try {
  const row = db.prepare(
    'SELECT revision, state FROM ecasti_application_state WHERE singleton_id = 1'
  ).get();

  if (!row || row.revision !== 1) {
    throw new Error('Unexpected application-state row or revision.');
  }

  const state = JSON.parse(row.state);
  const findings = pairs.map((pair, index) => ({
    index: index + 1,
    ...pair,
    occurrences: 0,
    records: []
  }));

  function walk(value, currentPath) {
    if (typeof value === 'string') {
      for (const finding of findings) {
        let count = 0;
        let offset = 0;

        while (true) {
          const found = value.indexOf(finding.bad, offset);
          if (found < 0) break;
          count++;
          offset = found + finding.bad.length;
        }

        if (count > 0) {
          finding.occurrences += count;
          finding.records.push({
            path: currentPath,
            count,
            originalCodePoints: codePoints(finding.bad),
            replacementCodePoints: codePoints(finding.replacement)
          });
        }
      }
      return;
    }

    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${currentPath}[${index}]`));
      return;
    }

    if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        walk(item, `${currentPath}.${key}`);
      }
    }
  }

  walk(state, 'state');

  console.log('MOJIBAKE REPAIR IMPACT AUDIT');
  console.log('Mode: READ ONLY');
  console.log(`Revision: ${row.revision}`);
  console.log(`Replacement pairs: ${pairs.length}`);

  for (const finding of findings) {
    console.log(`\nPAIR ${finding.index}: ${finding.occurrences} occurrence(s)`);

    if (finding.records.length === 0) {
      console.log('  No matching records.');
      continue;
    }

    for (const record of finding.records) {
      console.log(`  Path: ${record.path}`);
      console.log(`  Count: ${record.count}`);
      console.log(`  Original: ${record.originalCodePoints}`);
      console.log(`  Replacement: ${record.replacementCodePoints}`);
    }
  }

  const total = findings.reduce((sum, item) => sum + item.occurrences, 0);
  console.log(`\nTOTAL MATCHING OCCURRENCES: ${total}`);
} finally {
  db.close();
}

const finalHash = hashFile(dbPath);
if (finalHash !== initialHash) {
  throw new Error('Disposable database hash changed during the audit.');
}

console.log(`DATABASE HASH UNCHANGED: ${finalHash}`);
console.log('[PASS] Read-only mojibake impact audit completed.');
