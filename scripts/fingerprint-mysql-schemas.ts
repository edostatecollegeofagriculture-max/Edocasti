import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const schemaFiles = [
  'database/mysql/001_application_state.sql',
  'database/mysql/002_fee_management_schema.sql',
  'database/mysql/003_paystack_provider_attempts.sql',
  'database/mysql/004_document_fee_requests.sql',
];

const files = schemaFiles.map((relativePath) => {
  const absolutePath = path.resolve(process.cwd(), relativePath);
  if (!fs.existsSync(absolutePath) || !fs.statSync(absolutePath).isFile()) {
    throw new Error(`Required MySQL schema file is missing: ${relativePath}`);
  }
  const bytes = fs.readFileSync(absolutePath);
  if (bytes.length === 0) {
    throw new Error(`Required MySQL schema file is empty: ${relativePath}`);
  }
  return {
    path: relativePath,
    bytes: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
});

process.stdout.write(
  JSON.stringify(
    {
      algorithm: 'SHA-256',
      purpose: 'Review fingerprint only; this command does not connect to a database or execute DDL.',
      files,
    },
    null,
    2
  ) + '\n'
);
