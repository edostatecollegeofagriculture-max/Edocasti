export interface AdmissionResetResult {
  removedMatrics: string[];
  resetUserId: string | null;
}

export function resetApplicationAdmissionState(
  state: Record<string, any>,
  app: Record<string, any>,
  applicationStatus: 'Submitted' | 'PENDING' | 'UNDER_REVIEW'
): AdmissionResetResult {
  const matricNumber =
    app.admittedMatricNumber ||
    app.matricNumber ||
    app.studentMatricNumber ||
    null;
  const linkedUserId = app.userId || null;

  app.status = applicationStatus;
  app.admissionStatus = 'Pending';
  app.decision = null;
  app.decisionAt = null;
  app.decisionBy = null;
  app.admissionDecisionStatus = null;
  app.admissionDecisionAt = null;
  app.admissionDecisionBy = null;
  app.offerResponse = null;
  app.offerRespondedAt = null;
  app.isUnlockedForEdit = true;
  delete app.admittedMatricNumber;
  delete app.matricNumber;
  delete app.studentMatricNumber;
  delete app.admissionLetterIssuedAt;
  delete app.admissionLetterRendered;
  delete app.admissionLetterTemplateSnapshot;
  delete app.admissionLetterRegistrarSignatureSnapshot;
  delete app.admissionLetterSchoolStampSnapshot;
  delete app.admissionLetterFooterSnapshot;
  delete app.admissionLetterRegistrarNameSnapshot;

  const removedMatrics = new Set<string>();
  if (Array.isArray(state.students)) {
    state.students = state.students.filter((student: any) => {
      const linked =
        (linkedUserId && String(student.userId) === String(linkedUserId)) ||
        (student.applicationId && String(student.applicationId) === String(app.id)) ||
        (matricNumber && String(student.matricNumber) === String(matricNumber));

      if (linked && student.matricNumber) {
        removedMatrics.add(String(student.matricNumber));
      }
      return !linked;
    });
  }

  if (Array.isArray(state.users)) {
    const linkedUser = state.users.find(
      (user: any) => user.id === linkedUserId || (app.userId && user.id === app.userId)
    );
    if (linkedUser && linkedUser.role === 'STUDENT') {
      linkedUser.role = 'APPLICANT';
      linkedUser.matricNumber = null;
      linkedUser.studentId = null;
    }
  }

  return {
    removedMatrics: Array.from(removedMatrics),
    resetUserId: linkedUserId,
  };
}
