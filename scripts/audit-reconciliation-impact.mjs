import { DatabaseSync } from 'node:sqlite';

const file = process.argv[2];
const db = new DatabaseSync(file, { readOnly: true });

try {
  const row = db.prepare(`
    SELECT state, revision
    FROM ecasti_application_state
    WHERE singleton_id = 1
  `).get();

  if (!row) throw new Error('Application state row missing.');

  const state = JSON.parse(row.state);

  console.log(`Revision: ${row.revision}`);

  console.log('\nPROGRAMME DEFAULTS');
  for (const p of state.programmes || []) {
    console.log(JSON.stringify({
      id: p.id,
      certificationLevel: p.certificationLevel ?? '<MISSING>',
      isActive: p.isActive ?? '<MISSING>',
      qualification: p.qualification
    }));
  }

  console.log('\nCOURSE DEFAULTS');
  for (const c of state.courses || []) {
    if (c.isPublished === undefined) {
      console.log(`MISSING isPublished: ${c.id}`);
    }
  }

  console.log('\nCONSOLIDATED INVOICE CANDIDATES');
  const invoiceCandidates = (state.invoices || []).filter(inv =>
    inv &&
    !inv.isConsolidatedGrouping &&
    (
      /consolidated\s+(college\s+)?fees/i.test(String(inv.title || '')) ||
      (/\bconsolidated\b/i.test(String(inv.title || '')) &&
       /\bfees\b/i.test(String(inv.title || '')))
    )
  );

  console.log(`Count: ${invoiceCandidates.length}`);
  for (const inv of invoiceCandidates) {
    console.log(JSON.stringify({
      id: inv.id,
      title: inv.title,
      isConsolidatedGrouping: inv.isConsolidatedGrouping
    }));
  }

  console.log('\nND II REGISTRATION FILTER CANDIDATES');
  const courseLevelById = new Map(
    (state.courses || []).map(c => [String(c.id), String(c.level || '')])
  );

  const registrationCandidates = (state.registrations || []).filter(reg => {
    if (!reg || reg.level !== 'ND II' || reg.status !== 'APPROVED_BY_HOD') {
      return false;
    }

    const hasGenuineApproval = Boolean(reg.approvedBy || reg.approvedAt);
    const ids = Array.isArray(reg.courseIds) ? reg.courseIds : [];
    const allCoursesAreNd1 =
      ids.length > 0 &&
      ids.every(id => courseLevelById.get(String(id)) === 'ND I');

    return !hasGenuineApproval && allCoursesAreNd1;
  });

  console.log(`Count: ${registrationCandidates.length}`);
  for (const reg of registrationCandidates) {
    console.log(JSON.stringify({
      id: reg.id,
      level: reg.level,
      status: reg.status,
      approvedBy: reg.approvedBy ?? null,
      approvedAt: reg.approvedAt ?? null,
      courseIds: reg.courseIds
    }));
  }

  console.log('\nSCHOOL RELATIONSHIPS');
  for (const key of ['departments', 'programmes', 'courses', 'students']) {
    const missing = (state[key] || []).filter(x => !x.schoolId);
    console.log(`${key}: ${missing.length} missing schoolId`);
  }

  console.log('\n[PASS] Read-only reconciliation impact audit completed.');
} finally {
  db.close();
}