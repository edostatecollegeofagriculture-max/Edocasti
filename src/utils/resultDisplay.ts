import type { AssessmentResult, Course, Student, User } from '../types';

export interface CrudResultLookups {
  studentById: Map<string, Student>;
  userById: Map<string, User>;
  courseById: Map<string, Course>;
}

export interface ResolvedCrudResultDisplay {
  studentFullName: string;
  matricNumber: string;
  courseTitle: string;
  courseCode: string;
  creditUnits: number | null;
  level: string;
  semester: string;
  session: string;
  caScore: number | null;
  examScore: number | null;
  totalScore: number | null;
  grade: string;
  status: string;
  studentMissing: boolean;
  courseMissing: boolean;
}

export function resolveCrudResultDisplay(
  item: Partial<AssessmentResult> & Record<string, any>,
  lookups: CrudResultLookups
): ResolvedCrudResultDisplay {
  const student = item.studentId ? lookups.studentById.get(String(item.studentId)) : undefined;
  const user = student?.userId ? lookups.userById.get(String(student.userId)) : undefined;
  const course = item.courseId ? lookups.courseById.get(String(item.courseId)) : undefined;

  const rawStudentName = (user?.fullName || student?.fullName || item.studentName || '').trim();
  const studentMissing = !rawStudentName;
  const studentFullName = rawStudentName || 'Student not found';

  const matricNumber =
    (student?.matricNumber || item.matricNumber || '').trim() || 'N/A';

  const rawFallbackTitle = String(item.courseTitle || '').trim();
  const cleanFallbackTitle =
    rawFallbackTitle && rawFallbackTitle !== 'Untitled Course' ? rawFallbackTitle : '';
  const rawCourseTitle = (course?.title || cleanFallbackTitle).trim();
  const courseMissing = !rawCourseTitle;
  const courseTitle = rawCourseTitle || 'Course not found';

  const courseCode =
    (course?.code || item.courseCode || item.courseId || '').trim() || 'N/A';

  const creditUnits =
    course?.creditUnits !== undefined && course?.creditUnits !== null
      ? Number(course.creditUnits)
      : item.creditUnits !== undefined && item.creditUnits !== null
      ? Number(item.creditUnits)
      : null;

  return {
    studentFullName,
    matricNumber,
    courseTitle,
    courseCode,
    creditUnits,
    level: String(course?.level || item.courseLevel || item.level || '').trim(),
    semester: String(course?.semester || item.courseSemester || item.semester || '').trim(),
    session: String(item.session || '').trim(),
    caScore: item.caScore !== undefined && item.caScore !== null ? Number(item.caScore) : null,
    examScore: item.examScore !== undefined && item.examScore !== null ? Number(item.examScore) : null,
    totalScore: item.totalScore !== undefined && item.totalScore !== null ? Number(item.totalScore) : null,
    grade: String(item.grade || '').trim(),
    status: String(item.status || '').trim(),
    studentMissing,
    courseMissing,
  };
}

export function getCrudResultSearchValues(
  item: Partial<AssessmentResult> & Record<string, any>,
  lookups: CrudResultLookups
): string[] {
  const resolved = resolveCrudResultDisplay(item, lookups);
  const rawValues = Object.values(item).map((v) =>
    v !== null && typeof v === 'object' ? JSON.stringify(v) : v == null ? '' : String(v)
  );
  return [
    ...rawValues,
    resolved.studentFullName,
    resolved.matricNumber,
    resolved.courseTitle,
    resolved.courseCode,
    resolved.level,
    resolved.semester,
    resolved.session,
    resolved.grade,
    resolved.status,
    resolved.totalScore !== null ? String(resolved.totalScore) : '',
    resolved.creditUnits !== null ? `${resolved.creditUnits} Units` : '',
  ];
}
