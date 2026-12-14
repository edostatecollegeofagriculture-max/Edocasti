import crypto from 'node:crypto';
import { utcNowIso } from '../db';
import { getPgClient } from '../neon';

export const ND_PASS_MARK = 40;
export const MAX_SOURCE_AGE_SECONDS = 24 * 60 * 60;

export function computeHonoursClassFromCgpa(cgpa: number): string {
  if (cgpa >= 3.5) return 'Distinction';
  if (cgpa >= 3.0) return 'Upper Credit';
  if (cgpa >= 2.5) return 'Lower Credit';
  if (cgpa >= 2.0) return 'Pass';
  return 'Third Class';
}

export function normalizeNdCourseLevel(raw: unknown): string {
  const clean = String(raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (clean === 'BASIC I' || clean === 'BASIC 1' || clean === 'BASIC_I' || clean === 'BASIC') return 'Basic I';
  if (clean === 'ND I' || clean === 'ND 1' || clean === 'ND_I' || clean === 'ND1') return 'ND I';
  if (clean === 'ND II' || clean === 'ND 2' || clean === 'ND_II' || clean === 'ND2') return 'ND II';
  if (clean === 'HND I' || clean === 'HND 1' || clean === 'HND_I' || clean === 'HND1') return 'HND I';
  if (clean === 'HND II' || clean === 'HND 2' || clean === 'HND_II' || clean === 'HND2') return 'HND II';
  return String(raw || '').trim();
}

export function resolveStudentCurrentStage(student: Record<string, any>): string {
  const rawStage = String(student.progressionStage || '').trim().toUpperCase();
  const rawStatus = String(student.progressionStatus || '').trim().toUpperCase();
  if (rawStage === 'GRADUATED' || rawStatus === 'GRADUATED' || student.academicStatus === 'Graduated') {
    return 'GRADUATED';
  }
  if (rawStage === 'EXTENSION_1' || rawStage === 'EXTENSION_2' || rawStage === 'EXTENSION_3') {
    return rawStage;
  }
  if (rawStage === 'BASIC_I' || rawStage === 'BASIC I') return 'BASIC_I';
  if (rawStage === 'HND_II' || rawStage === 'HND II' || rawStage === 'HND 2') return 'HND_II';
  if (rawStage === 'HND_I' || rawStage === 'HND I' || rawStage === 'HND 1') return 'HND_I';
  if (rawStage === 'ND_II' || rawStage === 'ND II' || rawStage === 'ND 2') return 'ND_II';
  if (rawStage === 'ND_I' || rawStage === 'ND I' || rawStage === 'ND 1') return 'ND_I';

  const normLevel = normalizeNdCourseLevel(student.level);
  if (/EXT\.?\s*YEAR/i.test(String(student.level || ''))) {
    const extNum = Number(student.extensionYear || 0);
    if (extNum >= 1 && extNum <= 3) return `EXTENSION_${extNum}`;
    return normLevel.startsWith('HND') ? 'HND_II' : 'ND_II';
  }
  if (normLevel === 'Basic I') return 'BASIC_I';
  if (normLevel === 'HND II') return 'HND_II';
  if (normLevel === 'HND I') return 'HND_I';
  if (normLevel === 'ND II') return 'ND_II';
  return 'ND_I';
}

export function evaluateCourseResults(results: any[], passMark: number) {
  const published = results
    .filter((r) => r.status === 'PUBLISHED')
    .sort((a, b) =>
      `${b.session || ''}|${b.semester || ''}`.localeCompare(`${a.session || ''}|${a.semester || ''}`)
    );

  const passing = published.find((r) => Number.isFinite(Number(r.totalScore)) && Number(r.totalScore) >= passMark);
  if (passing) {
    const out: Record<string, any> = {
      status: 'PASSED',
      publishedScore: Number(passing.totalScore),
    };
    if (passing.grade !== undefined && passing.grade !== null) {
      out.publishedGrade = passing.grade;
    }
    return out;
  }

  if (published.length > 0) {
    const latest = published[0];
    const out: Record<string, any> = {
      status: 'FAILED',
      publishedScore: Number(latest.totalScore),
    };
    if (latest.grade !== undefined && latest.grade !== null) {
      out.publishedGrade = latest.grade;
    }
    return out;
  }

  return { status: results.length > 0 ? 'UNPUBLISHED_RESULT' : 'MISSING_RESULT' };
}

export function evaluateNdGraduationEligibility(state: Record<string, any>, studentId: string) {
  const student = (state.students || []).find((s: any) => s.id === studentId);
  if (!student) {
    throw new Error('Student record not found.');
  }

  const programmeObj = (state.programmes || []).find((p: any) => p.id === student.programmeId);
  const certLevel =
    programmeObj?.certificationLevel ||
    (programmeObj?.qualification === 'HND'
      ? 'HND'
      : programmeObj?.qualification === 'Basic' || programmeObj?.qualification === 'Certificate'
      ? 'Basic'
      : 'ND');
  const stageLevels =
    certLevel === 'Basic'
      ? new Set(['Basic I'])
      : certLevel === 'HND'
      ? new Set(['HND I', 'HND II'])
      : new Set(['ND I', 'ND II']);

  const requiredCourses = (state.courses || []).filter(
    (c: any) =>
      c.programmeId === student.programmeId &&
      c.isCompulsory === true &&
      stageLevels.has(normalizeNdCourseLevel(c.level))
  );
  const unmappedCompulsory = (state.courses || []).filter(
    (c: any) =>
      !c.programmeId &&
      c.departmentId === student.departmentId &&
      c.isCompulsory === true &&
      stageLevels.has(normalizeNdCourseLevel(c.level))
  );

  const warnings: string[] = [];
  if (requiredCourses.length === 0) {
    warnings.push(
      `No compulsory ${certLevel} courses are explicitly assigned to this programme. Graduation eligibility cannot be confirmed.`
    );
  }
  if (unmappedCompulsory.length > 0) {
    warnings.push(
      `${unmappedCompulsory.length} compulsory ${certLevel} course(s) in the student's department are not assigned to a programme. Review course configuration.`
    );
  }

  const describeUnpublishedWorkflow = (result: Record<string, any>) => {
    const st = String(result.status || 'SUBMITTED');
    if (st === 'SUBMITTED') return 'Scores submitted by lecturer — awaiting HOD review';
    if (st === 'HOD_APPROVED') return 'Approved by HOD — awaiting Exam Officer moderation & publication';
    if (st === 'RETURNED_FOR_CORRECTION') return 'Returned to lecturer for correction — awaiting resubmission';
    if (st === 'REJECTED') return 'Rejected during review — awaiting lecturer resubmission';
    if (st === 'DRAFT') return 'Draft score saved — not yet submitted by lecturer';
    return 'Awaiting official result publication';
  };

  const allResults = state.results || [];
  const coursesChecks = requiredCourses.map((course: any) => {
    const normLevel = normalizeNdCourseLevel(course.level);
    const courseResults = allResults.filter((r: any) => r.studentId === studentId && r.courseId === course.id);
    const published = courseResults
      .filter((r: any) => r.status === 'PUBLISHED')
      .sort((a: any, b: any) =>
        `${b.session || ''}|${b.semester || ''}`.localeCompare(`${a.session || ''}|${a.semester || ''}`)
      );

    const passing = published.find((r: any) => Number(r.totalScore || 0) >= ND_PASS_MARK);
    if (passing) {
      return {
        courseId: course.id,
        code: course.code,
        title: course.title,
        level: normLevel,
        semester: course.semester,
        status: 'PASSED',
        latestResultStatus: 'PUBLISHED',
        statusDescription: `Passed (${passing.grade || 'Pass'})`,
        publishedScore: Number(passing.totalScore),
        publishedGrade: passing.grade,
      };
    }

    const latestPublished = published[0];
    if (latestPublished) {
      return {
        courseId: course.id,
        code: course.code,
        title: course.title,
        level: normLevel,
        semester: course.semester,
        status: 'FAILED',
        latestResultStatus: 'PUBLISHED',
        statusDescription: `Published score ${Number(latestPublished.totalScore)} (${latestPublished.grade || 'F'}) is below ${ND_PASS_MARK}% pass mark`,
        publishedScore: Number(latestPublished.totalScore),
        publishedGrade: latestPublished.grade,
      };
    }

    if (courseResults.length > 0) {
      const sortedAny = [...courseResults].sort((a: any, b: any) =>
        String(b.submittedAt || b.session || '').localeCompare(String(a.submittedAt || a.session || ''))
      );
      const latestAny = sortedAny[0];
      return {
        courseId: course.id,
        code: course.code,
        title: course.title,
        level: normLevel,
        semester: course.semester,
        status: 'UNPUBLISHED_RESULT',
        latestResultStatus: String(latestAny.status || 'SUBMITTED'),
        latestSession: latestAny.session || null,
        latestSemester: latestAny.semester || course.semester,
        statusDescription: describeUnpublishedWorkflow(latestAny),
      };
    }

    return {
      courseId: course.id,
      code: course.code,
      title: course.title,
      level: normLevel,
      semester: course.semester,
      status: 'MISSING_RESULT',
      latestResultStatus: null,
      statusDescription: 'No published or submitted result on record yet',
    };
  });

  const passedCount = coursesChecks.filter((c: any) => c.status === 'PASSED').length;
  const failedCount = coursesChecks.filter((c: any) => c.status === 'FAILED').length;
  const missingCount = coursesChecks.filter((c: any) => c.status === 'MISSING_RESULT').length;
  const unpublishedCount = coursesChecks.filter((c: any) => c.status === 'UNPUBLISHED_RESULT').length;
  const outstandingCount = coursesChecks.length - passedCount;

  const nd1Courses = coursesChecks.filter((c: any) => c.level === 'ND I');
  const nd2Courses = coursesChecks.filter((c: any) => c.level === 'ND II');
  const nd1Total = nd1Courses.length;
  const nd1Passed = nd1Courses.filter((c: any) => c.status === 'PASSED').length;
  const nd2Total = nd2Courses.length;
  const nd2Passed = nd2Courses.filter((c: any) => c.status === 'PASSED').length;

  const currentStage = resolveStudentCurrentStage(student);
  const progressionStatus =
    student.progressionStatus ||
    (currentStage === 'GRADUATED' ? 'GRADUATED' : currentStage.startsWith('EXTENSION_') ? 'EXTENSION' : 'ACTIVE');

  let extensionYear = student.extensionYear;
  if (extensionYear === undefined || extensionYear === null) {
    extensionYear =
      currentStage === 'EXTENSION_1'
        ? 1
        : currentStage === 'EXTENSION_2'
        ? 2
        : currentStage === 'EXTENSION_3'
        ? 3
        : 0;
  }

  const configurationValid = requiredCourses.length > 0 && unmappedCompulsory.length === 0;
  const preliminaryEligible = configurationValid && outstandingCount === 0;
  const isFirstYearOfTwoYear = currentStage === 'ND_I' || currentStage === 'HND_I';
  const atFinalStage = !isFirstYearOfTwoYear;
  const eligible = preliminaryEligible && atFinalStage && progressionStatus !== 'WITHDRAWN';

  if (isFirstYearOfTwoYear) {
    warnings.push(`Student is currently in ${certLevel} I. Graduation evaluation occurs from ${certLevel} II onward.`);
  } else if (outstandingCount > 0 && currentStage === 'EXTENSION_3') {
    warnings.push(
      `Student has reached 3 extension years with ${outstandingCount} outstanding compulsory course(s). Advancing this session will graduate the student with Third Class.`
    );
  } else if (outstandingCount > 0) {
    warnings.push(
      `${outstandingCount} compulsory ND I/ND II course(s) are still outstanding. Student will enter Extension until all compulsory courses are passed (up to 3 years, then Third Class).`
    );
  }

  const outstandingRequirements = coursesChecks
    .filter((c: any) => c.status !== 'PASSED')
    .map((c: any) => ({
      courseId: c.courseId,
      code: c.code,
      title: c.title,
      level: c.level,
      semester: c.semester,
      status: c.status,
      reasonCategory: c.status,
      latestResultStatus: c.latestResultStatus,
      statusDescription: c.statusDescription,
    }));

  const requirementsChecklist = [
    {
      key: 'nd1_compulsory',
      label: 'ND I Compulsory Courses Passed',
      met: nd1Total > 0 && nd1Passed === nd1Total,
      detail: nd1Total > 0 ? `${nd1Passed} of ${nd1Total} passed` : 'No ND I compulsory courses mapped',
    },
    {
      key: 'nd2_compulsory',
      label: 'ND II Compulsory Courses Passed',
      met: nd2Total > 0 && nd2Passed === nd2Total,
      detail: nd2Total > 0 ? `${nd2Passed} of ${nd2Total} passed` : 'No ND II compulsory courses mapped',
    },
    {
      key: 'results_published',
      label: 'All Compulsory Results Published',
      met: missingCount === 0 && unpublishedCount === 0 && configurationValid,
      detail:
        missingCount === 0 && unpublishedCount === 0
          ? 'All compulsory course results are published'
          : `${unpublishedCount} awaiting publication, ${missingCount} missing result(s)`,
    },
    {
      key: 'failed_courses_cleared',
      label: 'Zero Failed Compulsory Courses',
      met: failedCount === 0 && configurationValid,
      detail:
        failedCount === 0
          ? 'No failed compulsory courses'
          : `${failedCount} failed compulsory course(s) require resit/clearance`,
    },
    {
      key: 'graduation_stage',
      label: 'Eligible for Graduation Review',
      met: currentStage === 'GRADUATED' || eligible,
      detail:
        currentStage === 'GRADUATED'
          ? `Graduated (${student.graduationClass || 'Approved'})`
          : currentStage === 'ND_I'
          ? 'Student must complete ND I and advance to ND II first'
          : eligible
          ? 'All academic graduation requirements met'
          : 'Blocked until outstanding compulsory courses are cleared',
    },
  ];

  let blockedReason: string | null = null;
  let assessmentHeadline = 'Academic Standing Under Review';
  const nextSteps: string[] = [];

  if (currentStage === 'GRADUATED') {
    assessmentHeadline = `Graduated (${student.graduationClass || 'Approved'})`;
    nextSteps.push('All ND graduation requirements have been completed.');
  } else if (progressionStatus === 'WITHDRAWN') {
    assessmentHeadline = 'Withdrawn — Progression Halted';
    blockedReason = 'Your student status is marked Withdrawn.';
    nextSteps.push('Contact the Office of the College Registrar for academic standing inquiries.');
  } else if (!configurationValid) {
    assessmentHeadline = 'Curriculum Configuration Pending';
    blockedReason =
      warnings[0] || 'Compulsory programme courses must be fully configured before graduation clearance.';
    nextSteps.push('Contact your HOD or the Registry to verify compulsory courses for your programme.');
  } else if (currentStage === 'ND_I' || currentStage === 'HND_I') {
    const yearOneLabel = certLevel === 'HND' ? 'HND I' : 'ND I';
    const yearTwoLabel = certLevel === 'HND' ? 'HND II' : 'ND II';
    const yearOneCourses = coursesChecks.filter((c: any) => c.level === yearOneLabel);
    const y1Total = yearOneCourses.length;
    const y1Passed = yearOneCourses.filter((c: any) => c.status === 'PASSED').length;
    assessmentHeadline =
      y1Passed === y1Total && y1Total > 0
        ? `${yearOneLabel} Compulsory Courses Cleared — Eligible to Advance to ${yearTwoLabel}`
        : `${yearOneLabel} In Progress (${y1Passed}/${y1Total} ${yearOneLabel} compulsory courses passed)`;
    if (y1Total - y1Passed > 0) {
      blockedReason = `${y1Total - y1Passed} ${yearOneLabel} compulsory course(s) do not yet have published passing grades.`;
      nextSteps.push(`Ensure all ${yearOneLabel} registered courses have scores submitted, HOD-approved, and published by the Exam Officer.`);
    } else {
      nextSteps.push(`Eligible for Dean advancement to ${yearTwoLabel} at the close of the ${yearOneLabel} session.`);
    }
  } else if (eligible) {
    assessmentHeadline = `Eligible for ${certLevel} Graduation`;
    nextSteps.push(`All compulsory ${certLevel} courses are passed and published. Ready for Dean graduation approval.`);
  } else {
    assessmentHeadline =
      progressionStatus === 'EXTENSION'
        ? `Extension Year ${extensionYear || 1} — ${outstandingCount} Outstanding Compulsory Course(s)`
        : `Not Yet Eligible for Graduation — ${outstandingCount} Outstanding Course(s)`;
    const parts: string[] = [];
    if (unpublishedCount > 0) parts.push(`${unpublishedCount} awaiting publication`);
    if (missingCount > 0) parts.push(`${missingCount} without submitted results`);
    if (failedCount > 0) parts.push(`${failedCount} failed (below ${ND_PASS_MARK}%)`);
    blockedReason = `Graduation is currently blocked because ${outstandingCount} compulsory course(s) are not yet passed (${parts.join(', ')}).`;
    if (unpublishedCount > 0) {
      nextSteps.push('Follow up with your Department/HOD and Exam Officer for publication of submitted results.');
    }
    if (missingCount > 0) {
      nextSteps.push('Register and sit any outstanding compulsory courses whose results are missing.');
    }
    if (failedCount > 0) {
      nextSteps.push('Retake and pass all failed compulsory courses (minimum score 40%).');
    }
  }

  const programme = (state.programmes || []).find((p: any) => p.id === student.programmeId);
  const department = (state.departments || []).find((d: any) => d.id === student.departmentId);
  const qualification = programme?.qualification || 'ND';

  const minCgpaConfigured = Number(
    programme?.minCgpa ?? state.settings?.minGraduationCgpa ?? 0
  );
  const cgpaVal = Number(student.cgpa || 0);
  const minCgpaMet =
    !Number.isFinite(minCgpaConfigured) || minCgpaConfigured <= 0 || cgpaVal >= minCgpaConfigured;
  if (!minCgpaMet && preliminaryEligible && atFinalStage) {
    warnings.push(
      `Current CGPA (${cgpaVal.toFixed(2)}) is below the configured minimum graduation CGPA (${minCgpaConfigured.toFixed(2)}).`
    );
  }

  const effectiveEligible = eligible && minCgpaMet;

  // Accurate non-graduating categorization (never marks pending/unpublished results as failed)
  const nonGraduatingReasons: string[] = [];
  let nonGraduatingCategory = 'NONE';
  if (currentStage !== 'GRADUATED') {
    if (progressionStatus === 'WITHDRAWN') {
      nonGraduatingCategory = 'WITHDRAWN';
      nonGraduatingReasons.push('Student academic status is Withdrawn');
    } else if (!configurationValid) {
      nonGraduatingCategory = 'INCOMPLETE_PROGRAMME_REQUIREMENTS';
      nonGraduatingReasons.push(
        requiredCourses.length === 0
          ? 'Incomplete programme requirements (no compulsory ND courses configured)'
          : 'Incomplete programme requirements (unmapped compulsory departmental courses)'
      );
    } else {
      if (failedCount > 0) {
        nonGraduatingCategory = 'FAILED_COMPULSORY_COURSE';
        nonGraduatingReasons.push(`Failed compulsory course (${failedCount})`);
      }
      const underReviewCount = coursesChecks.filter(
        (c: any) =>
          c.status === 'UNPUBLISHED_RESULT' &&
          ['SUBMITTED', 'HOD_APPROVED', 'RETURNED_FOR_CORRECTION', 'REJECTED'].includes(
            String(c.latestResultStatus || '')
          )
      ).length;
      const awaitingPubCount = unpublishedCount - underReviewCount;
      if (unpublishedCount > 0) {
        if (nonGraduatingCategory === 'NONE') {
          nonGraduatingCategory =
            underReviewCount > 0 && awaitingPubCount === 0
              ? 'RESULT_UNDER_REVIEW'
              : 'AWAITING_RESULT_PUBLICATION';
        }
        if (underReviewCount > 0) {
          nonGraduatingReasons.push(`Result under review (${underReviewCount})`);
        }
        if (awaitingPubCount > 0) {
          nonGraduatingReasons.push(`Awaiting result publication (${awaitingPubCount})`);
        }
      }
      if (missingCount > 0) {
        if (nonGraduatingCategory === 'NONE') {
          nonGraduatingCategory = 'OUTSTANDING_COMPULSORY_COURSE';
        }
        nonGraduatingReasons.push(`Outstanding compulsory course (${missingCount} without result)`);
      }
      if (!minCgpaMet) {
        if (nonGraduatingCategory === 'NONE') {
          nonGraduatingCategory = 'INCOMPLETE_PROGRAMME_REQUIREMENTS';
        }
        nonGraduatingReasons.push(
          `Minimum CGPA requirement (${minCgpaConfigured.toFixed(2)}) not met`
        );
      }
      if ((currentStage === 'ND_I' || currentStage === 'HND_I') && nonGraduatingReasons.length === 0) {
        nonGraduatingCategory = 'INCOMPLETE_PROGRAMME_REQUIREMENTS';
        nonGraduatingReasons.push(`Currently in ${certLevel} I (awaiting advancement to ${certLevel} II)`);
      } else if (currentStage === 'ND_I' || currentStage === 'HND_I') {
        nonGraduatingReasons.push(`Currently in ${certLevel} I`);
      }
    }
  }

  const currentSession = String(
    student.progressionSession || state.settings?.currentSession || '2025/2026'
  );
  const allCompulsoryPublished = missingCount === 0 && unpublishedCount === 0 && configurationValid;
  const projectedGraduationClass =
    currentStage === 'GRADUATED'
      ? (student.graduationClass ?? computeHonoursClassFromCgpa(cgpaVal))
      : effectiveEligible
      ? computeHonoursClassFromCgpa(cgpaVal)
      : null;

  return {
    studentId,
    programmeId: student.programmeId,
    programmeName: programme?.name || null,
    departmentName: department?.name || null,
    qualification,
    cgpa: cgpaVal,
    eligible: effectiveEligible,
    preliminaryEligible: preliminaryEligible && minCgpaMet,
    eligibilityBasis: 'LIVE_EVALUATION',
    configurationValid,
    allCompulsoryPublished,
    passMark: ND_PASS_MARK,
    requiredCourseCount: coursesChecks.length,
    passedCourseCount: passedCount,
    outstandingCourseCount: outstandingCount,
    missingResultCount: missingCount,
    unpublishedResultCount: unpublishedCount,
    failedCourseCount: failedCount,
    unmappedCompulsoryCourseCount: unmappedCompulsory.length,
    nd1TotalCount: nd1Total,
    nd1PassedCount: nd1Passed,
    nd2TotalCount: nd2Total,
    nd2PassedCount: nd2Passed,
    currentStage,
    progressionStatus,
    currentSession,
    extensionYear,
    graduationClass: student.graduationClass ?? null,
    projectedGraduationClass,
    graduationDate: student.graduationDate ?? null,
    graduationSession: student.graduationSession ?? null,
    graduationQualification: student.graduationQualification ?? (currentStage === 'GRADUATED' ? qualification : null),
    graduationApprovedBy: student.graduationApprovedBy ?? null,
    nonGraduatingCategory,
    nonGraduatingReasons,
    assessmentHeadline,
    blockedReason,
    nextSteps,
    outstandingRequirements,
    requirementsChecklist,
    courses: coursesChecks,
    warnings,
  };
}

export function advanceLiveStudentProgression(
  state: Record<string, any>,
  studentId: string,
  academicSession: string,
  decidedBy: string,
  decisionMethod: 'INDIVIDUAL' | 'BULK' = 'INDIVIDUAL'
) {
  const student = (state.students || []).find((s: any) => s.id === studentId);
  if (!student) {
    throw new Error('Student record not found.');
  }

  const programme = (state.programmes || []).find((p: any) => p.id === student.programmeId);
  if (!programme) {
    throw new Error('Student programme not found.');
  }
  const certLevel =
    programme.certificationLevel ||
    (programme.qualification === 'HND'
      ? 'HND'
      : programme.qualification === 'Basic' || programme.qualification === 'Certificate'
      ? 'Basic'
      : 'ND');

  if (!Array.isArray(state.progressionHistory)) {
    state.progressionHistory = [];
  }
  const historyList: any[] = state.progressionHistory;

  const currentStage = resolveStudentCurrentStage(student);
  const currentStatus =
    student.progressionStatus ||
    (currentStage === 'GRADUATED' ? 'GRADUATED' : currentStage.startsWith('EXTENSION_') ? 'EXTENSION' : 'ACTIVE');

  if (currentStage === 'GRADUATED') {
    throw new Error('Student has already graduated and cannot be advanced further.');
  }
  if (currentStatus === 'WITHDRAWN') {
    throw new Error('Withdrawn students cannot be advanced.');
  }

  if (historyList.some((h) => h.studentId === studentId && h.session === academicSession)) {
    throw new Error(`A progression decision has already been recorded for session ${academicSession}.`);
  }

  const eligibility = evaluateNdGraduationEligibility(state, studentId);
  const outstandingCourseIds = eligibility.courses
    .filter((c: any) => c.status !== 'PASSED')
    .map((c: any) => c.courseId);

  let nextExtYear = Number(student.extensionYear || 0);
  let graduationClass = student.graduationClass;
  let toStage = '';
  let toStatus = '';
  let decisionType = '';
  let reason = '';

  if (currentStage === 'BASIC_I') {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = 'GRADUATED';
      toStatus = 'GRADUATED';
      nextExtYear = 0;
      decisionType = 'GRADUATED';
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Passed all ${eligibility.requiredCourseCount} required Basic Certificate courses and graduated (${graduationClass}).`;
      student.academicStatus = 'Graduated';
      student.graduationClass = graduationClass;
    } else {
      toStage = 'EXTENSION_1';
      toStatus = 'EXTENSION';
      nextExtYear = 1;
      decisionType = 'EXTENDED_YEAR_1';
      reason = `${eligibility.outstandingCourseCount} compulsory Basic Certificate course(s) outstanding; placed on Extension Year 1.`;
      student.level = 'Basic I (Ext. Year 1)';
    }
  } else if (currentStage === 'ND_I') {
    toStage = 'ND_II';
    toStatus = 'ACTIVE';
    nextExtYear = 0;
    decisionType = 'PROMOTED_TO_ND_II';
    reason = 'Completed ND I academic session and promoted to ND II.';
    student.level = 'ND II';
  } else if (currentStage === 'HND_I') {
    toStage = 'HND_II';
    toStatus = 'ACTIVE';
    nextExtYear = 0;
    decisionType = 'PROMOTED_TO_HND_II';
    reason = 'Completed HND I academic session and promoted to HND II.';
    student.level = 'HND II';
  } else if (currentStage === 'ND_II' || currentStage === 'HND_II') {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = 'GRADUATED';
      toStatus = 'GRADUATED';
      nextExtYear = 0;
      decisionType = 'GRADUATED';
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Passed all ${eligibility.requiredCourseCount} required ${certLevel} courses and graduated (${graduationClass}).`;
      student.academicStatus = 'Graduated';
      student.graduationClass = graduationClass;
    } else {
      toStage = 'EXTENSION_1';
      toStatus = 'EXTENSION';
      nextExtYear = 1;
      decisionType = 'EXTENDED_YEAR_1';
      reason =
        eligibility.requiredCourseCount === 0
          ? `No compulsory ${certLevel} curriculum configured; placed on Extension Year 1.`
          : `${eligibility.outstandingCourseCount} compulsory ${certLevel} course(s) outstanding; placed on Extension Year 1.`;
      student.level = `${certLevel} II (Ext. Year 1)`;
    }
  } else if (currentStage === 'EXTENSION_1') {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = 'GRADUATED';
      toStatus = 'GRADUATED';
      nextExtYear = 1;
      decisionType = 'GRADUATED';
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Cleared all compulsory ND I & ND II courses during Extension Year 1 and graduated (${graduationClass}).`;
      student.academicStatus = 'Graduated';
      student.graduationClass = graduationClass;
    } else {
      toStage = 'EXTENSION_2';
      toStatus = 'EXTENSION';
      nextExtYear = 2;
      decisionType = 'EXTENDED_YEAR_2';
      reason = `${eligibility.outstandingCourseCount} compulsory course(s) still outstanding after Extension Year 1; moved to Extension Year 2.`;
      student.level = 'ND II (Ext. Year 2)';
    }
  } else if (currentStage === 'EXTENSION_2') {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = 'GRADUATED';
      toStatus = 'GRADUATED';
      nextExtYear = 2;
      decisionType = 'GRADUATED';
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Cleared all compulsory ND I & ND II courses during Extension Year 2 and graduated (${graduationClass}).`;
      student.academicStatus = 'Graduated';
      student.graduationClass = graduationClass;
    } else {
      toStage = 'EXTENSION_3';
      toStatus = 'EXTENSION';
      nextExtYear = 3;
      decisionType = 'EXTENDED_YEAR_3';
      reason = `${eligibility.outstandingCourseCount} compulsory course(s) still outstanding after Extension Year 2; moved to Extension Year 3 (final extension year).`;
      student.level = 'ND II (Ext. Year 3)';
    }
  } else {
    if (eligibility.configurationValid && eligibility.outstandingCourseCount === 0) {
      toStage = 'GRADUATED';
      toStatus = 'GRADUATED';
      nextExtYear = 3;
      decisionType = 'GRADUATED';
      graduationClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      reason = `Cleared all compulsory ND I & ND II courses during Extension Year 3 and graduated (${graduationClass}).`;
      student.academicStatus = 'Graduated';
      student.graduationClass = graduationClass;
    } else {
      toStage = 'GRADUATED';
      toStatus = 'GRADUATED';
      nextExtYear = 3;
      decisionType = 'THIRD_CLASS_POLICY_GRADUATION';
      graduationClass = 'Third Class';
      reason = 'Could not pass all required ND I & ND II courses after 3 extension years; issued Third Class per institutional policy.';
      student.academicStatus = 'Graduated';
      student.graduationClass = 'Third Class';
      student.level = 'ND II (Third Class)';
    }
  }

  student.progressionStage = toStage;
  student.progressionStatus = toStatus;
  student.extensionYear = nextExtYear;
  student.progressionSession = academicSession;
  if (toStage === 'GRADUATED') {
    student.graduationDate = student.graduationDate || utcNowIso();
    student.graduationSession = student.graduationSession || academicSession;
    student.graduatingProgrammeId = student.programmeId;
    student.graduationQualification = programme.qualification;
  }

  const existingEntries = historyList.filter((h) => h.studentId === studentId);
  const historyId = `prgh-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const historyEntry = {
    id: historyId,
    studentId,
    sequence: existingEntries.length + 1,
    fromStage: currentStage,
    toStage,
    fromStatus: currentStatus,
    toStatus,
    session: academicSession,
    extensionYear: nextExtYear,
    decisionType,
    decisionMethod,
    graduationClass,
    reason,
    decidedBy,
    date: utcNowIso(),
  };
  historyList.push(historyEntry);

  const updatedEligibility = evaluateNdGraduationEligibility(state, studentId);
  return {
    decision: {
      studentId,
      academicSession,
      fromStage: currentStage,
      toStage,
      fromStatus: currentStatus,
      toStatus,
      extensionYear: nextExtYear,
      decisionType,
      decisionMethod,
      graduationClass,
      reason,
      outstandingCourseIds,
      historyId,
    },
    eligibility: updatedEligibility,
  };
}

function resolveAuthoritativeGraduationSession(
  state: Record<string, any>,
  student: Record<string, any>,
  explicitSession?: string
): string {
  if (explicitSession && explicitSession.trim()) return explicitSession.trim();
  if (student.graduationSession && String(student.graduationSession).trim()) {
    return String(student.graduationSession).trim();
  }
  const publishedSessions = (state.results || [])
    .filter((r: any) => r.studentId === student.id && r.status === 'PUBLISHED' && r.session)
    .map((r: any) => String(r.session).trim())
    .filter(Boolean)
    .sort((a: string, b: string) => b.localeCompare(a));
  if (publishedSessions.length > 0) return publishedSessions[0];
  if (student.progressionSession && String(student.progressionSession).trim()) {
    return String(student.progressionSession).trim();
  }
  return String(state.settings?.currentSession || '2025/2026');
}

function syncStudentCgpaFromPublished(state: Record<string, any>, student: Record<string, any>): void {
  const publishedResults = (state.results || []).filter(
    (r: any) => r.studentId === student.id && r.status === 'PUBLISHED'
  );
  if (publishedResults.length === 0) {
    student.cgpa = 0;
    student.totalCreditsEarned = 0;
    return;
  }
  let totalWeighted = 0;
  let totalUnits = 0;
  let earnedCredits = 0;
  for (const r of publishedResults) {
    const crs = (state.courses || []).find((c: any) => c.id === r.courseId);
    const units = crs ? Number.parseInt(String(crs.creditUnits ?? 3), 10) : 3;
    const gp = Number(r.gradePoint || 0);
    totalWeighted += gp * units;
    totalUnits += units;
    if (gp > 0) earnedCredits += units;
  }
  if (totalUnits > 0) {
    student.cgpa = Math.round((totalWeighted / totalUnits) * 100) / 100;
    student.totalCreditsEarned = earnedCredits;
  }
}

export function approveStudentGraduation(
  state: Record<string, any>,
  studentId: string,
  params: {
    academicSession?: string;
    approvedBy: string;
    approvedByUserId?: string;
    notes?: string;
  }
) {
  const student = (state.students || []).find((s: any) => s.id === studentId);
  if (!student) {
    throw new Error('Student record not found.');
  }

  const programme = (state.programmes || []).find((p: any) => p.id === student.programmeId);
  if (!programme) {
    throw new Error('Student programme not found.');
  }
  const certLevel =
    programme.certificationLevel ||
    (programme.qualification === 'HND'
      ? 'HND'
      : programme.qualification === 'Basic' || programme.qualification === 'Certificate'
      ? 'Basic'
      : 'ND');

  if (!Array.isArray(state.progressionHistory)) {
    state.progressionHistory = [];
  }
  const historyList: any[] = state.progressionHistory;

  syncStudentCgpaFromPublished(state, student);
  const currentStage = resolveStudentCurrentStage(student);
  const currentStatus =
    student.progressionStatus ||
    (currentStage === 'GRADUATED' ? 'GRADUATED' : currentStage.startsWith('EXTENSION_') ? 'EXTENSION' : 'ACTIVE');

  if (currentStage === 'GRADUATED' || currentStatus === 'GRADUATED' || student.academicStatus === 'Graduated') {
    throw new Error('Student has already graduated. Duplicate graduation approval is not permitted.');
  }
  if (currentStatus === 'WITHDRAWN') {
    throw new Error('Withdrawn students cannot be approved for graduation.');
  }

  const eligibility = evaluateNdGraduationEligibility(state, studentId);
  if (currentStage === 'ND_I' || currentStage === 'HND_I') {
    throw new Error(`Student is currently in ${certLevel} I and must advance to ${certLevel} II before graduation approval.`);
  }
  if (!eligibility.configurationValid) {
    throw new Error(
      eligibility.blockedReason ||
        `Compulsory ${certLevel} curriculum requirements are not fully configured for this programme.`
    );
  }
  if (eligibility.unpublishedResultCount > 0 || eligibility.missingResultCount > 0) {
    throw new Error(
      `All compulsory results must be published before graduation approval (${eligibility.unpublishedResultCount} unpublished, ${eligibility.missingResultCount} missing).`
    );
  }
  if (eligibility.failedCourseCount > 0 || eligibility.outstandingCourseCount > 0 || !eligibility.eligible) {
    throw new Error(
      eligibility.blockedReason ||
        `Student has ${eligibility.outstandingCourseCount} outstanding compulsory course(s) and is not yet eligible for graduation.`
    );
  }

  const now = utcNowIso();
  const gradSession = resolveAuthoritativeGraduationSession(state, student, params.academicSession);
  const gradClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
  const cleanNotes = typeof params.notes === 'string' && params.notes.trim() ? params.notes.trim() : null;

  student.progressionStage = 'GRADUATED';
  student.progressionStatus = 'GRADUATED';
  student.academicStatus = 'Graduated';
  student.graduationClass = gradClass;
  student.graduationDate = now;
  student.graduationSession = gradSession;
  student.graduatingProgrammeId = student.programmeId;
  student.graduationQualification = programme.qualification;
  student.graduationApprovedBy = params.approvedBy;
  student.graduationApprovedById = params.approvedByUserId || null;
  student.graduationApprovalNotes = cleanNotes;
  student.progressionSession = gradSession;

  const existingEntries = historyList.filter((h) => h.studentId === studentId);
  const historyId = `prgh-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  const reasonText =
    cleanNotes ||
    `Approved by ${params.approvedBy} after passing all ${eligibility.requiredCourseCount} required ${certLevel} compulsory courses (${gradClass}, CGPA ${Number(student.cgpa || 0).toFixed(2)}).`;

  const historyEntry = {
    id: historyId,
    studentId,
    sequence: existingEntries.length + 1,
    fromStage: currentStage,
    toStage: 'GRADUATED',
    fromStatus: currentStatus,
    toStatus: 'GRADUATED',
    session: gradSession,
    extensionYear: Number(student.extensionYear || 0),
    decisionType: 'GRADUATION_APPROVED',
    decisionMethod: 'DEAN_APPROVAL',
    graduationClass: gradClass,
    reason: reasonText,
    notes: cleanNotes,
    decidedBy: params.approvedBy,
    approvedBy: params.approvedBy,
    date: now,
  };
  historyList.push(historyEntry);

  const updatedEligibility = evaluateNdGraduationEligibility(state, studentId);
  return {
    decision: {
      studentId,
      academicSession: gradSession,
      fromStage: currentStage,
      toStage: 'GRADUATED',
      fromStatus: currentStatus,
      toStatus: 'GRADUATED',
      extensionYear: Number(student.extensionYear || 0),
      decisionType: 'GRADUATION_APPROVED',
      decisionMethod: 'DEAN_APPROVAL',
      graduationClass: gradClass,
      graduationDate: now,
      approvedBy: params.approvedBy,
      reason: reasonText,
      outstandingCourseIds: [],
      historyId,
    },
    eligibility: updatedEligibility,
    student,
  };
}

export function reassessAndSyncNdGraduation(
  state: Record<string, any>,
  studentId: string,
  options: { actor?: string; trigger?: string; academicSession?: string; autoGraduateEligible?: boolean } = {}
) {
  const student = (state.students || []).find((s: any) => s.id === studentId);
  if (!student) {
    throw new Error('Student record not found.');
  }

  const programme = (state.programmes || []).find((p: any) => p.id === student.programmeId);
  if (!programme) {
    return {
      changed: false,
      transitioned: false,
      reverted: false,
      studentId,
      eligibility: evaluateNdGraduationEligibility(state, studentId),
    };
  }

  syncStudentCgpaFromPublished(state, student);
  let eligibility = evaluateNdGraduationEligibility(state, studentId);
  if (!Array.isArray(state.progressionHistory)) {
    state.progressionHistory = [];
  }
  const historyList: any[] = state.progressionHistory;
  const existingEntries = historyList.filter((h) => h.studentId === studentId);
  const currentStage = eligibility.currentStage;
  let changed = false;
  let transitioned = false;
  let reverted = false;

  // Sync metadata and handle dynamic reopening only when already GRADUATED,
  // unless autoGraduateEligible is explicitly requested.
  if (options.autoGraduateEligible === true && eligibility.eligible && currentStage !== 'GRADUATED') {
    const approved = approveStudentGraduation(state, studentId, {
      academicSession: options.academicSession,
      approvedBy: options.actor || 'Academic Graduation Engine',
    });
    changed = true;
    transitioned = true;
    eligibility = approved.eligibility;
  } else if (currentStage === 'GRADUATED') {
    const lastGradEntry = [...existingEntries]
      .reverse()
      .find((h) => h.toStage === 'GRADUATED');

    const isPolicyThirdClassOrMgmt =
      lastGradEntry?.decisionType === 'THIRD_CLASS_POLICY_GRADUATION' ||
      lastGradEntry?.decisionType === 'MANAGEMENT_APPROVED_PASS';

    if (
      lastGradEntry &&
      !isPolicyThirdClassOrMgmt &&
      (!eligibility.configurationValid || eligibility.outstandingCourseCount > 0 || !eligibility.eligible)
    ) {
      // Dynamic reassessment: a graduated student's compulsory course/score was reverted or invalidated
      const now = utcNowIso();
      const targetStage = Number(student.extensionYear || 0) > 0
        ? `EXTENSION_${Math.min(3, Number(student.extensionYear || 1))}`
        : 'ND_II';
      const targetStatus = targetStage.startsWith('EXTENSION_') ? 'EXTENSION' : 'ACTIVE';
      student.progressionStage = targetStage;
      student.progressionStatus = targetStatus;
      student.academicStatus = 'Good Standing';
      student.level = targetStage === 'ND_II' ? 'ND II' : `ND II (Ext. Year ${student.extensionYear || 1})`;
      delete student.graduationDate;
      delete student.graduationClass;

      historyList.push({
        id: `prgh-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        studentId,
        sequence: existingEntries.length + 1,
        fromStage: 'GRADUATED',
        toStage: targetStage,
        fromStatus: 'GRADUATED',
        toStatus: targetStatus,
        session: student.progressionSession || String(state.settings?.currentSession || '2025/2026'),
        extensionYear: Number(student.extensionYear || 0),
        decisionType: 'GRADUATION_REASSESSED_REOPENED',
        decisionMethod: 'AUTOMATIC',
        reason: `Graduation status reopened because ${eligibility.outstandingCourseCount} compulsory course requirement(s) are no longer cleared.`,
        decidedBy: options.actor || 'Academic Graduation Engine (Dynamic Reassessment)',
        trigger: options.trigger || 'DYNAMIC_REASSESSMENT',
        date: now,
      });

      changed = true;
      reverted = true;
      eligibility = evaluateNdGraduationEligibility(state, studentId);
    } else {
      if (!student.graduationDate) {
        student.graduationDate = lastGradEntry?.date || utcNowIso();
        changed = true;
      }
      if (!student.graduationSession) {
        student.graduationSession =
          lastGradEntry?.session || resolveAuthoritativeGraduationSession(state, student, options.academicSession);
        changed = true;
      }
      if (!student.graduatingProgrammeId) {
        student.graduatingProgrammeId = student.programmeId;
        changed = true;
      }
      if (!student.graduationQualification) {
        student.graduationQualification = programme.qualification;
        changed = true;
      }
      if (!student.graduationApprovedBy && (lastGradEntry?.approvedBy || lastGradEntry?.decidedBy)) {
        student.graduationApprovedBy = lastGradEntry.approvedBy || lastGradEntry.decidedBy;
        changed = true;
      }
      const computedClass = computeHonoursClassFromCgpa(Number(student.cgpa || 0));
      if (!student.graduationClass || (!isPolicyThirdClassOrMgmt && eligibility.outstandingCourseCount === 0 && student.graduationClass !== computedClass)) {
        student.graduationClass = computedClass;
        changed = true;
      }
      if (student.progressionStatus !== 'GRADUATED') {
        student.progressionStatus = 'GRADUATED';
        changed = true;
      }
      if (student.academicStatus !== 'Graduated') {
        student.academicStatus = 'Graduated';
        changed = true;
      }
      if (changed) {
        eligibility = evaluateNdGraduationEligibility(state, studentId);
      }
    }
  }

  return {
    changed,
    transitioned,
    reverted,
    studentId,
    eligibility,
  };
}

export function reassessAllNdStudentsGraduation(
  state: Record<string, any>,
  options: { actor?: string; trigger?: string; academicSession?: string; autoGraduateEligible?: boolean } = {}
) {
  let anyChanged = false;
  let transitionedCount = 0;
  let revertedCount = 0;

  for (const s of state.students || []) {
    const res = reassessAndSyncNdGraduation(state, s.id, options);
    if (res.changed) anyChanged = true;
    if (res.transitioned) transitionedCount += 1;
    if (res.reverted) revertedCount += 1;
  }

  return {
    changed: anyChanged,
    transitionedCount,
    revertedCount,
  };
}

// ==================== POSTGRES-BACKED CURRICULUM & PROGRESSION SERVICES ====================

function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function reqText(value: unknown, label: string, maxLen = 200): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} is required.`);
  }
  const val = value.trim();
  if (!val || val.length > maxLen) {
    throw new Error(`${label} is invalid.`);
  }
  return val;
}

function isoOrNull(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) {
    return val.toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return String(val);
}

function mapMappingSummary(row: Record<string, any>) {
  return {
    id: String(row.id),
    programmeId: String(row.programme_id),
    cohortSession: String(row.cohort_session),
    version: Number(row.version),
    status: String(row.status),
    preparedBy: String(row.prepared_by),
    isCurrent: Boolean(row.is_current),
    createdAt: isoOrNull(row.created_at),
    submittedAt: isoOrNull(row.submitted_at),
    approvedBy: row.approved_by ? String(row.approved_by) : null,
    approvedAt: isoOrNull(row.approved_at),
    rejectionReason: row.rejection_reason ? String(row.rejection_reason) : null,
    courseCount: Number(row.course_count || 0),
  };
}

export async function listCurriculumMappings(params: {
  programmeId?: string | null;
  programmeIds?: string[] | null;
  cohortSession?: string | null;
} = {}) {
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const values: any[] = [];
    const where: string[] = [];
    if (params.programmeId) {
      values.push(params.programmeId);
      where.push(`m.programme_id = $${values.length}`);
    } else if (params.programmeIds !== undefined && params.programmeIds !== null) {
      if (params.programmeIds.length === 0) return [];
      values.push(params.programmeIds);
      where.push(`m.programme_id = ANY($${values.length}::text[])`);
    }
    if (params.cohortSession) {
      values.push(params.cohortSession);
      where.push(`m.cohort_session = $${values.length}`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const res = await client.query(
      `
      SELECT m.*, COUNT(mc.id)::int AS course_count
        FROM academic_curriculum_mappings m
        LEFT JOIN academic_curriculum_mapping_courses mc ON mc.mapping_id = m.id
        ${whereSql}
       GROUP BY m.id
       ORDER BY m.programme_id, m.cohort_session, m.version DESC
      `,
      values
    );
    return res.rows.map(mapMappingSummary);
  } finally {
    client.release();
  }
}

export async function getCurriculumMapping(mappingIdInput: string) {
  const mappingId = reqText(mappingIdInput, 'Mapping ID');
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(
      `
      SELECT m.*, COUNT(mc.id)::int AS course_count
        FROM academic_curriculum_mappings m
        LEFT JOIN academic_curriculum_mapping_courses mc ON mc.mapping_id = m.id
       WHERE m.id = $1
       GROUP BY m.id
      `,
      [mappingId]
    );
    if (res.rows.length === 0) return null;
    const coursesRes = await client.query(
      `
      SELECT id, course_id AS "courseId",
             course_code_snapshot AS "courseCode",
             course_title_snapshot AS "courseTitle",
             stage_code_snapshot AS "stageCode",
             stage_label_snapshot AS "stageLabel",
             period_code_snapshot AS "periodCode",
             period_label_snapshot AS "periodLabel",
             classification_snapshot AS classification,
             course_level_snapshot AS level,
             semester_snapshot AS semester,
             credit_units_snapshot AS "creditUnits",
             is_compulsory_snapshot AS compulsory
        FROM academic_curriculum_mapping_courses
       WHERE mapping_id = $1
       ORDER BY stage_code_snapshot, period_code_snapshot, course_code_snapshot
      `,
      [mappingId]
    );
    const summary: Record<string, any> = mapMappingSummary(res.rows[0]);
    summary.courses = coursesRes.rows;
    return summary;
  } finally {
    client.release();
  }
}

export async function createCurriculumMapping(
  programmeIdInput: string,
  cohortSessionInput: string,
  preparedByInput: string
) {
  const programmeId = reqText(programmeIdInput, 'Programme ID');
  const cohortSession = reqText(cohortSessionInput, 'Cohort session');
  const preparedBy = reqText(preparedByInput, 'Preparer ID');

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${programmeId}:${cohortSession}`,
    ]);
    const verRes = await client.query(
      `
      SELECT COALESCE(MAX(version), 0)::int + 1 AS next_version
        FROM academic_curriculum_mappings
       WHERE programme_id = $1 AND cohort_session = $2
      `,
      [programmeId, cohortSession]
    );
    const nextVer = Number(verRes.rows[0].next_version);
    const mid = newId('curriculum');
    const insRes = await client.query(
      `
      INSERT INTO academic_curriculum_mappings
        (id, programme_id, cohort_session, version, status, prepared_by)
      VALUES ($1, $2, $3, $4, 'DRAFT', $5)
      RETURNING *
      `,
      [mid, programmeId, cohortSession, nextVer, preparedBy]
    );
    const row = { ...insRes.rows[0], course_count: 0 };
    await client.query('COMMIT');
    return mapMappingSummary(row);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function addCurriculumCourse(mappingIdInput: string, course: Record<string, any>) {
  const mappingId = reqText(mappingIdInput, 'Mapping ID');
  const courseId = reqText(course.courseId, 'Course ID');
  const stageCode = reqText(course.stageCode, 'Stage code');
  const stageLabel = reqText(course.stageLabel, 'Stage label');
  const periodCode = reqText(course.periodCode, 'Period code');
  const periodLabel = reqText(course.periodLabel, 'Period label');
  const classification = course.classification;
  if (classification !== 'COMPULSORY' && classification !== 'ELECTIVE' && classification !== 'OPTIONAL') {
    throw new Error('Course classification is invalid.');
  }
  const creditUnits = Number(course.creditUnits ?? -1);
  if (!Number.isFinite(creditUnits) || creditUnits < 0) {
    throw new Error('Course credit units are invalid.');
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const mRes = await client.query(
      'SELECT status FROM academic_curriculum_mappings WHERE id = $1 FOR UPDATE',
      [mappingId]
    );
    if (mRes.rows.length === 0) {
      throw new Error('Curriculum mapping not found.');
    }
    if (mRes.rows[0].status !== 'DRAFT') {
      throw new Error('Courses can only be changed while a mapping is in DRAFT status.');
    }
    const cid = newId('mapping-course');
    await client.query(
      `
      INSERT INTO academic_curriculum_mapping_courses
        (id, mapping_id, course_id, course_code_snapshot,
         course_title_snapshot, course_level_snapshot, semester_snapshot,
         credit_units_snapshot, is_compulsory_snapshot,
         stage_code_snapshot, stage_label_snapshot,
         period_code_snapshot, period_label_snapshot, classification_snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
      `,
      [
        cid,
        mappingId,
        courseId,
        course.courseCode,
        course.courseTitle,
        course.legacyLevel ?? null,
        course.legacySemester ?? null,
        creditUnits,
        classification === 'COMPULSORY',
        stageCode,
        stageLabel,
        periodCode,
        periodLabel,
        classification,
      ]
    );
    await client.query('COMMIT');
    return {
      id: cid,
      mappingId,
      courseId,
      stageCode,
      periodCode,
      classification,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function removeCurriculumCourse(mappingIdInput: string, courseIdInput: string) {
  const mappingId = reqText(mappingIdInput, 'Mapping ID');
  const courseId = reqText(courseIdInput, 'Course ID');
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const mRes = await client.query(
      'SELECT status FROM academic_curriculum_mappings WHERE id = $1 FOR UPDATE',
      [mappingId]
    );
    if (mRes.rows.length === 0) {
      throw new Error('Curriculum mapping not found.');
    }
    if (mRes.rows[0].status !== 'DRAFT') {
      throw new Error('Courses can only be changed while a mapping is in DRAFT status.');
    }
    const delRes = await client.query(
      'DELETE FROM academic_curriculum_mapping_courses WHERE mapping_id = $1 AND course_id = $2 RETURNING id',
      [mappingId, courseId]
    );
    if ((delRes.rowCount ?? delRes.rows.length) !== 1) {
      throw new Error('Course is not part of this curriculum mapping.');
    }
    await client.query('COMMIT');
    return { mappingId, courseId, removed: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function submitCurriculumMapping(mappingIdInput: string, actorIdInput: string) {
  const mappingId = reqText(mappingIdInput, 'Mapping ID');
  const actorId = reqText(actorIdInput, 'Actor ID');
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const mRes = await client.query(
      'SELECT status, prepared_by FROM academic_curriculum_mappings WHERE id = $1 FOR UPDATE',
      [mappingId]
    );
    if (mRes.rows.length === 0) {
      throw new Error('Curriculum mapping not found.');
    }
    const m = mRes.rows[0];
    if (m.status !== 'DRAFT') {
      throw new Error('Only a DRAFT mapping can be submitted.');
    }
    if (m.prepared_by !== actorId) {
      throw new Error('Only the mapping preparer may submit this draft.');
    }
    const cntRes = await client.query(
      `
      SELECT COUNT(*)::int AS count,
             COUNT(*) FILTER (WHERE is_compulsory_snapshot = TRUE)::int AS compulsory_count
        FROM academic_curriculum_mapping_courses WHERE mapping_id = $1
      `,
      [mappingId]
    );
    const counts = cntRes.rows[0];
    if (Number(counts.count) < 1 || Number(counts.compulsory_count) < 1) {
      throw new Error(
        'Add at least one course, including at least one compulsory course, before submitting the mapping.'
      );
    }
    await client.query(
      "UPDATE academic_curriculum_mappings SET status = 'SUBMITTED', submitted_at = NOW() WHERE id = $1",
      [mappingId]
    );
    await client.query(
      `
      INSERT INTO academic_curriculum_mapping_reviews
        (id, mapping_id, action, actor_user_id, reason)
      VALUES ($1, $2, 'SUBMITTED', $3, $4)
      `,
      [newId('mapping-review'), mappingId, actorId, 'Submitted for Registrar review']
    );
    await client.query('COMMIT');
    return { mappingId, status: 'SUBMITTED' };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function reviewCurriculumMapping(
  mappingIdInput: string,
  reviewerIdInput: string,
  decision: string,
  reasonInput?: string | null
) {
  const mappingId = reqText(mappingIdInput, 'Mapping ID');
  const reviewerId = reqText(reviewerIdInput, 'Reviewer ID');
  const reason = (reasonInput || '').trim() || null;
  if (decision !== 'APPROVE' && decision !== 'REJECT') {
    throw new Error('Review decision must be APPROVE or REJECT.');
  }
  if (decision === 'REJECT' && !reason) {
    throw new Error('A rejection reason is required.');
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `curriculum-review:${mappingId}`,
    ]);
    const mRes = await client.query(
      'SELECT * FROM academic_curriculum_mappings WHERE id = $1 FOR UPDATE',
      [mappingId]
    );
    if (mRes.rows.length === 0) {
      throw new Error('Curriculum mapping not found.');
    }
    const mapping = mRes.rows[0];
    if (mapping.status !== 'SUBMITTED') {
      throw new Error('Only a SUBMITTED mapping can be reviewed.');
    }
    if (mapping.prepared_by === reviewerId) {
      throw new Error('The preparer cannot review their own curriculum mapping.');
    }
    const cntRes = await client.query(
      `
      SELECT COUNT(*)::int AS count,
             COUNT(*) FILTER (WHERE is_compulsory_snapshot = TRUE)::int AS compulsory_count
        FROM academic_curriculum_mapping_courses WHERE mapping_id = $1
      `,
      [mappingId]
    );
    const counts = cntRes.rows[0];
    if (Number(counts.count) < 1 || Number(counts.compulsory_count) < 1) {
      throw new Error(
        'A curriculum mapping must contain at least one course, including at least one compulsory course.'
      );
    }

    if (decision === 'APPROVE') {
      const currRes = await client.query(
        `
        SELECT id FROM academic_curriculum_mappings
         WHERE programme_id = $1 AND cohort_session = $2 AND is_current = TRUE
         FOR UPDATE
        `,
        [mapping.programme_id, mapping.cohort_session]
      );
      const makeCurrent = currRes.rows.length === 0;
      await client.query(
        `
        UPDATE academic_curriculum_mappings
           SET status = 'APPROVED', approved_by = $1, approved_at = NOW(), is_current = $2
         WHERE id = $3
        `,
        [reviewerId, makeCurrent, mappingId]
      );
      await client.query(
        `
        INSERT INTO academic_curriculum_mapping_reviews (id, mapping_id, action, actor_user_id)
        VALUES ($1, $2, 'APPROVED', $3)
        `,
        [newId('mapping-review'), mappingId, reviewerId]
      );
      await client.query('COMMIT');
      return {
        mappingId,
        status: 'APPROVED',
        isCurrent: makeCurrent,
        activationPending: !makeCurrent,
        message: makeCurrent
          ? 'Curriculum mapping approved and set as current for this programme and cohort.'
          : 'Curriculum mapping approved. An existing current mapping remains active; student assignments must be transferred through the controlled cohort transition before this version can become current.',
      };
    }

    await client.query(
      "UPDATE academic_curriculum_mappings SET status = 'REJECTED', rejection_reason = $1 WHERE id = $2",
      [reason, mappingId]
    );
    await client.query(
      `
      INSERT INTO academic_curriculum_mapping_reviews (id, mapping_id, action, actor_user_id, reason)
      VALUES ($1, $2, 'REJECTED', $3, $4)
      `,
      [newId('mapping-review'), mappingId, reviewerId, reason]
    );
    await client.query('COMMIT');
    return { mappingId, status: 'REJECTED' };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function assignStudentCurriculum(params: {
  studentId: string;
  programmeId: string;
  cohortSession: string;
  assignedBy: string;
}) {
  const studentId = reqText(params.studentId, 'Student ID');
  const programmeId = reqText(params.programmeId, 'Programme ID');
  const cohortSession = reqText(params.cohortSession, 'Cohort session');
  const assignedBy = reqText(params.assignedBy, 'Assigner ID');
  const ledgerKey = `curriculum-assignment:${studentId}:${programmeId}:${cohortSession}`;

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `student-curriculum-assignment:${studentId}`,
    ]);
    const existingRes = await client.query(
      `
      SELECT a.id, a.programme_id, a.cohort_session, a.mapping_id,
             a.is_current, a.assigned_at, a.assigned_by
        FROM student_academic_curriculum_assignments a
       WHERE a.student_id = $1
       ORDER BY a.is_current DESC, a.assigned_at DESC
       LIMIT 1
       FOR UPDATE
      `,
      [studentId]
    );
    const existing = existingRes.rows[0];
    if (existing) {
      if (existing.programme_id !== programmeId || existing.cohort_session !== cohortSession) {
        throw new Error(
          'The student already has a curriculum assignment for a different programme or admission cohort. Registry review is required.'
        );
      }
      const reqCountRes = await client.query(
        'SELECT COUNT(*)::int AS count FROM student_academic_required_courses WHERE student_id = $1 AND is_required = TRUE',
        [studentId]
      );
      const reqCount = Number(reqCountRes.rows[0].count);
      if (reqCount < 1) {
        throw new Error(
          'An existing student assignment has no effective required-course snapshots. Registry review is required.'
        );
      }
      if (existing.is_current) {
        const ledgerRes = await client.query(
          `
          SELECT id, status, mapping_id
            FROM academic_curriculum_assignment_ledger
           WHERE student_id = $1 AND programme_id = $2 AND cohort_session = $3
           FOR UPDATE
          `,
          [studentId, programmeId, cohortSession]
        );
        const existingLedger = ledgerRes.rows[0];
        if (existingLedger) {
          if (existingLedger.status === 'REVIEW_REQUIRED' || existingLedger.status === 'FAILED') {
            await client.query(
              `
              UPDATE academic_curriculum_assignment_ledger
                 SET status = 'PENDING', mapping_id = NULL, attempt_count = attempt_count + 1,
                     last_attempt_at = NOW(), assigned_at = NULL, review_reason = NULL,
                     error_code = NULL, updated_at = NOW()
               WHERE id = $1
              `,
              [existingLedger.id]
            );
          }
          if (
            existingLedger.status !== 'ASSIGNED' ||
            existingLedger.mapping_id !== existing.mapping_id
          ) {
            await client.query(
              `
              UPDATE academic_curriculum_assignment_ledger
                 SET status = 'ASSIGNED', mapping_id = $1,
                     assigned_at = COALESCE(assigned_at, $2),
                     review_reason = NULL, error_code = NULL, updated_at = NOW()
               WHERE id = $3
              `,
              [existing.mapping_id, existing.assigned_at, existingLedger.id]
            );
          }
        } else {
          await client.query(
            `
            INSERT INTO academic_curriculum_assignment_ledger
              (id, student_id, programme_id, cohort_session, idempotency_key,
               status, mapping_id, attempt_count, last_attempt_at, assigned_at)
            VALUES ($1, $2, $3, $4, $5, 'ASSIGNED', $6, 1, NOW(), $7)
            `,
            [
              newId('assignment-ledger'),
              studentId,
              programmeId,
              cohortSession,
              ledgerKey,
              existing.mapping_id,
              existing.assigned_at,
            ]
          );
        }
      }
      await client.query('COMMIT');
      return {
        status: 'ALREADY_ASSIGNED',
        assignmentId: String(existing.id),
        mappingId: String(existing.mapping_id),
        programmeId,
        cohortSession,
        isCurrent: Boolean(existing.is_current),
        requiredCourseCount: reqCount,
      };
    }

    const ledgerRes = await client.query(
      `
      SELECT id, status FROM academic_curriculum_assignment_ledger
       WHERE student_id = $1 AND programme_id = $2 AND cohort_session = $3
       FOR UPDATE
      `,
      [studentId, programmeId, cohortSession]
    );
    const ledger = ledgerRes.rows[0];

    const mappingRes = await client.query(
      `
      SELECT id FROM academic_curriculum_mappings
       WHERE programme_id = $1 AND cohort_session = $2
         AND status = 'APPROVED' AND is_current = TRUE
       ORDER BY version DESC LIMIT 1 FOR SHARE
      `,
      [programmeId, cohortSession]
    );
    const mappingRow = mappingRes.rows[0];
    if (!mappingRow) {
      const reviewReason =
        'No current approved curriculum mapping exists for this programme and admission cohort.';
      if (ledger && ledger.status === 'ASSIGNED') {
        throw new Error(
          'The assignment ledger indicates completion but no student assignment exists. Registry review is required.'
        );
      }
      if (ledger) {
        if (ledger.status === 'FAILED') {
          await client.query(
            `
            UPDATE academic_curriculum_assignment_ledger
               SET status = 'PENDING', mapping_id = NULL, attempt_count = attempt_count + 1,
                   last_attempt_at = NOW(), assigned_at = NULL, review_reason = NULL,
                   error_code = NULL, updated_at = NOW()
             WHERE id = $1
            `,
            [ledger.id]
          );
        }
        await client.query(
          `
          UPDATE academic_curriculum_assignment_ledger
             SET status = 'REVIEW_REQUIRED', mapping_id = NULL,
                 attempt_count = attempt_count + CASE WHEN $1 THEN 0 ELSE 1 END,
                 last_attempt_at = NOW(), assigned_at = NULL,
                 review_reason = $2, error_code = NULL, updated_at = NOW()
           WHERE id = $3
          `,
          [ledger.status === 'FAILED', reviewReason, ledger.id]
        );
      } else {
        await client.query(
          `
          INSERT INTO academic_curriculum_assignment_ledger
            (id, student_id, programme_id, cohort_session, idempotency_key,
             status, attempt_count, last_attempt_at, review_reason)
          VALUES ($1, $2, $3, $4, $5, 'REVIEW_REQUIRED', 1, NOW(), $6)
          `,
          [
            newId('assignment-ledger'),
            studentId,
            programmeId,
            cohortSession,
            ledgerKey,
            reviewReason,
          ]
        );
      }
      await client.query('COMMIT');
      return {
        status: 'REVIEW_REQUIRED',
        programmeId,
        cohortSession,
        message: reviewReason,
      };
    }

    const mappingId = String(mappingRow.id);
    const mcRes = await client.query(
      `
      SELECT id, course_id, course_code_snapshot, course_title_snapshot,
             course_level_snapshot, semester_snapshot, credit_units_snapshot,
             stage_code_snapshot, stage_label_snapshot,
             period_code_snapshot, period_label_snapshot, classification_snapshot
        FROM academic_curriculum_mapping_courses
       WHERE mapping_id = $1 AND classification_snapshot = 'COMPULSORY'
       ORDER BY stage_code_snapshot, period_code_snapshot, course_code_snapshot
      `,
      [mappingId]
    );
    const mappingCourses = mcRes.rows;
    if (mappingCourses.length === 0) {
      throw new Error(
        'The current approved mapping has no compulsory course snapshots. Registry review is required.'
      );
    }

    const assignmentId = newId('student-curriculum-assignment');
    await client.query(
      `
      INSERT INTO student_academic_curriculum_assignments
        (id, student_id, programme_id, cohort_session, mapping_id, is_current, assigned_by)
      VALUES ($1, $2, $3, $4, $5, TRUE, $6)
      `,
      [assignmentId, studentId, programmeId, cohortSession, mappingId, assignedBy]
    );
    for (const c of mappingCourses) {
      await client.query(
        `
        INSERT INTO student_academic_required_courses
          (id, student_id, programme_id, cohort_session, course_id,
           course_code_snapshot, course_title_snapshot, course_level_snapshot,
           semester_snapshot, credit_units_snapshot, is_required, mapping_course_id,
           stage_code_snapshot, stage_label_snapshot,
           period_code_snapshot, period_label_snapshot, classification_snapshot)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,$11,$12,$13,$14,$15,$16)
        `,
        [
          newId('student-required-course'),
          studentId,
          programmeId,
          cohortSession,
          c.course_id,
          c.course_code_snapshot,
          c.course_title_snapshot,
          c.course_level_snapshot,
          c.semester_snapshot,
          c.credit_units_snapshot,
          c.id,
          c.stage_code_snapshot,
          c.stage_label_snapshot,
          c.period_code_snapshot,
          c.period_label_snapshot,
          c.classification_snapshot,
        ]
      );
    }

    if (ledger) {
      const retrying = ledger.status === 'REVIEW_REQUIRED' || ledger.status === 'FAILED';
      if (retrying) {
        await client.query(
          `
          UPDATE academic_curriculum_assignment_ledger
             SET status = 'PENDING', mapping_id = NULL, attempt_count = attempt_count + 1,
                 last_attempt_at = NOW(), assigned_at = NULL, review_reason = NULL,
                 error_code = NULL, updated_at = NOW()
           WHERE id = $1
          `,
          [ledger.id]
        );
      }
      await client.query(
        `
        UPDATE academic_curriculum_assignment_ledger
           SET status = 'ASSIGNED', mapping_id = $1,
               attempt_count = attempt_count + CASE WHEN $2 THEN 0 ELSE 1 END,
               last_attempt_at = NOW(), assigned_at = NOW(),
               review_reason = NULL, error_code = NULL, updated_at = NOW()
         WHERE id = $3
        `,
        [mappingId, retrying, ledger.id]
      );
    } else {
      await client.query(
        `
        INSERT INTO academic_curriculum_assignment_ledger
          (id, student_id, programme_id, cohort_session, idempotency_key,
           status, mapping_id, attempt_count, last_attempt_at, assigned_at)
        VALUES ($1, $2, $3, $4, $5, 'ASSIGNED', $6, 1, NOW(), NOW())
        `,
        [
          newId('assignment-ledger'),
          studentId,
          programmeId,
          cohortSession,
          ledgerKey,
          mappingId,
        ]
      );
    }
    await client.query('COMMIT');
    return {
      status: 'ASSIGNED',
      assignmentId,
      mappingId,
      programmeId,
      cohortSession,
      isCurrent: true,
      requiredCourseCount: mappingCourses.length,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function getStudentCurriculumAssignment(studentIdInput: string) {
  const studentId = reqText(studentIdInput, 'Student ID');
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const aRes = await client.query(
      `
      SELECT a.id, a.student_id, a.programme_id, a.cohort_session,
             a.mapping_id, a.is_current, a.assigned_by, a.assigned_at,
             m.version AS mapping_version, m.status AS mapping_status
        FROM student_academic_curriculum_assignments a
        JOIN academic_curriculum_mappings m ON m.id = a.mapping_id
       WHERE a.student_id = $1
       ORDER BY a.is_current DESC, a.assigned_at DESC
       LIMIT 1
      `,
      [studentId]
    );
    const ledgerRes = await client.query(
      `
      SELECT status, attempt_count, last_attempt_at, review_reason, assigned_at
        FROM academic_curriculum_assignment_ledger
       WHERE student_id = $1
       ORDER BY updated_at DESC
       LIMIT 1
      `,
      [studentId]
    );
    const assignment = aRes.rows[0] || null;
    const ledger = ledgerRes.rows[0] || null;
    if (!assignment) {
      return { assignment: null, courses: [], ledger };
    }
    const coursesRes = await client.query(
      `
      SELECT id, course_id AS "courseId",
             course_code_snapshot AS "courseCode",
             course_title_snapshot AS "courseTitle",
             stage_code_snapshot AS "stageCode",
             stage_label_snapshot AS "stageLabel",
             period_code_snapshot AS "periodCode",
             period_label_snapshot AS "periodLabel",
             classification_snapshot AS classification,
             course_level_snapshot AS level,
             semester_snapshot AS semester,
             credit_units_snapshot AS "creditUnits",
             is_required AS "isRequired"
        FROM student_academic_required_courses
       WHERE student_id = $1
       ORDER BY stage_code_snapshot NULLS LAST, period_code_snapshot NULLS LAST, course_code_snapshot
      `,
      [studentId]
    );
    return {
      assignment,
      courses: coursesRes.rows,
      ledger,
    };
  } finally {
    client.release();
  }
}

export async function listStudentCurriculumExceptions(studentIdInput: string) {
  const studentId = reqText(studentIdInput, 'Student ID', 200);
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(
      `
      SELECT id, student_id AS "studentId", mapping_id AS "mappingId",
             action, course_id AS "courseId", course_code_snapshot AS "courseCode",
             course_title_snapshot AS "courseTitle", course_level_snapshot AS level,
             semester_snapshot AS semester, credit_units_snapshot AS "creditUnits",
             reason, status, submitted_by AS "submittedBy", submitted_at AS "submittedAt",
             reviewed_by AS "reviewedBy", reviewed_at AS "reviewedAt",
             review_reason AS "reviewReason"
        FROM academic_student_curriculum_exceptions
       WHERE student_id = $1
       ORDER BY submitted_at DESC
      `,
      [studentId]
    );
    return res.rows;
  } finally {
    client.release();
  }
}

export async function submitStudentCurriculumException(params: {
  studentId: string;
  courseId: string;
  action: string;
  courseCode: string;
  courseTitle: string;
  level: string;
  semester: string;
  creditUnits: number;
  submittedBy: string;
  reason: string;
}) {
  const studentId = reqText(params.studentId, 'Student ID', 200);
  const courseId = reqText(params.courseId, 'Course ID', 200);
  const submittedBy = reqText(params.submittedBy, 'Submitter ID', 200);
  const reason = reqText(params.reason, 'Exception reason', 500);
  const courseCode = reqText(params.courseCode, 'Course code', 80);
  const courseTitle = reqText(params.courseTitle, 'Course title', 250);
  const level = reqText(params.level, 'Course level', 20);
  const semester = reqText(params.semester, 'Semester', 30);
  const action = params.action;
  if (action !== 'ADD_COURSE' && action !== 'EXCLUDE_COURSE') {
    throw new Error('Exception action must be ADD_COURSE or EXCLUDE_COURSE.');
  }
  if (level !== 'ND I' && level !== 'ND II') {
    throw new Error('Only ND I and ND II courses can be used for curriculum exceptions.');
  }
  if (semester !== 'First Semester' && semester !== 'Second Semester') {
    throw new Error('Course semester is invalid.');
  }
  if (!Number.isInteger(params.creditUnits) || params.creditUnits <= 0) {
    throw new Error('Course credit units are invalid.');
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `student-curriculum-exception:${studentId}`,
    ]);
    const currRes = await client.query(
      `
      SELECT a.mapping_id, a.programme_id, a.cohort_session
        FROM student_academic_curriculum_assignments a
        JOIN academic_curriculum_mappings m ON m.id = a.mapping_id
       WHERE a.student_id = $1 AND a.is_current = TRUE
         AND m.status = 'APPROVED' AND m.is_current = TRUE
       FOR UPDATE OF a
      `,
      [studentId]
    );
    if (currRes.rows.length === 0) {
      throw new Error(
        'The student must have a current approved curriculum assignment before submitting an exception.'
      );
    }
    const current = currRes.rows[0];

    const mapRes = await client.query(
      `
      SELECT id, course_code_snapshot, course_title_snapshot,
             course_level_snapshot, semester_snapshot, credit_units_snapshot
        FROM academic_curriculum_mapping_courses
       WHERE mapping_id = $1 AND course_id = $2
      `,
      [current.mapping_id, courseId]
    );
    const mapped = mapRes.rows[0];

    if (action === 'EXCLUDE_COURSE') {
      if (!mapped) {
        throw new Error(
          'EXCLUDE_COURSE must reference a compulsory course in the student current curriculum mapping.'
        );
      }
      if (
        mapped.course_code_snapshot !== courseCode ||
        mapped.course_title_snapshot !== courseTitle ||
        mapped.course_level_snapshot !== level ||
        mapped.semester_snapshot !== semester ||
        Number(mapped.credit_units_snapshot) !== params.creditUnits
      ) {
        throw new Error('Course details do not match the assigned curriculum snapshot.');
      }
      const reqRes = await client.query(
        'SELECT id, is_required FROM student_academic_required_courses WHERE student_id = $1 AND course_id = $2 FOR UPDATE',
        [studentId, courseId]
      );
      if (reqRes.rows.length === 0 || !reqRes.rows[0].is_required) {
        throw new Error('The mapped course is not currently an effective requirement for this student.');
      }
    } else {
      if (mapped) {
        throw new Error('ADD_COURSE must be a course not already included in the assigned curriculum.');
      }
      const dupRes = await client.query(
        'SELECT 1 FROM student_academic_required_courses WHERE student_id = $1 AND course_id = $2',
        [studentId, courseId]
      );
      if (dupRes.rows.length > 0) {
        throw new Error('This course already exists in the student requirement snapshot.');
      }
    }

    const exceptionId = newId('student-curriculum-exception');
    await client.query(
      `
      INSERT INTO academic_student_curriculum_exceptions
        (id, student_id, mapping_id, action, course_id, course_code_snapshot,
         course_title_snapshot, course_level_snapshot, semester_snapshot,
         credit_units_snapshot, is_compulsory_snapshot, reason, status, submitted_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,$11,'SUBMITTED',$12)
      `,
      [
        exceptionId,
        studentId,
        current.mapping_id,
        action,
        courseId,
        courseCode,
        courseTitle,
        level,
        semester,
        params.creditUnits,
        reason,
        submittedBy,
      ]
    );
    await client.query(
      `
      INSERT INTO academic_student_curriculum_exception_reviews
        (id, exception_id, action, actor_user_id, reason)
      VALUES ($1,$2,'SUBMITTED',$3,$4)
      `,
      [newId('exception-review'), exceptionId, submittedBy, reason]
    );
    await client.query('COMMIT');
    return {
      id: exceptionId,
      studentId,
      mappingId: String(current.mapping_id),
      action,
      courseId,
      status: 'SUBMITTED',
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function reviewStudentCurriculumException(
  exceptionIdInput: string,
  reviewerIdInput: string,
  decision: string,
  reviewReasonInput?: string | null
) {
  const exceptionId = reqText(exceptionIdInput, 'Exception ID', 200);
  const reviewerId = reqText(reviewerIdInput, 'Reviewer ID', 200);
  if (decision !== 'APPROVE' && decision !== 'REJECT') {
    throw new Error('Decision must be APPROVE or REJECT.');
  }
  const reviewReason = (reviewReasonInput || '').trim() || null;
  if (decision === 'REJECT' && !reviewReason) {
    throw new Error('A reason is required when rejecting an exception.');
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `student-curriculum-exception-review:${exceptionId}`,
    ]);
    const exRes = await client.query(
      'SELECT * FROM academic_student_curriculum_exceptions WHERE id = $1 FOR UPDATE',
      [exceptionId]
    );
    if (exRes.rows.length === 0) {
      throw new Error('Curriculum exception not found.');
    }
    const exception = exRes.rows[0];
    if (exception.status !== 'SUBMITTED') {
      throw new Error('Only a SUBMITTED exception can be reviewed.');
    }
    if (exception.submitted_by === reviewerId) {
      throw new Error('The submitter cannot review their own curriculum exception.');
    }

    const nextStatus = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    await client.query(
      `
      UPDATE academic_student_curriculum_exceptions
         SET status = $1, reviewed_by = $2, reviewed_at = NOW(), review_reason = $3
       WHERE id = $4
      `,
      [nextStatus, reviewerId, reviewReason, exceptionId]
    );
    await client.query(
      `
      INSERT INTO academic_student_curriculum_exception_reviews
        (id, exception_id, action, actor_user_id, reason)
      VALUES ($1,$2,$3,$4,$5)
      `,
      [newId('exception-review'), exceptionId, nextStatus, reviewerId, reviewReason]
    );

    if (decision === 'APPROVE' && exception.action === 'ADD_COURSE') {
      const aRes = await client.query(
        `
        SELECT programme_id, cohort_session
          FROM student_academic_curriculum_assignments
         WHERE student_id = $1 AND mapping_id = $2 AND is_current = TRUE
         FOR UPDATE
        `,
        [exception.student_id, exception.mapping_id]
      );
      if (aRes.rows.length === 0) {
        throw new Error(
          'The student curriculum assignment is no longer current; Registry review is required.'
        );
      }
      const assignment = aRes.rows[0];
      await client.query(
        `
        INSERT INTO student_academic_required_courses
          (id, student_id, programme_id, cohort_session, course_id,
           course_code_snapshot, course_title_snapshot, course_level_snapshot,
           semester_snapshot, credit_units_snapshot, is_required, exception_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,$11)
        `,
        [
          newId('student-required-course'),
          exception.student_id,
          assignment.programme_id,
          assignment.cohort_session,
          exception.course_id,
          exception.course_code_snapshot,
          exception.course_title_snapshot,
          exception.course_level_snapshot,
          exception.semester_snapshot,
          exception.credit_units_snapshot,
          exceptionId,
        ]
      );
    }

    if (decision === 'APPROVE' && exception.action === 'EXCLUDE_COURSE') {
      const updRes = await client.query(
        `
        UPDATE student_academic_required_courses
           SET is_required = FALSE, exception_id = $1
         WHERE student_id = $2 AND course_id = $3
           AND mapping_course_id IS NOT NULL AND is_required = TRUE
         RETURNING id
        `,
        [exceptionId, exception.student_id, exception.course_id]
      );
      if ((updRes.rowCount ?? updRes.rows.length) !== 1) {
        throw new Error(
          'The mapped required course could not be excluded; Registry review is required.'
        );
      }
    }

    await client.query('COMMIT');
    return {
      exceptionId,
      status: nextStatus,
      action: exception.action,
      studentId: String(exception.student_id),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function initializeStudentProgressionPg(params: {
  studentId: string;
  programmeId: string;
  academicSession: string;
  decidedBy: string;
}) {
  const studentId = reqText(params.studentId, 'Student ID');
  const programmeId = reqText(params.programmeId, 'Programme ID');
  const academicSession = reqText(params.academicSession, 'Academic session');
  const decidedBy = reqText(params.decidedBy, 'Decision maker');

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `progression:${studentId}`,
    ]);
    const exRes = await client.query(
      'SELECT programme_id, current_stage, progression_status, current_session, extension_year FROM student_academic_progression WHERE student_id = $1 FOR UPDATE',
      [studentId]
    );
    if (exRes.rows.length > 0) {
      const existing = exRes.rows[0];
      if (existing.programme_id !== programmeId) {
        throw new Error('The existing progression programme does not match the student programme.');
      }
      await client.query('COMMIT');
      return { created: false, progression: existing };
    }

    const aRes = await client.query(
      `
      SELECT a.programme_id, COUNT(r.id)::int AS required_count
        FROM student_academic_curriculum_assignments a
        LEFT JOIN student_academic_required_courses r
          ON r.student_id = a.student_id AND r.is_required = TRUE
       WHERE a.student_id = $1 AND a.is_current = TRUE
       GROUP BY a.programme_id
      `,
      [studentId]
    );
    if (aRes.rows.length === 0) {
      throw new Error(
        'A current approved curriculum assignment is required before progression can be initialized.'
      );
    }
    const assignment = aRes.rows[0];
    if (assignment.programme_id !== programmeId) {
      throw new Error('The curriculum assignment programme does not match the student programme.');
    }
    if (Number(assignment.required_count) < 1) {
      throw new Error('The student has no effective required-course snapshots.');
    }

    const progressionId = newId('progression');
    const historyId = newId('progression-history');
    await client.query(
      `
      INSERT INTO student_academic_progression
        (id, student_id, programme_id, current_stage, progression_status, current_session, extension_year)
      VALUES ($1, $2, $3, 'ND_I', 'ACTIVE', $4, 0)
      `,
      [progressionId, studentId, programmeId, academicSession]
    );
    await client.query(
      `
      INSERT INTO academic_progression_history
        (id, student_id, programme_id, from_stage, to_stage, from_status, to_status,
         academic_session, extension_year, decision_type, outstanding_course_ids,
         missing_result_course_ids, reason, decided_by, idempotency_key)
      VALUES ($1, $2, $3, NULL, 'ND_I', NULL, 'ACTIVE', $4, 0, 'INITIAL_RECORD',
              '[]'::jsonb, '[]'::jsonb, 'Initial ND academic progression record',
              $5, $6)
      `,
      [
        historyId,
        studentId,
        programmeId,
        academicSession,
        decidedBy,
        `progression-initial:${studentId}`,
      ]
    );
    await client.query('COMMIT');
    return {
      created: true,
      progression: {
        id: progressionId,
        student_id: studentId,
        programme_id: programmeId,
        current_stage: 'ND_I',
        progression_status: 'ACTIVE',
        current_session: academicSession,
        extension_year: 0,
      },
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function getAcademicResultSourceFreshness() {
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(`
      SELECT source_name, last_successful_sync_at, source_watermark,
             is_complete, failure_reason
        FROM academic_result_source_sync
       WHERE id = 'primary'
    `);
    if (res.rows.length === 0) {
      throw new Error('Academic result source freshness has not been initialized.');
    }
    const row = res.rows[0];
    let lastSync = row.last_successful_sync_at;
    let fresh = false;
    let lastSyncIso: string | null = null;
    if (lastSync !== null && lastSync !== undefined) {
      const dateObj = lastSync instanceof Date ? lastSync : new Date(String(lastSync));
      lastSyncIso = dateObj.toISOString().replace(/\.\d{3}Z$/, 'Z');
      const ageSeconds = (Date.now() - dateObj.getTime()) / 1000;
      fresh = ageSeconds <= MAX_SOURCE_AGE_SECONDS;
    }
    const isComplete = Boolean(row.is_complete);
    return {
      sourceName: String(row.source_name),
      lastSuccessfulSyncAt: lastSyncIso,
      sourceWatermark: row.source_watermark ? String(row.source_watermark) : null,
      isComplete,
      isFresh: isComplete && fresh,
      failureReason: row.failure_reason ? String(row.failure_reason) : null,
    };
  } finally {
    client.release();
  }
}

export async function listAuthoritativePublishedAcademicResults(params: {
  studentId?: string | null;
  courseId?: string | null;
  academicSession?: string | null;
  semester?: string | null;
} = {}) {
  const freshness = await getAcademicResultSourceFreshness();
  if (!freshness.isFresh || !freshness.sourceWatermark) {
    throw new Error('AUTHORITATIVE_RESULT_SOURCE_UNAVAILABLE');
  }

  const conditions: string[] = [];
  const values: any[] = [];
  if (params.studentId) {
    values.push(reqText(params.studentId, 'Student ID'));
    conditions.push(`student_id = $${values.length}`);
  }
  if (params.courseId) {
    values.push(reqText(params.courseId, 'Course ID'));
    conditions.push(`course_id = $${values.length}`);
  }
  if (params.academicSession) {
    values.push(reqText(params.academicSession, 'Academic session', 40));
    conditions.push(`academic_session = $${values.length}`);
  }
  if (params.semester) {
    if (params.semester !== 'First Semester' && params.semester !== 'Second Semester') {
      throw new Error('Semester is invalid.');
    }
    values.push(params.semester);
    conditions.push(`semester = $${values.length}`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(
      `
      SELECT result_attempt_id, legacy_result_id, student_id, course_id,
             academic_session, semester, attempt_number, ca_score,
             exam_score, total_score, grade, grade_point, published_at
        FROM academic_authoritative_published_results
        ${whereSql}
       ORDER BY student_id, course_id, academic_session, semester, attempt_number
      `,
      values
    );
    return { freshness, results: res.rows };
  } finally {
    client.release();
  }
}

export async function listAcademicResultAttempts(params: {
  studentId?: string | null;
  courseId?: string | null;
  academicSession?: string | null;
  semester?: string | null;
} = {}) {
  const conditions: string[] = [];
  const values: any[] = [];
  if (params.studentId) {
    values.push(reqText(params.studentId, 'Student ID'));
    conditions.push(`a.student_id = $${values.length}`);
  }
  if (params.courseId) {
    values.push(reqText(params.courseId, 'Course ID'));
    conditions.push(`a.course_id = $${values.length}`);
  }
  if (params.academicSession) {
    values.push(reqText(params.academicSession, 'Academic session', 40));
    conditions.push(`a.academic_session = $${values.length}`);
  }
  if (params.semester) {
    if (params.semester !== 'First Semester' && params.semester !== 'Second Semester') {
      throw new Error('Semester is invalid.');
    }
    values.push(params.semester);
    conditions.push(`a.semester = $${values.length}`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(
      `
      SELECT a.id AS result_attempt_id, a.legacy_result_id, a.student_id,
             a.course_id, a.academic_session, a.semester, a.attempt_number,
             a.ca_score, a.exam_score, a.total_score, a.grade, a.grade_point,
             a.entered_by, a.created_at, latest.event_type AS latest_event_type,
             latest.actor_user_id AS latest_event_actor_user_id,
             latest.reason AS latest_event_reason, latest.created_at AS latest_event_at
        FROM academic_result_attempts a
        LEFT JOIN LATERAL (
          SELECT e.event_type, e.actor_user_id, e.reason, e.created_at
            FROM academic_result_events e
           WHERE e.result_attempt_id = a.id
           ORDER BY e.event_sequence DESC LIMIT 1
        ) latest ON TRUE
        ${whereSql}
       ORDER BY a.student_id, a.course_id, a.academic_session, a.semester, a.attempt_number
      `,
      values
    );
    return res.rows;
  } finally {
    client.release();
  }
}

export async function appendAcademicResultEvent(params: {
  resultAttemptId: string;
  eventType: string;
  actorUserId: string;
  idempotencyKey: string;
  reason?: string | null;
}) {
  const resultAttemptId = reqText(params.resultAttemptId, 'Result attempt ID');
  const actorUserId = reqText(params.actorUserId, 'Actor ID');
  const idempotencyKey = reqText(params.idempotencyKey, 'Idempotency key', 200);
  const cleanReason = (params.reason || '').trim() || null;
  const allowedEvents = new Set([
    'SUBMITTED',
    'VERIFIED',
    'APPROVED',
    'PUBLISHED',
    'INVALIDATED',
    'CANCELLED',
  ]);
  if (!allowedEvents.has(params.eventType)) {
    throw new Error('Academic result event type is invalid.');
  }
  if ((params.eventType === 'INVALIDATED' || params.eventType === 'CANCELLED') && !cleanReason) {
    throw new Error('A reason is required to invalidate or cancel a published result.');
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      `
      SELECT id, result_attempt_id, event_type, actor_user_id, reason, created_at
        FROM academic_result_events
       WHERE idempotency_key = $1
      `,
      [idempotencyKey]
    );
    if (existingRes.rows.length > 0) {
      const existing = existingRes.rows[0];
      if (
        existing.result_attempt_id !== resultAttemptId ||
        existing.event_type !== params.eventType ||
        existing.actor_user_id !== actorUserId ||
        (existing.reason || null) !== cleanReason
      ) {
        throw new Error('Idempotency key was already used for a different result event.');
      }
      await client.query('COMMIT');
      return { created: false, event: existing };
    }

    const attRes = await client.query(
      'SELECT id FROM academic_result_attempts WHERE id = $1 FOR UPDATE',
      [resultAttemptId]
    );
    if (attRes.rows.length === 0) {
      throw new Error('Academic result attempt not found.');
    }

    const insRes = await client.query(
      `
      INSERT INTO academic_result_events
        (id, result_attempt_id, event_type, actor_user_id, reason, idempotency_key)
      VALUES ($1,$2,$3,$4,$5,$6)
      RETURNING id, result_attempt_id, event_type, actor_user_id, reason, created_at
      `,
      [
        newId('result-event'),
        resultAttemptId,
        params.eventType,
        actorUserId,
        cleanReason,
        idempotencyKey,
      ]
    );
    await client.query('COMMIT');
    return { created: true, event: insRes.rows[0] };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function approveExtensionYearThreeManagementPass(params: {
  studentId: string;
  academicSession: string;
  approverUserId: string;
  reason: string;
  outstandingCourseIds: string[];
  missingResultCourseIds: string[];
}) {
  const studentId = reqText(params.studentId, 'Student ID');
  const academicSession = reqText(params.academicSession, 'Academic session');
  const approverUserId = reqText(params.approverUserId, 'Approver ID');
  const reason = reqText(params.reason, 'Management-pass reason');
  const outstanding = Array.from(
    new Set(params.outstandingCourseIds.map((c) => reqText(c, 'Outstanding course ID')))
  );
  const missing = Array.from(
    new Set(params.missingResultCourseIds.map((c) => reqText(c, 'Missing-result course ID')))
  );

  if (outstanding.length === 0) {
    throw new Error('Management pass is available only when required courses remain outstanding.');
  }
  if (missing.some((c) => !outstanding.includes(c))) {
    throw new Error('Missing-result courses must also be listed as outstanding.');
  }

  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `progression:${studentId}`,
    ]);
    const pRes = await client.query(
      'SELECT * FROM student_academic_progression WHERE student_id = $1 FOR UPDATE',
      [studentId]
    );
    if (pRes.rows.length === 0) {
      throw new Error('Student progression record not found.');
    }
    const current = pRes.rows[0];
    if (
      current.current_stage !== 'EXTENSION_3' ||
      current.progression_status !== 'EXTENSION' ||
      Number(current.extension_year) !== 3
    ) {
      throw new Error('Management pass is available only to students currently in Extension Year 3.');
    }

    const reqRes = await client.query(
      'SELECT course_id, programme_id FROM student_academic_required_courses WHERE student_id = $1 AND is_required = TRUE',
      [studentId]
    );
    if (reqRes.rows.length === 0) {
      throw new Error('No effective required-course snapshots exist for this student.');
    }
    const reqIds = new Set(reqRes.rows.map((r: any) => String(r.course_id)));
    if (reqRes.rows.some((r: any) => r.programme_id !== current.programme_id)) {
      throw new Error('The progression programme does not match the student required-course snapshots.');
    }
    if (outstanding.some((c) => !reqIds.has(c))) {
      throw new Error('An outstanding course does not belong to the student required-course snapshots.');
    }

    const historyId = newId('progression-history');
    const key = `management-pass:${studentId}`;
    await client.query(
      `
      INSERT INTO academic_progression_history
        (id, student_id, programme_id, from_stage, to_stage, from_status, to_status,
         academic_session, extension_year, decision_type, outstanding_course_ids,
         missing_result_course_ids, reason, decided_by, approved_by, idempotency_key)
      VALUES ($1,$2,$3,'EXTENSION_3','GRADUATED','EXTENSION','GRADUATED',
              $4,3,'MANAGEMENT_APPROVED_PASS',$5::jsonb,$6::jsonb,$7,$8,$9,$10)
      `,
      [
        historyId,
        studentId,
        current.programme_id,
        academicSession,
        JSON.stringify(outstanding),
        JSON.stringify(missing),
        reason,
        approverUserId,
        approverUserId,
        key,
      ]
    );
    await client.query(
      `
      UPDATE student_academic_progression
         SET current_stage = 'GRADUATED', progression_status = 'GRADUATED',
             current_session = $1, updated_at = NOW()
       WHERE student_id = $2
      `,
      [academicSession, studentId]
    );
    await client.query(
      `
      INSERT INTO academic_management_pass_approvals
        (id, student_id, extension_year, approved_by, approval_reason, history_id)
      VALUES ($1,$2,3,$3,$4,$5)
      `,
      [newId('management-pass-approval'), studentId, approverUserId, reason, historyId]
    );
    await client.query('COMMIT');
    return {
      studentId,
      status: 'GRADUATED',
      decisionType: 'MANAGEMENT_APPROVED_PASS',
      historyId,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function getRequiredCourseIdsForStudentPg(studentId: string): Promise<string[]> {
  const client = await getPgClient();
  if (!client) throw new Error('PostgreSQL is not configured.');
  try {
    const res = await client.query(
      'SELECT course_id FROM student_academic_required_courses WHERE student_id = $1 AND is_required = TRUE',
      [studentId]
    );
    return res.rows.map((r: any) => String(r.course_id));
  } finally {
    client.release();
  }
}

