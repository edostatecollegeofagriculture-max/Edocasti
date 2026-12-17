/**
 * Evaluate the relational acceptance-fee obligation returned for one student.
 * This helper is deliberately pure so the registration gate can be tested without
 * opening a database connection.
 */
export function evaluateMysqlAcceptanceFeeEligibility(
  obligations: unknown,
  studentId: string
): boolean {
  if (!Array.isArray(obligations)) {
    throw new Error('Relational acceptance-fee status is unavailable.');
  }

  const expectedStudentId = String(studentId || '').trim();
  if (!expectedStudentId) {
    throw new Error('A student ID is required to verify acceptance-fee status.');
  }

  const studentRows = obligations.filter((row: any) => {
    if (!row || typeof row !== 'object' || row.student_id == null) {
      throw new Error('Relational acceptance-fee status is unavailable.');
    }
    return String(row.student_id) === expectedStudentId;
  });

  if (studentRows.some((row: any) =>
    row.balance === null ||
    row.balance === undefined ||
    String(row.balance).trim() === '' ||
    !Number.isFinite(Number(row.balance))
  )) {
    throw new Error('Relational acceptance-fee status is unavailable.');
  }

  const acceptance = studentRows.find(
    (row: any) => String(row.fee_code || '') === 'ACCEPTANCE_FEE'
  );

  return Boolean(acceptance && Number(acceptance.balance) <= 0);
}
