import json
import random
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from psycopg2.extras import RealDictCursor

from backend.db import utc_now_iso
from backend.neon import get_pg_connection

ND_PASS_MARK = 40
MAX_SOURCE_AGE_SECONDS = 24 * 60 * 60


def compute_honours_class_from_cgpa(cgpa: float) -> str:
    if cgpa >= 3.5:
        return 'Distinction'
    if cgpa >= 3.0:
        return 'Upper Credit'
    if cgpa >= 2.5:
        return 'Lower Credit'
    if cgpa >= 2.0:
        return 'Pass'
    return 'Third Class'


def resolve_student_current_stage(student: Dict[str, Any]) -> str:
    if student.get('progressionStage'):
        return str(student['progressionStage'])
    if student.get('academicStatus') == 'Graduated':
        return 'GRADUATED'
    if student.get('level') == 'ND II':
        return 'ND_II'
    return 'ND_I'


def evaluate_course_results(results: List[Dict[str, Any]], pass_mark: float) -> Dict[str, Any]:
    published = [r for r in results if r.get('status') == 'PUBLISHED']
    published.sort(key=lambda r: (str(r.get('session', '')), str(r.get('semester', ''))), reverse=True)

    passing = next(
        (
            r
            for r in published
            if _is_finite_number(r.get('totalScore')) and float(r['totalScore']) >= pass_mark
        ),
        None,
    )
    if passing:
        out: Dict[str, Any] = {
            'status': 'PASSED',
            'publishedScore': float(passing['totalScore']),
        }
        if passing.get('grade') is not None:
            out['publishedGrade'] = passing['grade']
        return out

    if published:
        latest = published[0]
        out = {
            'status': 'FAILED',
            'publishedScore': float(latest['totalScore']),
        }
        if latest.get('grade') is not None:
            out['publishedGrade'] = latest['grade']
        return out

    return {'status': 'UNPUBLISHED_RESULT' if len(results) > 0 else 'MISSING_RESULT'}


def _is_finite_number(val: Any) -> bool:
    try:
        num = float(val)
        return num == num and abs(num) != float('inf')
    except Exception:
        return False


def evaluate_nd_graduation_eligibility(state: Dict[str, Any], student_id: str) -> Dict[str, Any]:
    student = next((s for s in state.get('students', []) if s.get('id') == student_id), None)
    if not student:
        raise ValueError('Student record not found.')

    nd_levels = {'ND I', 'ND II'}
    required_courses = [
        c
        for c in state.get('courses', [])
        if c.get('programmeId') == student.get('programmeId')
        and c.get('isCompulsory') is True
        and c.get('level') in nd_levels
    ]
    unmapped_compulsory = [
        c
        for c in state.get('courses', [])
        if not c.get('programmeId')
        and c.get('departmentId') == student.get('departmentId')
        and c.get('isCompulsory') is True
        and c.get('level') in nd_levels
    ]

    warnings: List[str] = []
    if not required_courses:
        warnings.append(
            'No compulsory ND I or ND II courses are explicitly assigned to this programme. Graduation eligibility cannot be confirmed.'
        )
    if unmapped_compulsory:
        warnings.append(
            f"{len(unmapped_compulsory)} compulsory ND course(s) in the student's department are not assigned to a programme. Review course configuration."
        )

    all_results = state.get('results', [])
    courses_checks: List[Dict[str, Any]] = []
    for course in required_courses:
        course_results = [
            r for r in all_results if r.get('studentId') == student_id and r.get('courseId') == course.get('id')
        ]
        published = [r for r in course_results if r.get('status') == 'PUBLISHED']
        published.sort(key=lambda r: (str(r.get('session', '')), str(r.get('semester', ''))), reverse=True)

        passing = next((r for r in published if float(r.get('totalScore', 0)) >= ND_PASS_MARK), None)
        if passing:
            courses_checks.append({
                'courseId': course['id'],
                'code': course['code'],
                'title': course['title'],
                'level': course['level'],
                'semester': course.get('semester'),
                'status': 'PASSED',
                'publishedScore': float(passing['totalScore']),
                'publishedGrade': passing.get('grade'),
            })
            continue

        latest = published[0] if published else None
        if latest:
            courses_checks.append({
                'courseId': course['id'],
                'code': course['code'],
                'title': course['title'],
                'level': course['level'],
                'semester': course.get('semester'),
                'status': 'FAILED',
                'publishedScore': float(latest['totalScore']),
                'publishedGrade': latest.get('grade'),
            })
            continue

        courses_checks.append({
            'courseId': course['id'],
            'code': course['code'],
            'title': course['title'],
            'level': course['level'],
            'semester': course.get('semester'),
            'status': 'UNPUBLISHED_RESULT' if course_results else 'MISSING_RESULT',
        })

    passed_count = sum(1 for c in courses_checks if c['status'] == 'PASSED')
    failed_count = sum(1 for c in courses_checks if c['status'] == 'FAILED')
    missing_count = sum(1 for c in courses_checks if c['status'] == 'MISSING_RESULT')
    unpublished_count = sum(1 for c in courses_checks if c['status'] == 'UNPUBLISHED_RESULT')
    outstanding_count = len(courses_checks) - passed_count

    nd1_courses = [c for c in courses_checks if c['level'] == 'ND I']
    nd2_courses = [c for c in courses_checks if c['level'] == 'ND II']
    nd1_total = len(nd1_courses)
    nd1_passed = sum(1 for c in nd1_courses if c['status'] == 'PASSED')
    nd2_total = len(nd2_courses)
    nd2_passed = sum(1 for c in nd2_courses if c['status'] == 'PASSED')

    current_stage = resolve_student_current_stage(student)
    progression_status = (
        student.get('progressionStatus')
        or ('GRADUATED' if current_stage == 'GRADUATED' else 'EXTENSION' if current_stage.startswith('EXTENSION_') else 'ACTIVE')
    )
    extension_year = student.get('extensionYear')
    if extension_year is None:
        extension_year = (
            1 if current_stage == 'EXTENSION_1'
            else 2 if current_stage == 'EXTENSION_2'
            else 3 if current_stage == 'EXTENSION_3'
            else 0
        )

    configuration_valid = len(required_courses) > 0 and len(unmapped_compulsory) == 0
    preliminary_eligible = configuration_valid and outstanding_count == 0
    at_or_beyond_nd2 = current_stage != 'ND_I'
    eligible = preliminary_eligible and at_or_beyond_nd2 and progression_status != 'WITHDRAWN'

    if current_stage == 'ND_I':
        warnings.append('Student is currently in ND I. Graduation evaluation occurs from ND II onward.')
    elif outstanding_count > 0 and current_stage == 'EXTENSION_3':
        warnings.append(
            f'Student has reached 3 extension years with {outstanding_count} outstanding compulsory course(s). Advancing this session will graduate the student with Third Class.'
        )
    elif outstanding_count > 0:
        warnings.append(
            f'{outstanding_count} compulsory ND I/ND II course(s) are still outstanding. Student will enter Extension until all compulsory courses are passed (up to 3 years, then Third Class).'
        )

    return {
        'studentId': student_id,
        'programmeId': student.get('programmeId'),
        'eligible': eligible,
        'preliminaryEligible': preliminary_eligible,
        'eligibilityBasis': 'LIVE_EVALUATION',
        'configurationValid': configuration_valid,
        'passMark': ND_PASS_MARK,
        'requiredCourseCount': len(courses_checks),
        'passedCourseCount': passed_count,
        'outstandingCourseCount': outstanding_count,
        'missingResultCount': missing_count,
        'unpublishedResultCount': unpublished_count,
        'failedCourseCount': failed_count,
        'unmappedCompulsoryCourseCount': len(unmapped_compulsory),
        'nd1TotalCount': nd1_total,
        'nd1PassedCount': nd1_passed,
        'nd2TotalCount': nd2_total,
        'nd2PassedCount': nd2_passed,
        'currentStage': current_stage,
        'progressionStatus': progression_status,
        'extensionYear': extension_year,
        'graduationClass': student.get('graduationClass'),
        'courses': courses_checks,
        'warnings': warnings,
    }


def advance_live_student_progression(
    state: Dict[str, Any],
    student_id: str,
    academic_session: str,
    decided_by: str,
) -> Dict[str, Any]:
    student = next((s for s in state.get('students', []) if s.get('id') == student_id), None)
    if not student:
        raise ValueError('Student record not found.')

    programme = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    if not programme or programme.get('qualification') != 'ND':
        raise ValueError('Progression currently supports National Diploma (ND) students only.')

    history_list = state.setdefault('progressionHistory', [])

    current_stage = resolve_student_current_stage(student)
    current_status = (
        student.get('progressionStatus')
        or ('GRADUATED' if current_stage == 'GRADUATED' else 'EXTENSION' if current_stage.startswith('EXTENSION_') else 'ACTIVE')
    )

    if current_stage == 'GRADUATED':
        raise ValueError('Student has already graduated and cannot be advanced further.')
    if current_status == 'WITHDRAWN':
        raise ValueError('Withdrawn students cannot be advanced.')

    if any(h.get('studentId') == student_id and h.get('session') == academic_session for h in history_list):
        raise ValueError(f'A progression decision has already been recorded for session {academic_session}.')

    eligibility = evaluate_nd_graduation_eligibility(state, student_id)
    outstanding_course_ids = [c['courseId'] for c in eligibility['courses'] if c['status'] != 'PASSED']

    next_ext_year = int(student.get('extensionYear') or 0)
    graduation_class = student.get('graduationClass')

    if current_stage == 'ND_I':
        to_stage = 'ND_II'
        to_status = 'ACTIVE'
        next_ext_year = 0
        decision_type = 'PROMOTED_TO_ND_II'
        reason = 'Completed ND I academic session and promoted to ND II.'
        student['level'] = 'ND II'
    elif current_stage == 'ND_II':
        if eligibility['configurationValid'] and eligibility['outstandingCourseCount'] == 0:
            to_stage = 'GRADUATED'
            to_status = 'GRADUATED'
            next_ext_year = 0
            decision_type = 'GRADUATED'
            graduation_class = compute_honours_class_from_cgpa(float(student.get('cgpa') or 0))
            reason = f"Passed all {eligibility['requiredCourseCount']} required ND I & ND II courses and graduated ({graduation_class})."
            student['academicStatus'] = 'Graduated'
            student['graduationClass'] = graduation_class
        else:
            to_stage = 'EXTENSION_1'
            to_status = 'EXTENSION'
            next_ext_year = 1
            decision_type = 'EXTENDED_YEAR_1'
            reason = (
                'No compulsory ND I/ND II curriculum configured; placed on Extension Year 1.'
                if eligibility['requiredCourseCount'] == 0
                else f"{eligibility['outstandingCourseCount']} compulsory ND I/ND II course(s) outstanding; placed on Extension Year 1."
            )
            student['level'] = 'ND II (Ext. Year 1)'
    elif current_stage == 'EXTENSION_1':
        if eligibility['configurationValid'] and eligibility['outstandingCourseCount'] == 0:
            to_stage = 'GRADUATED'
            to_status = 'GRADUATED'
            next_ext_year = 1
            decision_type = 'GRADUATED'
            graduation_class = compute_honours_class_from_cgpa(float(student.get('cgpa') or 0))
            reason = f'Cleared all compulsory ND I & ND II courses during Extension Year 1 and graduated ({graduation_class}).'
            student['academicStatus'] = 'Graduated'
            student['graduationClass'] = graduation_class
        else:
            to_stage = 'EXTENSION_2'
            to_status = 'EXTENSION'
            next_ext_year = 2
            decision_type = 'EXTENDED_YEAR_2'
            reason = f"{eligibility['outstandingCourseCount']} compulsory course(s) still outstanding after Extension Year 1; moved to Extension Year 2."
            student['level'] = 'ND II (Ext. Year 2)'
    elif current_stage == 'EXTENSION_2':
        if eligibility['configurationValid'] and eligibility['outstandingCourseCount'] == 0:
            to_stage = 'GRADUATED'
            to_status = 'GRADUATED'
            next_ext_year = 2
            decision_type = 'GRADUATED'
            graduation_class = compute_honours_class_from_cgpa(float(student.get('cgpa') or 0))
            reason = f'Cleared all compulsory ND I & ND II courses during Extension Year 2 and graduated ({graduation_class}).'
            student['academicStatus'] = 'Graduated'
            student['graduationClass'] = graduation_class
        else:
            to_stage = 'EXTENSION_3'
            to_status = 'EXTENSION'
            next_ext_year = 3
            decision_type = 'EXTENDED_YEAR_3'
            reason = f"{eligibility['outstandingCourseCount']} compulsory course(s) still outstanding after Extension Year 2; moved to Extension Year 3 (final extension year)."
            student['level'] = 'ND II (Ext. Year 3)'
    else:
        if eligibility['configurationValid'] and eligibility['outstandingCourseCount'] == 0:
            to_stage = 'GRADUATED'
            to_status = 'GRADUATED'
            next_ext_year = 3
            decision_type = 'GRADUATED'
            graduation_class = compute_honours_class_from_cgpa(float(student.get('cgpa') or 0))
            reason = f'Cleared all compulsory ND I & ND II courses during Extension Year 3 and graduated ({graduation_class}).'
            student['academicStatus'] = 'Graduated'
            student['graduationClass'] = graduation_class
        else:
            to_stage = 'GRADUATED'
            to_status = 'GRADUATED'
            next_ext_year = 3
            decision_type = 'THIRD_CLASS_POLICY_GRADUATION'
            graduation_class = 'Third Class'
            reason = 'Could not pass all required ND I & ND II courses after 3 extension years; issued Third Class per institutional policy.'
            student['academicStatus'] = 'Graduated'
            student['graduationClass'] = 'Third Class'
            student['level'] = 'ND II (Third Class)'

    student['progressionStage'] = to_stage
    student['progressionStatus'] = to_status
    student['extensionYear'] = next_ext_year
    student['progressionSession'] = academic_session

    existing_entries = [h for h in history_list if h.get('studentId') == student_id]
    history_id = f'prgh-{int(time.time() * 1000)}-{random.randint(0, 999)}'
    history_entry = {
        'id': history_id,
        'studentId': student_id,
        'sequence': len(existing_entries) + 1,
        'fromStage': current_stage,
        'toStage': to_stage,
        'fromStatus': current_status,
        'toStatus': to_status,
        'session': academic_session,
        'extensionYear': next_ext_year,
        'decisionType': decision_type,
        'graduationClass': graduation_class,
        'reason': reason,
        'decidedBy': decided_by,
        'date': utc_now_iso(),
    }
    history_list.append(history_entry)

    updated_eligibility = evaluate_nd_graduation_eligibility(state, student_id)
    return {
        'decision': {
            'studentId': student_id,
            'academicSession': academic_session,
            'fromStage': current_stage,
            'toStage': to_stage,
            'fromStatus': current_status,
            'toStatus': to_status,
            'extensionYear': next_ext_year,
            'decisionType': decision_type,
            'graduationClass': graduation_class,
            'reason': reason,
            'outstandingCourseIds': outstanding_course_ids,
            'historyId': history_id,
        },
        'eligibility': updated_eligibility,
    }


# ==================== POSTGRES-BACKED CURRICULUM & PROGRESSION SERVICES ====================


def _require_pg_conn():
    cm = get_pg_connection()
    return cm


def _new_id(prefix: str) -> str:
    return f'{prefix}-{uuid.uuid4()}'


def _req_text(value: Any, label: str, max_len: int = 200) -> str:
    if not isinstance(value, str):
        raise ValueError(f'{label} is required.')
    val = value.strip()
    if not val or len(val) > max_len:
        raise ValueError(f'{label} is invalid.')
    return val


def _iso_or_none(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, datetime):
        if val.tzinfo is None:
            val = val.replace(tzinfo=timezone.utc)
        return val.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
    return str(val)


def _map_mapping_summary(row: Dict[str, Any]) -> Dict[str, Any]:
    return {
        'id': str(row['id']),
        'programmeId': str(row['programme_id']),
        'cohortSession': str(row['cohort_session']),
        'version': int(row['version']),
        'status': str(row['status']),
        'preparedBy': str(row['prepared_by']),
        'isCurrent': bool(row['is_current']),
        'createdAt': _iso_or_none(row.get('created_at')),
        'submittedAt': _iso_or_none(row.get('submitted_at')),
        'approvedBy': str(row['approved_by']) if row.get('approved_by') else None,
        'approvedAt': _iso_or_none(row.get('approved_at')),
        'rejectionReason': str(row['rejection_reason']) if row.get('rejection_reason') else None,
        'courseCount': int(row.get('course_count') or 0),
    }


def list_curriculum_mappings(
    programme_id: Optional[str] = None,
    programme_ids: Optional[List[str]] = None,
    cohort_session: Optional[str] = None,
) -> List[Dict[str, Any]]:
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        values: List[Any] = []
        where: List[str] = []
        if programme_id:
            values.append(programme_id)
            where.append('m.programme_id = %s')
        elif programme_ids is not None:
            if len(programme_ids) == 0:
                return []
            values.append(programme_ids)
            where.append('m.programme_id = ANY(%s::text[])')
        if cohort_session:
            values.append(cohort_session)
            where.append('m.cohort_session = %s')

        where_sql = f"WHERE {' AND '.join(where)}" if where else ''
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT m.*, COUNT(mc.id)::int AS course_count
                  FROM academic_curriculum_mappings m
                  LEFT JOIN academic_curriculum_mapping_courses mc ON mc.mapping_id = m.id
                  {where_sql}
                 GROUP BY m.id
                 ORDER BY m.programme_id, m.cohort_session, m.version DESC
                """,
                values,
            )
            return [_map_mapping_summary(dict(r)) for r in cur.fetchall()]


def get_curriculum_mapping(mapping_id_input: str) -> Optional[Dict[str, Any]]:
    mapping_id = _req_text(mapping_id_input, 'Mapping ID')
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT m.*, COUNT(mc.id)::int AS course_count
                  FROM academic_curriculum_mappings m
                  LEFT JOIN academic_curriculum_mapping_courses mc ON mc.mapping_id = m.id
                 WHERE m.id = %s
                 GROUP BY m.id
                """,
                (mapping_id,),
            )
            row = cur.fetchone()
            if not row:
                return None
            cur.execute(
                """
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
                 WHERE mapping_id = %s
                 ORDER BY stage_code_snapshot, period_code_snapshot, course_code_snapshot
                """,
                (mapping_id,),
            )
            summary = _map_mapping_summary(dict(row))
            summary['courses'] = [dict(r) for r in cur.fetchall()]
            return summary


def create_curriculum_mapping(programme_id: str, cohort_session: str, prepared_by: str) -> Dict[str, Any]:
    programme_id = _req_text(programme_id, 'Programme ID')
    cohort_session = _req_text(cohort_session, 'Cohort session')
    prepared_by = _req_text(prepared_by, 'Preparer ID')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))', (f'{programme_id}:{cohort_session}',))
                cur.execute(
                    """
                    SELECT COALESCE(MAX(version), 0)::int + 1 AS next_version
                      FROM academic_curriculum_mappings
                     WHERE programme_id = %s AND cohort_session = %s
                    """,
                    (programme_id, cohort_session),
                )
                next_ver = cur.fetchone()['next_version']
                mid = _new_id('curriculum')
                cur.execute(
                    """
                    INSERT INTO academic_curriculum_mappings
                      (id, programme_id, cohort_session, version, status, prepared_by)
                    VALUES (%s, %s, %s, %s, 'DRAFT', %s)
                    RETURNING *
                    """,
                    (mid, programme_id, cohort_session, next_ver, prepared_by),
                )
                row = dict(cur.fetchone())
                row['course_count'] = 0
            conn.commit()
            return _map_mapping_summary(row)
        except Exception:
            conn.rollback()
            raise


def add_curriculum_course(mapping_id_input: str, course: Dict[str, Any]) -> Dict[str, Any]:
    mapping_id = _req_text(mapping_id_input, 'Mapping ID')
    course_id = _req_text(course.get('courseId'), 'Course ID')
    stage_code = _req_text(course.get('stageCode'), 'Stage code')
    stage_label = _req_text(course.get('stageLabel'), 'Stage label')
    period_code = _req_text(course.get('periodCode'), 'Period code')
    period_label = _req_text(course.get('periodLabel'), 'Period label')
    classification = course.get('classification')
    if classification not in ('COMPULSORY', 'ELECTIVE', 'OPTIONAL'):
        raise ValueError('Course classification is invalid.')
    credit_units = float(course.get('creditUnits', -1))
    if not _is_finite_number(credit_units) or credit_units < 0:
        raise ValueError('Course credit units are invalid.')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT status FROM academic_curriculum_mappings WHERE id = %s FOR UPDATE', (mapping_id,))
                m = cur.fetchone()
                if not m:
                    raise ValueError('Curriculum mapping not found.')
                if m['status'] != 'DRAFT':
                    raise ValueError('Courses can only be changed while a mapping is in DRAFT status.')
                cid = _new_id('mapping-course')
                cur.execute(
                    """
                    INSERT INTO academic_curriculum_mapping_courses
                      (id, mapping_id, course_id, course_code_snapshot,
                       course_title_snapshot, course_level_snapshot, semester_snapshot,
                       credit_units_snapshot, is_compulsory_snapshot,
                       stage_code_snapshot, stage_label_snapshot,
                       period_code_snapshot, period_label_snapshot, classification_snapshot)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
                    """,
                    (
                        cid, mapping_id, course_id, course['courseCode'], course['courseTitle'],
                        course.get('legacyLevel'), course.get('legacySemester'), credit_units,
                        classification == 'COMPULSORY',
                        stage_code, stage_label, period_code, period_label, classification,
                    ),
                )
            conn.commit()
            return {
                'id': cid,
                'mappingId': mapping_id,
                'courseId': course_id,
                'stageCode': stage_code,
                'periodCode': period_code,
                'classification': classification,
            }
        except Exception:
            conn.rollback()
            raise


def remove_curriculum_course(mapping_id_input: str, course_id_input: str) -> Dict[str, Any]:
    mapping_id = _req_text(mapping_id_input, 'Mapping ID')
    course_id = _req_text(course_id_input, 'Course ID')
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT status FROM academic_curriculum_mappings WHERE id = %s FOR UPDATE', (mapping_id,))
                m = cur.fetchone()
                if not m:
                    raise ValueError('Curriculum mapping not found.')
                if m['status'] != 'DRAFT':
                    raise ValueError('Courses can only be changed while a mapping is in DRAFT status.')
                cur.execute(
                    'DELETE FROM academic_curriculum_mapping_courses WHERE mapping_id = %s AND course_id = %s RETURNING id',
                    (mapping_id, course_id),
                )
                if cur.rowcount != 1:
                    raise ValueError('Course is not part of this curriculum mapping.')
            conn.commit()
            return {'mappingId': mapping_id, 'courseId': course_id, 'removed': True}
        except Exception:
            conn.rollback()
            raise


def submit_curriculum_mapping(mapping_id_input: str, actor_id_input: str) -> Dict[str, Any]:
    mapping_id = _req_text(mapping_id_input, 'Mapping ID')
    actor_id = _req_text(actor_id_input, 'Actor ID')
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    'SELECT status, prepared_by FROM academic_curriculum_mappings WHERE id = %s FOR UPDATE',
                    (mapping_id,),
                )
                m = cur.fetchone()
                if not m:
                    raise ValueError('Curriculum mapping not found.')
                if m['status'] != 'DRAFT':
                    raise ValueError('Only a DRAFT mapping can be submitted.')
                if m['prepared_by'] != actor_id:
                    raise ValueError('Only the mapping preparer may submit this draft.')
                cur.execute(
                    """
                    SELECT COUNT(*)::int AS count,
                           COUNT(*) FILTER (WHERE is_compulsory_snapshot = TRUE)::int AS compulsory_count
                      FROM academic_curriculum_mapping_courses WHERE mapping_id = %s
                    """,
                    (mapping_id,),
                )
                counts = cur.fetchone()
                if int(counts['count']) < 1 or int(counts['compulsory_count']) < 1:
                    raise ValueError('Add at least one course, including at least one compulsory course, before submitting the mapping.')
                cur.execute(
                    "UPDATE academic_curriculum_mappings SET status = 'SUBMITTED', submitted_at = NOW() WHERE id = %s",
                    (mapping_id,),
                )
                cur.execute(
                    """
                    INSERT INTO academic_curriculum_mapping_reviews
                      (id, mapping_id, action, actor_user_id, reason)
                    VALUES (%s, %s, 'SUBMITTED', %s, %s)
                    """,
                    (_new_id('mapping-review'), mapping_id, actor_id, 'Submitted for Registrar review'),
                )
            conn.commit()
            return {'mappingId': mapping_id, 'status': 'SUBMITTED'}
        except Exception:
            conn.rollback()
            raise


def review_curriculum_mapping(
    mapping_id_input: str,
    reviewer_id_input: str,
    decision: str,
    reason_input: Optional[str] = None,
) -> Dict[str, Any]:
    mapping_id = _req_text(mapping_id_input, 'Mapping ID')
    reviewer_id = _req_text(reviewer_id_input, 'Reviewer ID')
    reason = (reason_input or '').strip() or None
    if decision not in ('APPROVE', 'REJECT'):
        raise ValueError('Review decision must be APPROVE or REJECT.')
    if decision == 'REJECT' and not reason:
        raise ValueError('A rejection reason is required.')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))', (f'curriculum-review:{mapping_id}',))
                cur.execute('SELECT * FROM academic_curriculum_mappings WHERE id = %s FOR UPDATE', (mapping_id,))
                mapping = cur.fetchone()
                if not mapping:
                    raise ValueError('Curriculum mapping not found.')
                if mapping['status'] != 'SUBMITTED':
                    raise ValueError('Only a SUBMITTED mapping can be reviewed.')
                if mapping['prepared_by'] == reviewer_id:
                    raise ValueError('The preparer cannot review their own curriculum mapping.')
                cur.execute(
                    """
                    SELECT COUNT(*)::int AS count,
                           COUNT(*) FILTER (WHERE is_compulsory_snapshot = TRUE)::int AS compulsory_count
                      FROM academic_curriculum_mapping_courses WHERE mapping_id = %s
                    """,
                    (mapping_id,),
                )
                counts = cur.fetchone()
                if int(counts['count']) < 1 or int(counts['compulsory_count']) < 1:
                    raise ValueError('A curriculum mapping must contain at least one course, including at least one compulsory course.')

                if decision == 'APPROVE':
                    cur.execute(
                        """
                        SELECT id FROM academic_curriculum_mappings
                         WHERE programme_id = %s AND cohort_session = %s AND is_current = TRUE
                         FOR UPDATE
                        """,
                        (mapping['programme_id'], mapping['cohort_session']),
                    )
                    make_current = cur.rowcount == 0
                    cur.execute(
                        """
                        UPDATE academic_curriculum_mappings
                           SET status = 'APPROVED', approved_by = %s, approved_at = NOW(), is_current = %s
                         WHERE id = %s
                        """,
                        (reviewer_id, make_current, mapping_id),
                    )
                    cur.execute(
                        """
                        INSERT INTO academic_curriculum_mapping_reviews (id, mapping_id, action, actor_user_id)
                        VALUES (%s, %s, 'APPROVED', %s)
                        """,
                        (_new_id('mapping-review'), mapping_id, reviewer_id),
                    )
                    conn.commit()
                    return {
                        'mappingId': mapping_id,
                        'status': 'APPROVED',
                        'isCurrent': make_current,
                        'activationPending': not make_current,
                        'message': (
                            'Curriculum mapping approved and set as current for this programme and cohort.'
                            if make_current
                            else 'Curriculum mapping approved. An existing current mapping remains active; student assignments must be transferred through the controlled cohort transition before this version can become current.'
                        ),
                    }

                cur.execute(
                    "UPDATE academic_curriculum_mappings SET status = 'REJECTED', rejection_reason = %s WHERE id = %s",
                    (reason, mapping_id),
                )
                cur.execute(
                    """
                    INSERT INTO academic_curriculum_mapping_reviews (id, mapping_id, action, actor_user_id, reason)
                    VALUES (%s, %s, 'REJECTED', %s, %s)
                    """,
                    (_new_id('mapping-review'), mapping_id, reviewer_id, reason),
                )
            conn.commit()
            return {'mappingId': mapping_id, 'status': 'REJECTED'}
        except Exception:
            conn.rollback()
            raise


def assign_student_curriculum(
    student_id: str,
    programme_id: str,
    cohort_session: str,
    assigned_by: str,
) -> Dict[str, Any]:
    student_id = _req_text(student_id, 'Student ID')
    programme_id = _req_text(programme_id, 'Programme ID')
    cohort_session = _req_text(cohort_session, 'Cohort session')
    assigned_by = _req_text(assigned_by, 'Assigner ID')
    ledger_key = f'curriculum-assignment:{student_id}:{programme_id}:{cohort_session}'

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    'SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))',
                    (f'student-curriculum-assignment:{student_id}',),
                )
                cur.execute(
                    """
                    SELECT a.id, a.programme_id, a.cohort_session, a.mapping_id,
                           a.is_current, a.assigned_at, a.assigned_by
                      FROM student_academic_curriculum_assignments a
                     WHERE a.student_id = %s
                     ORDER BY a.is_current DESC, a.assigned_at DESC
                     LIMIT 1
                     FOR UPDATE
                    """,
                    (student_id,),
                )
                existing = cur.fetchone()
                if existing:
                    if existing['programme_id'] != programme_id or existing['cohort_session'] != cohort_session:
                        raise ValueError('The student already has a curriculum assignment for a different programme or admission cohort. Registry review is required.')
                    cur.execute(
                        'SELECT COUNT(*)::int AS count FROM student_academic_required_courses WHERE student_id = %s AND is_required = TRUE',
                        (student_id,),
                    )
                    req_count = int(cur.fetchone()['count'])
                    if req_count < 1:
                        raise ValueError('An existing student assignment has no effective required-course snapshots. Registry review is required.')
                    if existing['is_current']:
                        cur.execute(
                            """
                            SELECT id, status, mapping_id
                              FROM academic_curriculum_assignment_ledger
                             WHERE student_id = %s AND programme_id = %s AND cohort_session = %s
                             FOR UPDATE
                            """,
                            (student_id, programme_id, cohort_session),
                        )
                        existing_ledger = cur.fetchone()
                        if existing_ledger:
                            if existing_ledger['status'] in ('REVIEW_REQUIRED', 'FAILED'):
                                cur.execute(
                                    """
                                    UPDATE academic_curriculum_assignment_ledger
                                       SET status = 'PENDING', mapping_id = NULL, attempt_count = attempt_count + 1,
                                           last_attempt_at = NOW(), assigned_at = NULL, review_reason = NULL,
                                           error_code = NULL, updated_at = NOW()
                                     WHERE id = %s
                                    """,
                                    (existing_ledger['id'],),
                                )
                            if existing_ledger['status'] != 'ASSIGNED' or existing_ledger['mapping_id'] != existing['mapping_id']:
                                cur.execute(
                                    """
                                    UPDATE academic_curriculum_assignment_ledger
                                       SET status = 'ASSIGNED', mapping_id = %s,
                                           assigned_at = COALESCE(assigned_at, %s),
                                           review_reason = NULL, error_code = NULL, updated_at = NOW()
                                     WHERE id = %s
                                    """,
                                    (existing['mapping_id'], existing['assigned_at'], existing_ledger['id']),
                                )
                        else:
                            cur.execute(
                                """
                                INSERT INTO academic_curriculum_assignment_ledger
                                  (id, student_id, programme_id, cohort_session, idempotency_key,
                                   status, mapping_id, attempt_count, last_attempt_at, assigned_at)
                                VALUES (%s, %s, %s, %s, %s, 'ASSIGNED', %s, 1, NOW(), %s)
                                """,
                                (_new_id('assignment-ledger'), student_id, programme_id, cohort_session, ledger_key, existing['mapping_id'], existing['assigned_at']),
                            )
                    conn.commit()
                    return {
                        'status': 'ALREADY_ASSIGNED',
                        'assignmentId': str(existing['id']),
                        'mappingId': str(existing['mapping_id']),
                        'programmeId': programme_id,
                        'cohortSession': cohort_session,
                        'isCurrent': bool(existing['is_current']),
                        'requiredCourseCount': req_count,
                    }

                cur.execute(
                    """
                    SELECT id, status FROM academic_curriculum_assignment_ledger
                     WHERE student_id = %s AND programme_id = %s AND cohort_session = %s
                     FOR UPDATE
                    """,
                    (student_id, programme_id, cohort_session),
                )
                ledger = cur.fetchone()

                cur.execute(
                    """
                    SELECT id FROM academic_curriculum_mappings
                     WHERE programme_id = %s AND cohort_session = %s
                       AND status = 'APPROVED' AND is_current = TRUE
                     ORDER BY version DESC LIMIT 1 FOR SHARE
                    """,
                    (programme_id, cohort_session),
                )
                mapping_row = cur.fetchone()
                if not mapping_row:
                    review_reason = 'No current approved curriculum mapping exists for this programme and admission cohort.'
                    if ledger and ledger['status'] == 'ASSIGNED':
                        raise ValueError('The assignment ledger indicates completion but no student assignment exists. Registry review is required.')
                    if ledger:
                        if ledger['status'] == 'FAILED':
                            cur.execute(
                                """
                                UPDATE academic_curriculum_assignment_ledger
                                   SET status = 'PENDING', mapping_id = NULL, attempt_count = attempt_count + 1,
                                       last_attempt_at = NOW(), assigned_at = NULL, review_reason = NULL,
                                       error_code = NULL, updated_at = NOW()
                                 WHERE id = %s
                                """,
                                (ledger['id'],),
                            )
                        cur.execute(
                            """
                            UPDATE academic_curriculum_assignment_ledger
                               SET status = 'REVIEW_REQUIRED', mapping_id = NULL,
                                   attempt_count = attempt_count + CASE WHEN %s THEN 0 ELSE 1 END,
                                   last_attempt_at = NOW(), assigned_at = NULL,
                                   review_reason = %s, error_code = NULL, updated_at = NOW()
                             WHERE id = %s
                            """,
                            (ledger['status'] == 'FAILED', review_reason, ledger['id']),
                        )
                    else:
                        cur.execute(
                            """
                            INSERT INTO academic_curriculum_assignment_ledger
                              (id, student_id, programme_id, cohort_session, idempotency_key,
                               status, attempt_count, last_attempt_at, review_reason)
                            VALUES (%s, %s, %s, %s, %s, 'REVIEW_REQUIRED', 1, NOW(), %s)
                            """,
                            (_new_id('assignment-ledger'), student_id, programme_id, cohort_session, ledger_key, review_reason),
                        )
                    conn.commit()
                    return {
                        'status': 'REVIEW_REQUIRED',
                        'programmeId': programme_id,
                        'cohortSession': cohort_session,
                        'message': review_reason,
                    }

                mapping_id = str(mapping_row['id'])
                cur.execute(
                    """
                    SELECT id, course_id, course_code_snapshot, course_title_snapshot,
                           course_level_snapshot, semester_snapshot, credit_units_snapshot,
                           stage_code_snapshot, stage_label_snapshot,
                           period_code_snapshot, period_label_snapshot, classification_snapshot
                      FROM academic_curriculum_mapping_courses
                     WHERE mapping_id = %s AND classification_snapshot = 'COMPULSORY'
                     ORDER BY stage_code_snapshot, period_code_snapshot, course_code_snapshot
                    """,
                    (mapping_id,),
                )
                mapping_courses = cur.fetchall()
                if not mapping_courses:
                    raise ValueError('The current approved mapping has no compulsory course snapshots. Registry review is required.')

                assignment_id = _new_id('student-curriculum-assignment')
                cur.execute(
                    """
                    INSERT INTO student_academic_curriculum_assignments
                      (id, student_id, programme_id, cohort_session, mapping_id, is_current, assigned_by)
                    VALUES (%s, %s, %s, %s, %s, TRUE, %s)
                    """,
                    (assignment_id, student_id, programme_id, cohort_session, mapping_id, assigned_by),
                )
                for c in mapping_courses:
                    cur.execute(
                        """
                        INSERT INTO student_academic_required_courses
                          (id, student_id, programme_id, cohort_session, course_id,
                           course_code_snapshot, course_title_snapshot, course_level_snapshot,
                           semester_snapshot, credit_units_snapshot, is_required, mapping_course_id,
                           stage_code_snapshot, stage_label_snapshot,
                           period_code_snapshot, period_label_snapshot, classification_snapshot)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,TRUE,%s,%s,%s,%s,%s,%s)
                        """,
                        (
                            _new_id('student-required-course'), student_id, programme_id, cohort_session,
                            c['course_id'], c['course_code_snapshot'], c['course_title_snapshot'],
                            c['course_level_snapshot'], c['semester_snapshot'], c['credit_units_snapshot'],
                            c['id'], c['stage_code_snapshot'], c['stage_label_snapshot'],
                            c['period_code_snapshot'], c['period_label_snapshot'], c['classification_snapshot'],
                        ),
                    )

                if ledger:
                    retrying = ledger['status'] in ('REVIEW_REQUIRED', 'FAILED')
                    if retrying:
                        cur.execute(
                            """
                            UPDATE academic_curriculum_assignment_ledger
                               SET status = 'PENDING', mapping_id = NULL, attempt_count = attempt_count + 1,
                                   last_attempt_at = NOW(), assigned_at = NULL, review_reason = NULL,
                                   error_code = NULL, updated_at = NOW()
                             WHERE id = %s
                            """,
                            (ledger['id'],),
                        )
                    cur.execute(
                        """
                        UPDATE academic_curriculum_assignment_ledger
                           SET status = 'ASSIGNED', mapping_id = %s,
                               attempt_count = attempt_count + CASE WHEN %s THEN 0 ELSE 1 END,
                               last_attempt_at = NOW(), assigned_at = NOW(),
                               review_reason = NULL, error_code = NULL, updated_at = NOW()
                         WHERE id = %s
                        """,
                        (mapping_id, retrying, ledger['id']),
                    )
                else:
                    cur.execute(
                        """
                        INSERT INTO academic_curriculum_assignment_ledger
                          (id, student_id, programme_id, cohort_session, idempotency_key,
                           status, mapping_id, attempt_count, last_attempt_at, assigned_at)
                        VALUES (%s, %s, %s, %s, %s, 'ASSIGNED', %s, 1, NOW(), NOW())
                        """,
                        (_new_id('assignment-ledger'), student_id, programme_id, cohort_session, ledger_key, mapping_id),
                    )
            conn.commit()
            return {
                'status': 'ASSIGNED',
                'assignmentId': assignment_id,
                'mappingId': mapping_id,
                'programmeId': programme_id,
                'cohortSession': cohort_session,
                'isCurrent': True,
                'requiredCourseCount': len(mapping_courses),
            }
        except Exception:
            conn.rollback()
            raise


def get_student_curriculum_assignment(student_id_input: str) -> Dict[str, Any]:
    student_id = _req_text(student_id_input, 'Student ID')
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT a.id, a.student_id, a.programme_id, a.cohort_session,
                       a.mapping_id, a.is_current, a.assigned_by, a.assigned_at,
                       m.version AS mapping_version, m.status AS mapping_status
                  FROM student_academic_curriculum_assignments a
                  JOIN academic_curriculum_mappings m ON m.id = a.mapping_id
                 WHERE a.student_id = %s
                 ORDER BY a.is_current DESC, a.assigned_at DESC
                 LIMIT 1
                """,
                (student_id,),
            )
            assignment = cur.fetchone()
            cur.execute(
                """
                SELECT status, attempt_count, last_attempt_at, review_reason, assigned_at
                  FROM academic_curriculum_assignment_ledger
                 WHERE student_id = %s
                 ORDER BY updated_at DESC
                 LIMIT 1
                """,
                (student_id,),
            )
            ledger = cur.fetchone()
            if not assignment:
                return {'assignment': None, 'courses': [], 'ledger': dict(ledger) if ledger else None}

            cur.execute(
                """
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
                 WHERE student_id = %s
                 ORDER BY stage_code_snapshot NULLS LAST, period_code_snapshot NULLS LAST, course_code_snapshot
                """,
                (student_id,),
            )
            return {
                'assignment': dict(assignment),
                'courses': [dict(r) for r in cur.fetchall()],
                'ledger': dict(ledger) if ledger else None,
            }


def list_student_curriculum_exceptions(student_id_input: str) -> List[Dict[str, Any]]:
    student_id = _req_text(student_id_input, 'Student ID', 200)
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, student_id AS "studentId", mapping_id AS "mappingId",
                       action, course_id AS "courseId", course_code_snapshot AS "courseCode",
                       course_title_snapshot AS "courseTitle", course_level_snapshot AS level,
                       semester_snapshot AS semester, credit_units_snapshot AS "creditUnits",
                       reason, status, submitted_by AS "submittedBy", submitted_at AS "submittedAt",
                       reviewed_by AS "reviewedBy", reviewed_at AS "reviewedAt",
                       review_reason AS "reviewReason"
                  FROM academic_student_curriculum_exceptions
                 WHERE student_id = %s
                 ORDER BY submitted_at DESC
                """,
                (student_id,),
            )
            return [dict(r) for r in cur.fetchall()]


def submit_student_curriculum_exception(
    student_id: str,
    course_id: str,
    action: str,
    course_code: str,
    course_title: str,
    level: str,
    semester: str,
    credit_units: int,
    submitted_by: str,
    reason: str,
) -> Dict[str, Any]:
    student_id = _req_text(student_id, 'Student ID', 200)
    course_id = _req_text(course_id, 'Course ID', 200)
    submitted_by = _req_text(submitted_by, 'Submitter ID', 200)
    reason = _req_text(reason, 'Exception reason', 500)
    course_code = _req_text(course_code, 'Course code', 80)
    course_title = _req_text(course_title, 'Course title', 250)
    level = _req_text(level, 'Course level', 20)
    semester = _req_text(semester, 'Semester', 30)
    if action not in ('ADD_COURSE', 'EXCLUDE_COURSE'):
        raise ValueError('Exception action must be ADD_COURSE or EXCLUDE_COURSE.')
    if level not in ('ND I', 'ND II'):
        raise ValueError('Only ND I and ND II courses can be used for curriculum exceptions.')
    if semester not in ('First Semester', 'Second Semester'):
        raise ValueError('Course semester is invalid.')
    if not isinstance(credit_units, int) or credit_units <= 0:
        raise ValueError('Course credit units are invalid.')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    'SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))',
                    (f'student-curriculum-exception:{student_id}',),
                )
                cur.execute(
                    """
                    SELECT a.mapping_id, a.programme_id, a.cohort_session
                      FROM student_academic_curriculum_assignments a
                      JOIN academic_curriculum_mappings m ON m.id = a.mapping_id
                     WHERE a.student_id = %s AND a.is_current = TRUE
                       AND m.status = 'APPROVED' AND m.is_current = TRUE
                     FOR UPDATE OF a
                    """,
                    (student_id,),
                )
                current = cur.fetchone()
                if not current:
                    raise ValueError('The student must have a current approved curriculum assignment before submitting an exception.')

                cur.execute(
                    """
                    SELECT id, course_code_snapshot, course_title_snapshot,
                           course_level_snapshot, semester_snapshot, credit_units_snapshot
                      FROM academic_curriculum_mapping_courses
                     WHERE mapping_id = %s AND course_id = %s
                    """,
                    (current['mapping_id'], course_id),
                )
                mapped = cur.fetchone()

                if action == 'EXCLUDE_COURSE':
                    if not mapped:
                        raise ValueError('EXCLUDE_COURSE must reference a compulsory course in the student current curriculum mapping.')
                    if (
                        mapped['course_code_snapshot'] != course_code
                        or mapped['course_title_snapshot'] != course_title
                        or mapped['course_level_snapshot'] != level
                        or mapped['semester_snapshot'] != semester
                        or int(mapped['credit_units_snapshot']) != credit_units
                    ):
                        raise ValueError('Course details do not match the assigned curriculum snapshot.')
                    cur.execute(
                        'SELECT id, is_required FROM student_academic_required_courses WHERE student_id = %s AND course_id = %s FOR UPDATE',
                        (student_id, course_id),
                    )
                    req_course = cur.fetchone()
                    if not req_course or not req_course['is_required']:
                        raise ValueError('The mapped course is not currently an effective requirement for this student.')
                else:
                    if mapped:
                        raise ValueError('ADD_COURSE must be a course not already included in the assigned curriculum.')
                    cur.execute(
                        'SELECT 1 FROM student_academic_required_courses WHERE student_id = %s AND course_id = %s',
                        (student_id, course_id),
                    )
                    if cur.rowcount:
                        raise ValueError('This course already exists in the student requirement snapshot.')

                exception_id = _new_id('student-curriculum-exception')
                cur.execute(
                    """
                    INSERT INTO academic_student_curriculum_exceptions
                      (id, student_id, mapping_id, action, course_id, course_code_snapshot,
                       course_title_snapshot, course_level_snapshot, semester_snapshot,
                       credit_units_snapshot, is_compulsory_snapshot, reason, status, submitted_by)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,TRUE,%s,'SUBMITTED',%s)
                    """,
                    (
                        exception_id, student_id, current['mapping_id'], action, course_id,
                        course_code, course_title, level, semester, credit_units, reason, submitted_by,
                    ),
                )
                cur.execute(
                    """
                    INSERT INTO academic_student_curriculum_exception_reviews
                      (id, exception_id, action, actor_user_id, reason)
                    VALUES (%s,%s,'SUBMITTED',%s,%s)
                    """,
                    (_new_id('exception-review'), exception_id, submitted_by, reason),
                )
            conn.commit()
            return {
                'id': exception_id,
                'studentId': student_id,
                'mappingId': str(current['mapping_id']),
                'action': action,
                'courseId': course_id,
                'status': 'SUBMITTED',
            }
        except Exception:
            conn.rollback()
            raise


def review_student_curriculum_exception(
    exception_id_input: str,
    reviewer_id_input: str,
    decision: str,
    review_reason_input: Optional[str] = None,
) -> Dict[str, Any]:
    exception_id = _req_text(exception_id_input, 'Exception ID', 200)
    reviewer_id = _req_text(reviewer_id_input, 'Reviewer ID', 200)
    if decision not in ('APPROVE', 'REJECT'):
        raise ValueError('Decision must be APPROVE or REJECT.')
    review_reason = (review_reason_input or '').strip() or None
    if decision == 'REJECT' and not review_reason:
        raise ValueError('A reason is required when rejecting an exception.')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    'SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))',
                    (f'student-curriculum-exception-review:{exception_id}',),
                )
                cur.execute('SELECT * FROM academic_student_curriculum_exceptions WHERE id = %s FOR UPDATE', (exception_id,))
                exception = cur.fetchone()
                if not exception:
                    raise ValueError('Curriculum exception not found.')
                if exception['status'] != 'SUBMITTED':
                    raise ValueError('Only a SUBMITTED exception can be reviewed.')
                if exception['submitted_by'] == reviewer_id:
                    raise ValueError('The submitter cannot review their own curriculum exception.')

                next_status = 'APPROVED' if decision == 'APPROVE' else 'REJECTED'
                cur.execute(
                    """
                    UPDATE academic_student_curriculum_exceptions
                       SET status = %s, reviewed_by = %s, reviewed_at = NOW(), review_reason = %s
                     WHERE id = %s
                    """,
                    (next_status, reviewer_id, review_reason, exception_id),
                )
                cur.execute(
                    """
                    INSERT INTO academic_student_curriculum_exception_reviews
                      (id, exception_id, action, actor_user_id, reason)
                    VALUES (%s,%s,%s,%s,%s)
                    """,
                    (_new_id('exception-review'), exception_id, next_status, reviewer_id, review_reason),
                )

                if decision == 'APPROVE' and exception['action'] == 'ADD_COURSE':
                    cur.execute(
                        """
                        SELECT programme_id, cohort_session
                          FROM student_academic_curriculum_assignments
                         WHERE student_id = %s AND mapping_id = %s AND is_current = TRUE
                         FOR UPDATE
                        """,
                        (exception['student_id'], exception['mapping_id']),
                    )
                    assignment = cur.fetchone()
                    if not assignment:
                        raise ValueError('The student curriculum assignment is no longer current; Registry review is required.')
                    cur.execute(
                        """
                        INSERT INTO student_academic_required_courses
                          (id, student_id, programme_id, cohort_session, course_id,
                           course_code_snapshot, course_title_snapshot, course_level_snapshot,
                           semester_snapshot, credit_units_snapshot, is_required, exception_id)
                        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,TRUE,%s)
                        """,
                        (
                            _new_id('student-required-course'), exception['student_id'],
                            assignment['programme_id'], assignment['cohort_session'],
                            exception['course_id'], exception['course_code_snapshot'],
                            exception['course_title_snapshot'], exception['course_level_snapshot'],
                            exception['semester_snapshot'], exception['credit_units_snapshot'], exception_id,
                        ),
                    )

                if decision == 'APPROVE' and exception['action'] == 'EXCLUDE_COURSE':
                    cur.execute(
                        """
                        UPDATE student_academic_required_courses
                           SET is_required = FALSE, exception_id = %s
                         WHERE student_id = %s AND course_id = %s
                           AND mapping_course_id IS NOT NULL AND is_required = TRUE
                         RETURNING id
                        """,
                        (exception_id, exception['student_id'], exception['course_id']),
                    )
                    if cur.rowcount != 1:
                        raise ValueError('The mapped required course could not be excluded; Registry review is required.')

            conn.commit()
            return {
                'exceptionId': exception_id,
                'status': next_status,
                'action': exception['action'],
                'studentId': str(exception['student_id']),
            }
        except Exception:
            conn.rollback()
            raise


def initialize_student_progression_pg(
    student_id: str,
    programme_id: str,
    academic_session: str,
    decided_by: str,
) -> Dict[str, Any]:
    student_id = _req_text(student_id, 'Student ID')
    programme_id = _req_text(programme_id, 'Programme ID')
    academic_session = _req_text(academic_session, 'Academic session')
    decided_by = _req_text(decided_by, 'Decision maker')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))', (f'progression:{student_id}',))
                cur.execute(
                    'SELECT programme_id, current_stage, progression_status, current_session, extension_year FROM student_academic_progression WHERE student_id = %s FOR UPDATE',
                    (student_id,),
                )
                existing = cur.fetchone()
                if existing:
                    if existing['programme_id'] != programme_id:
                        raise ValueError('The existing progression programme does not match the student programme.')
                    conn.commit()
                    return {'created': False, 'progression': dict(existing)}

                cur.execute(
                    """
                    SELECT a.programme_id, COUNT(r.id)::int AS required_count
                      FROM student_academic_curriculum_assignments a
                      LEFT JOIN student_academic_required_courses r
                        ON r.student_id = a.student_id AND r.is_required = TRUE
                     WHERE a.student_id = %s AND a.is_current = TRUE
                     GROUP BY a.programme_id
                    """,
                    (student_id,),
                )
                assignment = cur.fetchone()
                if not assignment:
                    raise ValueError('A current approved curriculum assignment is required before progression can be initialized.')
                if assignment['programme_id'] != programme_id:
                    raise ValueError('The curriculum assignment programme does not match the student programme.')
                if int(assignment['required_count']) < 1:
                    raise ValueError('The student has no effective required-course snapshots.')

                progression_id = _new_id('progression')
                history_id = _new_id('progression-history')
                cur.execute(
                    """
                    INSERT INTO student_academic_progression
                      (id, student_id, programme_id, current_stage, progression_status, current_session, extension_year)
                    VALUES (%s, %s, %s, 'ND_I', 'ACTIVE', %s, 0)
                    """,
                    (progression_id, student_id, programme_id, academic_session),
                )
                cur.execute(
                    """
                    INSERT INTO academic_progression_history
                      (id, student_id, programme_id, from_stage, to_stage, from_status, to_status,
                       academic_session, extension_year, decision_type, outstanding_course_ids,
                       missing_result_course_ids, reason, decided_by, idempotency_key)
                    VALUES (%s, %s, %s, NULL, 'ND_I', NULL, 'ACTIVE', %s, 0, 'INITIAL_RECORD',
                            '[]'::jsonb, '[]'::jsonb, 'Initial ND academic progression record',
                            %s, %s)
                    """,
                    (history_id, student_id, programme_id, academic_session, decided_by, f'progression-initial:{student_id}'),
                )
            conn.commit()
            return {
                'created': True,
                'progression': {
                    'id': progression_id,
                    'student_id': student_id,
                    'programme_id': programme_id,
                    'current_stage': 'ND_I',
                    'progression_status': 'ACTIVE',
                    'current_session': academic_session,
                    'extension_year': 0,
                },
            }
        except Exception:
            conn.rollback()
            raise


def get_academic_result_source_freshness() -> Dict[str, Any]:
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT source_name, last_successful_sync_at, source_watermark,
                       is_complete, failure_reason
                  FROM academic_result_source_sync
                 WHERE id = 'primary'
                """
            )
            row = cur.fetchone()
            if not row:
                raise RuntimeError('Academic result source freshness has not been initialized.')
            last_sync = row['last_successful_sync_at']
            fresh = False
            last_sync_iso = None
            if last_sync is not None:
                if last_sync.tzinfo is None:
                    last_sync = last_sync.replace(tzinfo=timezone.utc)
                last_sync_iso = last_sync.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z')
                age = (datetime.now(timezone.utc) - last_sync.astimezone(timezone.utc)).total_seconds()
                fresh = age <= MAX_SOURCE_AGE_SECONDS
            is_complete = bool(row['is_complete'])
            return {
                'sourceName': str(row['source_name']),
                'lastSuccessfulSyncAt': last_sync_iso,
                'sourceWatermark': str(row['source_watermark']) if row.get('source_watermark') else None,
                'isComplete': is_complete,
                'isFresh': is_complete and fresh,
                'failureReason': str(row['failure_reason']) if row.get('failure_reason') else None,
            }


def list_authoritative_published_academic_results(
    student_id: Optional[str] = None,
    course_id: Optional[str] = None,
    academic_session: Optional[str] = None,
    semester: Optional[str] = None,
) -> Dict[str, Any]:
    freshness = get_academic_result_source_freshness()
    if not freshness['isFresh'] or not freshness['sourceWatermark']:
        raise RuntimeError('AUTHORITATIVE_RESULT_SOURCE_UNAVAILABLE')

    conditions: List[str] = []
    values: List[Any] = []
    if student_id:
        values.append(_req_text(student_id, 'Student ID'))
        conditions.append('student_id = %s')
    if course_id:
        values.append(_req_text(course_id, 'Course ID'))
        conditions.append('course_id = %s')
    if academic_session:
        values.append(_req_text(academic_session, 'Academic session', 40))
        conditions.append('academic_session = %s')
    if semester:
        if semester not in ('First Semester', 'Second Semester'):
            raise ValueError('Semester is invalid.')
        values.append(semester)
        conditions.append('semester = %s')

    where_sql = f"WHERE {' AND '.join(conditions)}" if conditions else ''
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                f"""
                SELECT result_attempt_id, legacy_result_id, student_id, course_id,
                       academic_session, semester, attempt_number, ca_score,
                       exam_score, total_score, grade, grade_point, published_at
                  FROM academic_authoritative_published_results
                  {where_sql}
                 ORDER BY student_id, course_id, academic_session, semester, attempt_number
                """,
                values,
            )
            return {'freshness': freshness, 'results': [dict(r) for r in cur.fetchall()]}


def list_academic_result_attempts(
    student_id: Optional[str] = None,
    course_id: Optional[str] = None,
    academic_session: Optional[str] = None,
    semester: Optional[str] = None,
) -> List[Dict[str, Any]]:
    conditions: List[str] = []
    values: List[Any] = []
    if student_id:
        values.append(_req_text(student_id, 'Student ID'))
        conditions.append('a.student_id = %s')
    if course_id:
        values.append(_req_text(course_id, 'Course ID'))
        conditions.append('a.course_id = %s')
    if academic_session:
        values.append(_req_text(academic_session, 'Academic session', 40))
        conditions.append('a.academic_session = %s')
    if semester:
        if semester not in ('First Semester', 'Second Semester'):
            raise ValueError('Semester is invalid.')
        values.append(semester)
        conditions.append('a.semester = %s')

    where_sql = f"WHERE {' AND '.join(conditions)}" if conditions else ''
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                f"""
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
                  {where_sql}
                 ORDER BY a.student_id, a.course_id, a.academic_session, a.semester, a.attempt_number
                """,
                values,
            )
            return [dict(r) for r in cur.fetchall()]


def append_academic_result_event(
    result_attempt_id: str,
    event_type: str,
    actor_user_id: str,
    idempotency_key: str,
    reason: Optional[str] = None,
) -> Dict[str, Any]:
    result_attempt_id = _req_text(result_attempt_id, 'Result attempt ID')
    actor_user_id = _req_text(actor_user_id, 'Actor ID')
    idempotency_key = _req_text(idempotency_key, 'Idempotency key', 200)
    clean_reason = (reason or '').strip() or None
    if event_type not in ('SUBMITTED', 'VERIFIED', 'APPROVED', 'PUBLISHED', 'INVALIDATED', 'CANCELLED'):
        raise ValueError('Academic result event type is invalid.')
    if event_type in ('INVALIDATED', 'CANCELLED') and not clean_reason:
        raise ValueError('A reason is required to invalidate or cancel a published result.')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    """
                    SELECT id, result_attempt_id, event_type, actor_user_id, reason, created_at
                      FROM academic_result_events
                     WHERE idempotency_key = %s
                    """,
                    (idempotency_key,),
                )
                existing = cur.fetchone()
                if existing:
                    if (
                        existing['result_attempt_id'] != result_attempt_id
                        or existing['event_type'] != event_type
                        or existing['actor_user_id'] != actor_user_id
                        or (existing.get('reason') or None) != clean_reason
                    ):
                        raise ValueError('Idempotency key was already used for a different result event.')
                    conn.commit()
                    return {'created': False, 'event': dict(existing)}

                cur.execute('SELECT id FROM academic_result_attempts WHERE id = %s FOR UPDATE', (result_attempt_id,))
                if not cur.fetchone():
                    raise ValueError('Academic result attempt not found.')

                cur.execute(
                    """
                    INSERT INTO academic_result_events
                      (id, result_attempt_id, event_type, actor_user_id, reason, idempotency_key)
                    VALUES (%s,%s,%s,%s,%s,%s)
                    RETURNING id, result_attempt_id, event_type, actor_user_id, reason, created_at
                    """,
                    (_new_id('result-event'), result_attempt_id, event_type, actor_user_id, clean_reason, idempotency_key),
                )
                inserted = dict(cur.fetchone())
            conn.commit()
            return {'created': True, 'event': inserted}
        except Exception:
            conn.rollback()
            raise


def approve_extension_year_three_management_pass(
    student_id: str,
    academic_session: str,
    approver_user_id: str,
    reason: str,
    outstanding_course_ids: List[str],
    missing_result_course_ids: List[str],
) -> Dict[str, Any]:
    student_id = _req_text(student_id, 'Student ID')
    academic_session = _req_text(academic_session, 'Academic session')
    approver_user_id = _req_text(approver_user_id, 'Approver ID')
    reason = _req_text(reason, 'Management-pass reason')
    outstanding = list(dict.fromkeys(_req_text(c, 'Outstanding course ID') for c in outstanding_course_ids))
    missing = list(dict.fromkeys(_req_text(c, 'Missing-result course ID') for c in missing_result_course_ids))

    if not outstanding:
        raise ValueError('Management pass is available only when required courses remain outstanding.')
    if any(c not in outstanding for c in missing):
        raise ValueError('Missing-result courses must also be listed as outstanding.')

    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        try:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute('SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))', (f'progression:{student_id}',))
                cur.execute('SELECT * FROM student_academic_progression WHERE student_id = %s FOR UPDATE', (student_id,))
                current = cur.fetchone()
                if not current:
                    raise ValueError('Student progression record not found.')
                if (
                    current['current_stage'] != 'EXTENSION_3'
                    or current['progression_status'] != 'EXTENSION'
                    or int(current['extension_year']) != 3
                ):
                    raise ValueError('Management pass is available only to students currently in Extension Year 3.')

                cur.execute(
                    'SELECT course_id, programme_id FROM student_academic_required_courses WHERE student_id = %s AND is_required = TRUE',
                    (student_id,),
                )
                req_rows = cur.fetchall()
                if not req_rows:
                    raise ValueError('No effective required-course snapshots exist for this student.')
                req_ids = {str(r['course_id']) for r in req_rows}
                if any(r['programme_id'] != current['programme_id'] for r in req_rows):
                    raise ValueError('The progression programme does not match the student required-course snapshots.')
                if any(c not in req_ids for c in outstanding):
                    raise ValueError('An outstanding course does not belong to the student required-course snapshots.')

                history_id = _new_id('progression-history')
                key = f'management-pass:{student_id}'
                cur.execute(
                    """
                    INSERT INTO academic_progression_history
                      (id, student_id, programme_id, from_stage, to_stage, from_status, to_status,
                       academic_session, extension_year, decision_type, outstanding_course_ids,
                       missing_result_course_ids, reason, decided_by, approved_by, idempotency_key)
                    VALUES (%s,%s,%s,'EXTENSION_3','GRADUATED','EXTENSION','GRADUATED',
                            %s,3,'MANAGEMENT_APPROVED_PASS',%s::jsonb,%s::jsonb,%s,%s,%s,%s)
                    """,
                    (
                        history_id, student_id, current['programme_id'], academic_session,
                        json.dumps(outstanding), json.dumps(missing), reason, approver_user_id, approver_user_id, key,
                    ),
                )
                cur.execute(
                    """
                    UPDATE student_academic_progression
                       SET current_stage = 'GRADUATED', progression_status = 'GRADUATED',
                           current_session = %s, updated_at = NOW()
                     WHERE student_id = %s
                    """,
                    (academic_session, student_id),
                )
                cur.execute(
                    """
                    INSERT INTO academic_management_pass_approvals
                      (id, student_id, extension_year, approved_by, approval_reason, history_id)
                    VALUES (%s,%s,3,%s,%s,%s)
                    """,
                    (_new_id('management-pass-approval'), student_id, approver_user_id, reason, history_id),
                )
            conn.commit()
            return {
                'studentId': student_id,
                'status': 'GRADUATED',
                'decisionType': 'MANAGEMENT_APPROVED_PASS',
                'historyId': history_id,
            }
        except Exception:
            conn.rollback()
            raise


def get_required_course_ids_for_student_pg(student_id: str) -> List[str]:
    with get_pg_connection() as conn:
        if conn is None:
            raise RuntimeError('PostgreSQL is not configured.')
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                'SELECT course_id FROM student_academic_required_courses WHERE student_id = %s AND is_required = TRUE',
                (student_id,),
            )
            return [str(r['course_id']) for r in cur.fetchall()]
