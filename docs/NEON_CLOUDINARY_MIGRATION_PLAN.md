# Neon and Cloudinary Migration Plan

## Current verified source state

- Source of truth today: local SQLite application-state singleton.
- Latest inspected SQLite revision: 1211.
- Read-only collection preflight: PASS; 34 collections; no missing or duplicate record IDs reported.
- Read-only field inventory: completed.
- Read-only media inventory: PASS; 13,829 strings scanned; 37 field paths contained media-like references.
- Media classification totals: 54 data URLs, 24 remote URLs, 64 filename references.
- The inventory did not open Neon or Cloudinary and performed no writes.

These are inventory counts, not counts of unique files. The same asset may be referenced in multiple places.

## Media classification and handling

### Embedded data URLs (54 occurrences)

The inventory found embedded image data in user signatures and profile photos; student and applicant photos; institution-wide branding settings; admission-letter branding snapshots; news article and slider images; issued-document photos; and document-branding snapshots.

These are candidates for Cloudinary migration. Before transfer, inspect each reference's actual MIME type, decoded size, and content hash in a local migration utility. Do not print or log encoded data.

### Remote URLs (24 occurrences)

All 24 detected remote URLs are in payments.authorizationUrl.

These are payment-provider navigation URLs, not media assets. Preserve them as payment metadata in Neon; do not upload them to Cloudinary or rewrite them as media references.

### Filename references (64 occurrences)

Filename references occur in student post-admission documents, application uploaded-document metadata, audit details, and uploaded-documents metadata.

A filename is not the file itself. The current inventory did not establish that corresponding binary files still exist or where they are stored. Locate and verify the actual file source before attempting transfer. Do not fabricate a Cloudinary asset for a missing file. Repository inspection found that the legacy admission upload handler writes uploaded binary files under data/uploads/admissions and records a generated storedName in uploadedDocuments. A new read-only audit compares those metadata references with that local directory and reports only matching, missing, duplicate, invalid, and unreferenced counts. Application/student document arrays also carry document URL fields, so their data URLs or references must be audited separately from this local-folder check.

## Proposed Cloudinary asset model

Keep file binaries in Cloudinary and structured metadata in Neon. A media record should retain at least: stable application asset ID; Cloudinary asset/public ID; resource type and delivery type; MIME type and format; byte size and content SHA-256; original filename as metadata; uploader user ID where applicable; timestamps; visibility classification and owning record reference; migration status and legacy source reference.

Do not store base64 payloads in Neon after a verified migration. Avoid predictable public delivery URLs for student records, identity documents, signatures, or other restricted material.

## Access and security rules

- Treat student/application uploads and official documents as private by default.
- Use authenticated or otherwise access-controlled Cloudinary delivery for restricted files; issue short-lived access URLs only after application authorization.
- Use server-side signed upload parameters or server-mediated uploads. Never expose the Cloudinary API secret in browser code.
- Validate allowed MIME types, actual file signatures, file size, and ownership on the server.
- Keep Cloudinary credentials in local environment variables during local development and in the hosting provider's secret store later. Never commit credentials.
- Public assets such as approved news/slider imagery may use public delivery only after an explicit visibility decision.
- Preserve payment-provider URLs as payment metadata; do not treat them as uploads.

## Safe migration sequence

1. Keep SQLite as the authoritative source while migration is developed.
2. Inventory actual file availability without printing file content or sensitive values.
3. Implement and test the Cloudinary adapter using test assets only.
4. Implement a dry-run media migration that reports counts, missing files, invalid data URLs, MIME mismatches, and hashes without uploading or changing SQLite.
5. Upload verified assets to a non-production Cloudinary folder with deterministic IDs or idempotency checks.
6. Verify each uploaded asset by content hash/size and access policy.
7. Write Neon media metadata and update application references only in an explicitly approved migration transaction.
8. Test application authorization, document rendering, upload, download, replacement, and deletion.
9. Retain original SQLite and source files until reconciliation and rollback tests pass.

## Neon architecture requirement

Neon is intended to become the relational system of record for the whole application, not merely a JSON state blob. The relational schema must cover every application domain and preserve stable IDs, relationships, audit history, and fee/payment invariants.

Do not switch the application to the existing partial PostgreSQL state adapter as if that completed the migration. Map each collection and relationship, implement repositories and transactional service paths, and verify parity before changing the active adapter.

## Explicitly not done

- No SQLite records or files were changed.
- No Neon schema or data was changed.
- No Cloudinary account or asset was accessed.
- No payment settings were changed.
- No production hosting configuration was changed.

## Next implementation gate

Before any upload or database write, complete a local-only binary availability audit and implement a Cloudinary adapter with tests for private/public delivery policy, signed upload authorization, deletion authorization, and failure handling. Then run a dry-run migration and review its report.


## Follow-up diagnostic for missing admission files

Run `npm run diagnose:sqlite-missing-admission-files:readonly` after the initial local-file audit reports missing files. This diagnostic checks whether the missing generated stored-name references exist elsewhere under `data/uploads`, and whether matching references appear in application/student document state by record ID, stored name, or original filename. It reports only aggregate counts and field paths. It does not print filenames, identifiers, URLs, filesystem paths, record values, or file contents, and it performs no writes or external service connections. Original-filename matches are clues only; they do not prove two records refer to the same binary.

## Full local-only media availability audit

Run `npm run audit:sqlite-all-media:readonly` after pulling the migration branch. This scans the SQLite state and the local `data/uploads` tree. It validates that embedded data URLs can be decoded in memory, totals their decoded byte sizes, counts unique SHA-256 content fingerprints without printing them, checks generated `storedName` references against the admissions directory, and checks other filename references by basename across the uploads tree.

The report contains field paths and aggregate counts only. It never prints record values, filenames, URLs, filesystem paths, embedded payloads, or hashes. It does not create temporary files, modify SQLite, contact Neon, or contact Cloudinary.

Important limitations: a filename match is only a candidate match, not proof that it is the correct document; repeated filenames may refer to different files. A syntactically valid data URL is not yet proof that its bytes match the declared MIME type or represent a safely renderable image/document. The audit is a local availability/reconciliation gate, not an upload or migration. Review its aggregate results before implementing a dry-run transfer.

## Private dry-run media migration manifest

After the read-only media availability audit, run `npm run manifest:sqlite-media:dry-run`. The command reads the SQLite singleton in read-only mode, decodes Data URLs in memory, groups identical content by SHA-256, records declared and signature-detected MIME types, inspects the 22 admission-document metadata records against local files, and links available document metadata to application/student/audit-log references where stable IDs or unique original filenames match.

It writes a private local manifest to `data/media-migration-manifest.private.json`. The `data/` directory is gitignored. The manifest intentionally contains record IDs, filenames, relative file paths, and content fingerprints for local reconciliation; do not commit it or post its contents publicly. The terminal output contains aggregate counts only.

This is a dry run: it does not upload files, change SQLite rows, connect to Neon, or connect to Cloudinary. Review every MIME mismatch and missing file before authorizing a separate upload phase. A matching MIME signature is a basic file-type check, not a malware scan or guarantee that a file is safe to render.

## Read-only recovery search for missing admission uploads

Run `npm run recover:sqlite-missing-admission:readonly` after pulling the migration branch. This checks the local `backups/`, `_backup/`, `data/backups/`, and matching named EDOCASTI backup/update directories for exact generated stored filenames and original filenames associated with admission documents that are missing from `data/uploads/admissions`.

The report prints only backup-root categories and counts. Exact generated-name matches are stronger recovery leads; original-filename matches are weaker because filenames can collide. Archive files are counted but not extracted or inspected. No file contents are read, no files are copied, renamed, deleted, or modified, and SQLite is opened read-only. No Neon or Cloudinary connection is opened.

If a candidate is found, verify it against the private manifest's expected size and SHA-256 fingerprint before restoring it. For these two missing files, the expected fingerprint is not available from the missing source file, so matching the stored filename alone is not sufficient proof. Do not overwrite an existing file or alter document metadata as part of this audit.
