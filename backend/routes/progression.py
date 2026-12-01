import re
from typing import Any, Dict, List, Optional

from flask import Blueprint, g, jsonify, request

from backend.auth import (
    authenticate_token,
    can_approve_extension_year_three_management_pass,
    can_read_student_academic_record,
    can_submit_own_student_exception,
    require_roles,
)
from backend.db import db
from backend.neon import get_pg_connection
from backend.services.progression import (
    ND_PASS_MARK,
    add_curriculum_course,
    advance_live_student_progression,
    approve_extension_year_three_management_pass,
    assign_student_curriculum,
    create_curriculum_mapping,
    evaluate_course_results,
    evaluate_nd_graduation_eligibility,
    get_curriculum_mapping,
    get_student_curriculum_assignment,
    initialize_student_progression_pg,
    list_authoritative_published_academic_results,
    list_curriculum_mappings,
    list_student_curriculum_exceptions,
    remove_curriculum_course,
    resolve_student_current_stage,
    review_curriculum_mapping,
    review_student_curriculum_exception,
    submit_curriculum_mapping,
    submit_student_curriculum_exception,
)

progression_bp = Blueprint('progression', __name__)

MAPPING_READERS = ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'HOD', 'EXAM_OFFICER')
MAPPING_PREPARERS = ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD', 'REGISTRAR')


def _client_ip() -> str:
    return request.headers.get('X-Forwarded-For', request.remote_addr or 'unknown').split(',')[0].strip()


def _has_programme_scope(user: Optional[Dict[str, Any]], programme_id: str) -> bool:
    if not user:
        return False
    role = user.get('role')
    if role in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR'):
        return True
    state = db.get_state()
    programme = next((p for p in state.get('programmes', []) if p.get('id') == programme_id), None)
    if not programme:
        return False
    if role in ('HOD', 'EXAM_OFFICER'):
        return bool(user.get('departmentId') and user.get('departmentId') == programme.get('departmentId'))
    return False


def _readable_programme_ids(user: Optional[Dict[str, Any]]) -> Optional[List[str]]:
    if not user:
        return []
    role = user.get('role')
    if role in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR'):
        return None
    if role in ('HOD', 'EXAM_OFFICER'):
        dept_id = user.get('departmentId')
        if not dept_id:
            return []
        return [
            p['id']
            for p in db.get_state().get('programmes', [])
            if p.get('departmentId') == dept_id
        ]
    return []


def _send_mapping_error(exc: Exception):
    message = str(exc) or 'The curriculum mapping request could not be completed.'
    not_found = bool(re.search(r'not found|not part of', message, re.IGNORECASE))
    conflict = bool(
        re.search(
            r'only a |only the |cannot |must be |already |current mapping|review their own|at least one|rejection reason',
            message,
            re.IGNORECASE,
        )
    )
    status = 404 if not_found else (409 if conflict else 400)
    return jsonify({'success': False, 'message': message}), status


@progression_bp.get('/students')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR', 'HOD')
def list_progression_students():
    try:
        state = db.get_state()
        actor = g.current_user
        source_students = state.get('students', [])
        if actor.get('role') == 'HOD':
            dept_id = actor.get('departmentId')
            source_students = [s for s in source_students if s.get('departmentId') == dept_id] if dept_id else []

        students = []
        for s in source_students:
            user = next((u for u in state.get('users', []) if u.get('id') == s.get('userId')), None)
            prog = next((p for p in state.get('programmes', []) if p.get('id') == s.get('programmeId')), None)
            dept = next((d for d in state.get('departments', []) if d.get('id') == s.get('departmentId')), None)
            eligibility = evaluate_nd_graduation_eligibility(state, s['id'])
            students.append({
                'id': s['id'],
                'studentId': s['id'],
                'matricNumber': s.get('matricNumber'),
                'fullName': user.get('fullName', 'Unknown Student') if user else 'Unknown Student',
                'programmeId': s.get('programmeId'),
                'programme': prog.get('name', 'Unknown Programme') if prog else 'Unknown Programme',
                'programmeName': prog.get('name', 'Unknown Programme') if prog else 'Unknown Programme',
                'departmentId': s.get('departmentId'),
                'departmentName': dept.get('name', '') if dept else '',
                'level': s.get('level'),
                'stage': eligibility['currentStage'],
                'currentStage': eligibility['currentStage'],
                'status': eligibility['progressionStatus'],
                'progressionStatus': eligibility['progressionStatus'],
                'extensionYear': eligibility['extensionYear'],
                'graduationClass': eligibility.get('graduationClass') or s.get('graduationClass'),
                'academicStatus': s.get('academicStatus'),
                'cgpa': s.get('cgpa'),
                'coursesCount': eligibility['requiredCourseCount'],
                'passedCourseCount': eligibility['passedCourseCount'],
                'outstandingCourseCount': eligibility['outstandingCourseCount'],
                'eligible': eligibility['eligible'],
                'eligibility': eligibility,
            })
        return jsonify({'success': True, 'students': students})
    except Exception:
        return jsonify({'success': False, 'message': 'Failed to load students.'}), 500


@progression_bp.get('/students/<student_id>/eligibility')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR')
def get_student_eligibility(student_id: str):
    try:
        eligibility = evaluate_nd_graduation_eligibility(db.get_state(), student_id)
        return jsonify({'success': True, 'eligibility': eligibility})
    except Exception as exc:
        msg = str(exc) or 'Unable to evaluate eligibility.'
        status = 404 if msg == 'Student record not found.' else 500
        return jsonify({'success': False, 'message': msg}), status


@progression_bp.get('/students/<student_id>/snapshot-eligibility')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR', 'HOD')
def get_student_snapshot_eligibility(student_id: str):
    clean_id = (student_id or '').strip()
    if not clean_id or len(clean_id) > 200:
        return jsonify({'success': False, 'message': 'A valid student ID is required.'}), 400

    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == clean_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    actor = g.current_user
    if actor.get('role') == 'HOD' and actor.get('departmentId') != student.get('departmentId'):
        return jsonify({
            'success': False,
            'message': 'You can only inspect progression eligibility for students in your department.',
        }), 403

    eligibility = evaluate_nd_graduation_eligibility(state, clean_id)
    return jsonify({'success': True, 'eligibility': eligibility})


@progression_bp.get('/students/<student_id>/history')
@authenticate_token
def get_student_progression_history(student_id: str):
    clean_id = (student_id or '').strip()
    if not clean_id or len(clean_id) > 200:
        return jsonify({'success': False, 'message': 'A valid student ID is required.'}), 400

    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == clean_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    user = g.current_user
    if user.get('role') == 'STUDENT' and student.get('userId') != user.get('id'):
        return jsonify({'success': False, 'message': 'You can only view your own academic history.'}), 403

    allowed_staff = {'SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR', 'HOD'}
    if user.get('role') != 'STUDENT' and user.get('role') not in allowed_staff:
        return jsonify({'success': False, 'message': 'Access denied.'}), 403

    current_stage = resolve_student_current_stage(student)
    progression_status = student.get('progressionStatus') or (
        'GRADUATED'
        if current_stage == 'GRADUATED'
        else ('EXTENSION' if current_stage.startswith('EXTENSION_') else 'ACTIVE')
    )
    extension_year = student.get('extensionYear', 0)
    history = sorted(
        [h for h in (state.get('progressionHistory') or []) if h.get('studentId') == clean_id],
        key=lambda item: item.get('sequence', 0),
    )

    return jsonify({
        'success': True,
        'studentId': clean_id,
        'matricNumber': student.get('matricNumber'),
        'currentStage': current_stage,
        'progressionStatus': progression_status,
        'currentSession': student.get('progressionSession') or state.get('settings', {}).get('currentSession'),
        'extensionYear': extension_year,
        'graduationClass': student.get('graduationClass') or None,
        'lastUpdated': history[-1].get('date') if history else None,
        'history': history,
    })


@progression_bp.post('/students/<student_id>/curriculum-assignment')
@authenticate_token
@require_roles('INSTITUTION_ADMIN', 'REGISTRAR')
def post_student_curriculum_assignment(student_id: str):
    clean_id = (student_id or '').strip()
    if not clean_id or len(clean_id) > 200:
        return jsonify({'success': False, 'message': 'A valid student ID is required.'}), 400

    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == clean_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    programme = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    if not programme or programme.get('qualification') != 'ND':
        return jsonify({
            'success': False,
            'message': 'Automated curriculum assignment currently supports National Diploma students only.',
        }), 422

    if not student.get('sessionAdmitted') or not student.get('programmeId'):
        return jsonify({
            'success': False,
            'message': 'The student programme and admission cohort must be complete before curriculum assignment.',
        }), 422

    actor = g.current_user
    try:
        result = assign_student_curriculum(
            student_id=student['id'],
            programme_id=student['programmeId'],
            cohort_session=student['sessionAdmitted'],
            assigned_by=actor['id'],
        )
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action=(
                'STUDENT_CURRICULUM_ASSIGNMENT_REVIEW_REQUIRED'
                if result.get('status') == 'REVIEW_REQUIRED'
                else 'STUDENT_CURRICULUM_ASSIGNED'
            ),
            resource='STUDENT_ACADEMIC_CURRICULUM',
            details={
                'studentId': student['id'],
                'programmeId': student['programmeId'],
                'cohortSession': student['sessionAdmitted'],
                'assignmentId': result.get('assignmentId'),
                'mappingId': result.get('mappingId'),
                'status': result.get('status'),
            },
            ip_address=_client_ip(),
        )
        status_code = 202 if result.get('status') == 'REVIEW_REQUIRED' else 200
        return jsonify({'success': True, 'assignment': result}), status_code
    except Exception as exc:
        msg = str(exc)
        if re.search(r'already has a curriculum assignment|existing student assignment|no compulsory course snapshots', msg, re.IGNORECASE):
            return jsonify({'success': False, 'message': msg}), 409
        return jsonify({
            'success': False,
            'message': 'Curriculum assignment could not be completed. No partial assignment was committed; verify the temporary database and review the assignment constraints.',
        }), 503


@progression_bp.get('/students/<student_id>/curriculum-assignment')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR', 'HOD', 'EXAM_OFFICER', 'STUDENT')
def get_student_curriculum_assignment_route(student_id: str):
    clean_id = (student_id or '').strip()
    if not clean_id or len(clean_id) > 200:
        return jsonify({'success': False, 'message': 'A valid student ID is required.'}), 400

    student = next((s for s in db.get_state().get('students', []) if s.get('id') == clean_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    actor = g.current_user
    if not can_read_student_academic_record(actor, student):
        return jsonify({'success': False, 'message': 'You do not have access to this student academic record.'}), 403

    try:
        result = get_student_curriculum_assignment(clean_id)
        if actor.get('role') == 'STUDENT':
            return jsonify({
                'success': True,
                'assignment': result.get('assignment'),
                'courses': result.get('courses') or [],
            })
        return jsonify({'success': True, **result})
    except Exception:
        return jsonify({
            'success': False,
            'message': 'Student curriculum assignment data is unavailable. Confirm that migration 006 is installed in the target environment.',
        }), 503


@progression_bp.get('/students/<student_id>/curriculum-exceptions')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR', 'HOD', 'EXAM_OFFICER', 'STUDENT')
def get_student_curriculum_exceptions_route(student_id: str):
    clean_id = (student_id or '').strip()
    student = next((s for s in db.get_state().get('students', []) if s.get('id') == clean_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404
    if not can_read_student_academic_record(g.current_user, student):
        return jsonify({'success': False, 'message': 'You do not have access to this student academic record.'}), 403
    try:
        exceptions = list_student_curriculum_exceptions(clean_id)
        return jsonify({'success': True, 'exceptions': exceptions})
    except Exception:
        return jsonify({
            'success': False,
            'message': 'Curriculum exception data is unavailable. Confirm that migration 006 is installed.',
        }), 503


@progression_bp.post('/students/<student_id>/curriculum-exceptions')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'STUDENT')
def post_student_curriculum_exception_route(student_id: str):
    clean_id = (student_id or '').strip()
    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == clean_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    actor = g.current_user
    if not can_submit_own_student_exception(actor, student):
        return jsonify({'success': False, 'message': 'Students may submit exceptions only for their own academic record.'}), 403

    programme = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    if not programme or programme.get('qualification') != 'ND':
        return jsonify({'success': False, 'message': 'Curriculum exceptions currently support National Diploma students only.'}), 422

    body = request.get_json(silent=True) or {}
    action = body.get('action')
    course_id = body.get('courseId', '').strip() if isinstance(body.get('courseId'), str) else ''
    reason = body.get('reason', '').strip() if isinstance(body.get('reason'), str) else ''
    if action not in ('ADD_COURSE', 'EXCLUDE_COURSE') or not course_id or not reason:
        return jsonify({'success': False, 'message': 'Action, course ID and reason are required.'}), 400

    course = next((c for c in state.get('courses', []) if c.get('id') == course_id), None)
    if not course:
        return jsonify({'success': False, 'message': 'Course was not found in the institutional catalogue.'}), 404
    if not course.get('isCompulsory') or course.get('level') not in ('ND I', 'ND II'):
        return jsonify({'success': False, 'message': 'Only compulsory ND I or ND II courses can be used for a curriculum exception.'}), 422
    if course.get('programmeId') and course.get('programmeId') != student.get('programmeId'):
        return jsonify({'success': False, 'message': 'The selected course belongs to a different programme.'}), 422
    if not course.get('programmeId') and course.get('departmentId') != student.get('departmentId'):
        return jsonify({'success': False, 'message': 'The selected course is not assigned to the student programme or department.'}), 422

    try:
        result = submit_student_curriculum_exception(
            student_id=clean_id,
            course_id=course['id'],
            action=action,
            course_code=course['code'],
            course_title=course['title'],
            level=course['level'],
            semester=course['semester'],
            credit_units=int(course.get('creditUnits', 3)),
            submitted_by=actor['id'],
            reason=reason,
        )
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action='STUDENT_CURRICULUM_EXCEPTION_SUBMITTED',
            resource='STUDENT_ACADEMIC_CURRICULUM',
            details={'studentId': clean_id, 'exceptionId': result['id'], 'action': action, 'courseId': course_id},
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, 'exception': result}), 201
    except Exception as exc:
        msg = str(exc) or 'Curriculum exception could not be submitted.'
        conflict = bool(re.search(r'already|must have|not currently|not already|no longer current', msg, re.IGNORECASE))
        return jsonify({'success': False, 'message': msg}), (409 if conflict else 400)


@progression_bp.post('/curriculum-exceptions/<exception_id>/review')
@authenticate_token
@require_roles('REGISTRAR', 'SUPER_ADMIN')
def post_review_curriculum_exception(exception_id: str):
    body = request.get_json(silent=True) or {}
    decision = body.get('decision')
    reason = body.get('reason').strip() if isinstance(body.get('reason'), str) else None
    if decision not in ('APPROVE', 'REJECT'):
        return jsonify({'success': False, 'message': 'Decision must be APPROVE or REJECT.'}), 400
    if decision == 'REJECT' and not reason:
        return jsonify({'success': False, 'message': 'A reason is required when rejecting an exception.'}), 400

    actor = g.current_user
    try:
        result = review_student_curriculum_exception(exception_id, actor['id'], decision, reason)
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action=(
                'STUDENT_CURRICULUM_EXCEPTION_APPROVED'
                if decision == 'APPROVE'
                else 'STUDENT_CURRICULUM_EXCEPTION_REJECTED'
            ),
            resource='STUDENT_ACADEMIC_CURRICULUM',
            details={
                'exceptionId': result['exceptionId'],
                'studentId': result['studentId'],
                'decision': decision,
                'action': result['action'],
                'reason': reason if decision == 'REJECT' else None,
            },
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, 'result': result})
    except Exception as exc:
        msg = str(exc) or 'Curriculum exception review could not be completed.'
        not_found = bool(re.search(r'not found', msg, re.IGNORECASE))
        conflict = bool(re.search(r'only a |cannot |no longer current|could not be excluded', msg, re.IGNORECASE))
        return jsonify({'success': False, 'message': msg}), (404 if not_found else (409 if conflict else 400))


@progression_bp.post('/students/<student_id>/progression/initialize')
@authenticate_token
@require_roles('INSTITUTION_ADMIN', 'REGISTRAR')
def post_initialize_student_progression(student_id: str):
    clean_id = (student_id or '').strip()
    body = request.get_json(silent=True) or {}
    academic_session = body.get('academicSession', '').strip() if isinstance(body.get('academicSession'), str) else ''
    if not clean_id or not academic_session:
        return jsonify({'success': False, 'message': 'Student ID and academic session are required.'}), 400

    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == clean_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    programme = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    if not programme or programme.get('qualification') != 'ND':
        return jsonify({'success': False, 'message': 'Progression currently supports National Diploma students only.'}), 422

    actor = g.current_user
    try:
        result = initialize_student_progression_pg(
            student_id=clean_id,
            programme_id=student['programmeId'],
            academic_session=academic_session,
            decided_by=actor['id'],
        )
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action=(
                'STUDENT_PROGRESSION_INITIALIZED'
                if result.get('created')
                else 'STUDENT_PROGRESSION_ALREADY_INITIALIZED'
            ),
            resource='STUDENT_ACADEMIC_PROGRESSION',
            details={'studentId': clean_id, 'academicSession': academic_session, 'created': result.get('created')},
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, **result}), (201 if result.get('created') else 200)
    except Exception as exc:
        msg = str(exc) or 'Progression could not be initialized.'
        status = 409 if re.search(r'required|assignment|programme|snapshots', msg, re.IGNORECASE) else 503
        return jsonify({'success': False, 'message': msg}), status


def _handle_live_progression_advance(student_id: str):
    clean_id = (student_id or '').strip()
    body = request.get_json(silent=True) or {}
    academic_session = body.get('academicSession', '').strip() if isinstance(body.get('academicSession'), str) else ''
    if not clean_id or not academic_session:
        return jsonify({'success': False, 'message': 'Student ID and academic session are required.'}), 400

    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == clean_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    actor = g.current_user
    if actor.get('role') == 'HOD' and actor.get('departmentId') != student.get('departmentId'):
        return jsonify({'success': False, 'message': 'You can only advance students within your department.'}), 403

    try:
        outcome = advance_live_student_progression(
            state,
            clean_id,
            academic_session,
            f"{actor['fullName']} ({actor['role']})",
        )
        decision = outcome['decision']
        eligibility = outcome['eligibility']
        db.save_state()
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action='STUDENT_PROGRESSION_DECISION_RECORDED',
            resource='STUDENT_ACADEMIC_PROGRESSION',
            details={
                'studentId': clean_id,
                'academicSession': academic_session,
                'fromStage': decision['fromStage'],
                'toStage': decision['toStage'],
                'decisionType': decision['decisionType'],
                'graduationClass': decision.get('graduationClass'),
                'outstandingCourseCount': len(decision.get('outstandingCourseIds', [])),
                'historyId': decision['historyId'],
            },
            ip_address=_client_ip(),
        )
        return jsonify({
            'success': True,
            'decision': decision,
            'progression': decision,
            'eligibility': eligibility,
        })
    except Exception as exc:
        msg = str(exc) or 'Progression decision could not be recorded.'
        conflict = bool(re.search(r'already|graduated|withdrawn|supports', msg, re.IGNORECASE))
        return jsonify({'success': False, 'message': msg}), (409 if conflict else 400)


@progression_bp.post('/students/<student_id>/advance')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR')
def post_advance_student(student_id: str):
    return _handle_live_progression_advance(student_id)


@progression_bp.post('/students/<student_id>/progression/advance')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'RECTOR')
def post_progression_advance_student(student_id: str):
    return _handle_live_progression_advance(student_id)


@progression_bp.post('/students/<student_id>/progression/management-pass')
@authenticate_token
def post_management_pass(student_id: str):
    actor = g.current_user
    if not can_approve_extension_year_three_management_pass(actor):
        return jsonify({
            'success': False,
            'message': 'Only the Rector or SUPER_ADMIN may approve an Extension Year 3 management pass.',
        }), 403

    clean_id = (student_id or '').strip()
    body = request.get_json(silent=True) or {}
    academic_session = body.get('academicSession', '').strip() if isinstance(body.get('academicSession'), str) else ''
    reason = body.get('reason', '').strip() if isinstance(body.get('reason'), str) else ''
    if not clean_id or not academic_session or not reason:
        return jsonify({
            'success': False,
            'message': 'Student ID, academic session and approval reason are required.',
        }), 400

    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == clean_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    prog = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    if not prog or prog.get('qualification') != 'ND':
        return jsonify({'success': False, 'message': 'Management pass currently supports National Diploma students only.'}), 422

    try:
        with get_pg_connection() as conn:
            if conn is None:
                raise RuntimeError('PostgreSQL is not configured.')
            with conn.cursor() as cur:
                cur.execute(
                    'SELECT course_id FROM student_academic_required_courses WHERE student_id = %s AND is_required = TRUE',
                    (clean_id,),
                )
                req_rows = cur.fetchall()
        if not req_rows:
            return jsonify({'success': False, 'message': 'No effective required-course snapshots exist for this student.'}), 409

        authoritative = list_authoritative_published_academic_results(student_id=clean_id)
        outstanding_course_ids: List[str] = []
        missing_result_course_ids: List[str] = []

        for row in req_rows:
            cid = str(row[0])
            course_results = [
                {
                    'status': 'PUBLISHED',
                    'totalScore': item['total_score'],
                    'grade': item['grade'],
                    'session': item['academic_session'],
                    'semester': item['semester'],
                }
                for item in authoritative['results']
                if item['course_id'] == cid
            ]
            evaluation = evaluate_course_results(course_results, ND_PASS_MARK)
            if evaluation['status'] != 'PASSED':
                outstanding_course_ids.append(cid)
                if evaluation['status'] in ('MISSING_RESULT', 'UNPUBLISHED_RESULT'):
                    missing_result_course_ids.append(cid)

        if not outstanding_course_ids:
            return jsonify({
                'success': False,
                'message': 'All effective required courses have published passing results; use normal academic clearance instead.',
            }), 409

        result = approve_extension_year_three_management_pass(
            student_id=clean_id,
            academic_session=academic_session,
            approver_user_id=actor['id'],
            reason=reason,
            outstanding_course_ids=outstanding_course_ids,
            missing_result_course_ids=missing_result_course_ids,
        )
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action='STUDENT_EXTENSION_YEAR_THREE_MANAGEMENT_PASS_APPROVED',
            resource='STUDENT_ACADEMIC_PROGRESSION',
            details={
                'studentId': clean_id,
                'academicSession': academic_session,
                'historyId': result['historyId'],
                'reason': reason,
                'actorRole': actor['role'],
                'actingOnBehalfOf': 'RECTOR' if actor['role'] == 'SUPER_ADMIN' else None,
            },
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, 'progression': result})
    except Exception as exc:
        msg = str(exc) or 'Management pass could not be approved.'
        conflict = bool(re.search(r'not found|programme|only to students|only be available|Extension Year 3|outstanding course', msg, re.IGNORECASE))
        return jsonify({'success': False, 'message': msg}), (409 if conflict else 503)


# ==================== CURRICULUM MAPPING ROUTES (/curriculum/*) ====================


@progression_bp.get('/curriculum/mappings')
@authenticate_token
@require_roles(*MAPPING_READERS)
def get_curriculum_mappings_route():
    try:
        programme_id = request.args.get('programmeId', '').strip() or None
        cohort_session = request.args.get('cohortSession', '').strip() or None
        scoped_ids = _readable_programme_ids(g.current_user)
        if scoped_ids is not None:
            if programme_id and programme_id not in scoped_ids:
                return jsonify({'success': False, 'message': 'You do not have read access to this programme.'}), 403
            if len(scoped_ids) == 0:
                return jsonify({'success': True, 'mappings': []})
            mappings = list_curriculum_mappings(
                programme_id=programme_id,
                programme_ids=None if programme_id else scoped_ids,
                cohort_session=cohort_session,
            )
            return jsonify({'success': True, 'mappings': mappings})
        mappings = list_curriculum_mappings(programme_id=programme_id, cohort_session=cohort_session)
        return jsonify({'success': True, 'mappings': mappings})
    except Exception:
        return jsonify({
            'success': False,
            'message': 'Curriculum mapping storage is unavailable. Confirm that migration 006 has been installed in the target environment.',
        }), 503


@progression_bp.get('/curriculum/mappings/<mapping_id>')
@authenticate_token
@require_roles(*MAPPING_READERS)
def get_curriculum_mapping_route(mapping_id: str):
    try:
        mapping = get_curriculum_mapping(mapping_id)
        if not mapping:
            return jsonify({'success': False, 'message': 'Curriculum mapping not found.'}), 404
        if not _has_programme_scope(g.current_user, mapping['programmeId']):
            return jsonify({'success': False, 'message': 'You do not have read access to this programme.'}), 403
        return jsonify({'success': True, 'mapping': mapping})
    except Exception:
        return jsonify({
            'success': False,
            'message': 'Curriculum mapping storage is unavailable. Confirm that migration 006 has been installed in the target environment.',
        }), 503


@progression_bp.post('/curriculum/mappings')
@authenticate_token
@require_roles(*MAPPING_PREPARERS)
def post_curriculum_mapping_route():
    body = request.get_json(silent=True) or {}
    programme_id = body.get('programmeId', '').strip() if isinstance(body.get('programmeId'), str) else ''
    cohort_session = body.get('cohortSession', '').strip() if isinstance(body.get('cohortSession'), str) else ''
    if not programme_id or not cohort_session:
        return jsonify({'success': False, 'message': 'Programme ID and cohort session are required.'}), 400

    state = db.get_state()
    programme = next((p for p in state.get('programmes', []) if p.get('id') == programme_id), None)
    if not programme:
        return jsonify({'success': False, 'message': 'Programme not found in the institutional catalogue.'}), 404
    if not _has_programme_scope(g.current_user, programme_id):
        return jsonify({'success': False, 'message': 'You do not have academic authority over this programme.'}), 403

    actor = g.current_user
    try:
        mapping = create_curriculum_mapping(programme_id, cohort_session, actor['id'])
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action='CURRICULUM_MAPPING_CREATED',
            resource='ACADEMIC_CURRICULUM_MAPPING',
            details={'mappingId': mapping['id'], 'programmeId': programme_id, 'cohortSession': cohort_session, 'version': mapping['version']},
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, 'mapping': mapping}), 201
    except Exception as exc:
        return _send_mapping_error(exc)


@progression_bp.post('/curriculum/mappings/<mapping_id>/courses')
@authenticate_token
@require_roles(*MAPPING_PREPARERS)
def post_curriculum_mapping_course_route(mapping_id: str):
    body = request.get_json(silent=True) or {}
    course_id = body.get('courseId', '').strip() if isinstance(body.get('courseId'), str) else ''
    if not course_id:
        return jsonify({'success': False, 'message': 'Course ID is required.'}), 400

    try:
        mapping = get_curriculum_mapping(mapping_id)
        if not mapping:
            return jsonify({'success': False, 'message': 'Curriculum mapping not found.'}), 404
        if not _has_programme_scope(g.current_user, mapping['programmeId']):
            return jsonify({'success': False, 'message': 'You do not have academic authority over this programme.'}), 403
        if mapping.get('status') != 'DRAFT':
            return jsonify({'success': False, 'message': 'Courses can only be changed while a mapping is in DRAFT status.'}), 409

        state = db.get_state()
        programme = next((p for p in state.get('programmes', []) if p.get('id') == mapping['programmeId']), None)
        course = next((c for c in state.get('courses', []) if c.get('id') == course_id), None)
        if not programme or not course:
            return jsonify({'success': False, 'message': 'Programme or course was not found in the institutional catalogue.'}), 404

        structure = programme.get('academicStructure')
        if not isinstance(structure, dict) or not isinstance(structure.get('stages'), list) or len(structure['stages']) == 0:
            return jsonify({'success': False, 'message': 'Configure the programme academic stages and periods before creating curriculum mappings.'}), 422

        stage_code = body.get('stageCode', '').strip() if isinstance(body.get('stageCode'), str) else ''
        period_code = body.get('periodCode', '').strip() if isinstance(body.get('periodCode'), str) else ''
        classification = body.get('classification', '').strip().upper() if isinstance(body.get('classification'), str) else ''
        if not stage_code or not period_code:
            return jsonify({'success': False, 'message': 'Stage code and period code are required.'}), 400
        if classification not in ('COMPULSORY', 'ELECTIVE', 'OPTIONAL'):
            return jsonify({'success': False, 'message': 'Classification must be COMPULSORY, ELECTIVE or OPTIONAL.'}), 400

        stage = next((st for st in structure['stages'] if st.get('code') == stage_code), None)
        if not stage:
            return jsonify({'success': False, 'message': 'The selected stage is not configured for this programme.'}), 422
        period = next((pr for pr in stage.get('periods', []) if pr.get('code') == period_code), None)
        if not period:
            return jsonify({'success': False, 'message': 'The selected period is not configured within the selected stage.'}), 422

        if course.get('programmeId') and course.get('programmeId') != programme['id']:
            return jsonify({'success': False, 'message': 'The selected course belongs to a different programme.'}), 422
        if not course.get('programmeId') and course.get('departmentId') != programme.get('departmentId'):
            return jsonify({'success': False, 'message': 'The selected course is not assigned to this programme or its department.'}), 422

        legacy_level = course.get('level') if (stage.get('label') in ('ND I', 'ND II') and course.get('level') == stage.get('label')) else None
        legacy_semester = (
            course.get('semester')
            if (period.get('label') in ('First Semester', 'Second Semester') and course.get('semester') == period.get('label'))
            else None
        )

        result = add_curriculum_course(mapping_id, {
            'courseId': course['id'],
            'courseCode': course['code'],
            'courseTitle': course['title'],
            'stageCode': stage['code'],
            'stageLabel': stage['label'],
            'periodCode': period['code'],
            'periodLabel': period['label'],
            'classification': classification,
            'legacyLevel': legacy_level,
            'legacySemester': legacy_semester,
            'creditUnits': course.get('creditUnits', 3),
        })
        actor = g.current_user
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action='CURRICULUM_MAPPING_COURSE_ADDED',
            resource='ACADEMIC_CURRICULUM_MAPPING',
            details={'mappingId': mapping['id'], 'courseId': course['id'], 'courseCode': course['code']},
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, 'course': result}), 201
    except Exception as exc:
        return _send_mapping_error(exc)


@progression_bp.delete('/curriculum/mappings/<mapping_id>/courses/<course_id>')
@authenticate_token
@require_roles(*MAPPING_PREPARERS)
def delete_curriculum_mapping_course_route(mapping_id: str, course_id: str):
    try:
        mapping = get_curriculum_mapping(mapping_id)
        if not mapping:
            return jsonify({'success': False, 'message': 'Curriculum mapping not found.'}), 404
        if not _has_programme_scope(g.current_user, mapping['programmeId']):
            return jsonify({'success': False, 'message': 'You do not have academic authority over this programme.'}), 403
        result = remove_curriculum_course(mapping_id, course_id)
        actor = g.current_user
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action='CURRICULUM_MAPPING_COURSE_REMOVED',
            resource='ACADEMIC_CURRICULUM_MAPPING',
            details={'mappingId': mapping_id, 'courseId': course_id},
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, 'result': result})
    except Exception as exc:
        return _send_mapping_error(exc)


@progression_bp.post('/curriculum/mappings/<mapping_id>/submit')
@authenticate_token
@require_roles(*MAPPING_PREPARERS)
def post_submit_curriculum_mapping_route(mapping_id: str):
    try:
        mapping = get_curriculum_mapping(mapping_id)
        if not mapping:
            return jsonify({'success': False, 'message': 'Curriculum mapping not found.'}), 404
        if not _has_programme_scope(g.current_user, mapping['programmeId']):
            return jsonify({'success': False, 'message': 'You do not have academic authority over this programme.'}), 403
        actor = g.current_user
        result = submit_curriculum_mapping(mapping_id, actor['id'])
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action='CURRICULUM_MAPPING_SUBMITTED',
            resource='ACADEMIC_CURRICULUM_MAPPING',
            details={'mappingId': mapping_id},
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, 'result': result})
    except Exception as exc:
        return _send_mapping_error(exc)


@progression_bp.post('/curriculum/mappings/<mapping_id>/review')
@authenticate_token
@require_roles('REGISTRAR', 'SUPER_ADMIN')
def post_review_curriculum_mapping_route(mapping_id: str):
    body = request.get_json(silent=True) or {}
    decision = body.get('decision')
    reason = body.get('reason').strip() if isinstance(body.get('reason'), str) else None
    if decision not in ('APPROVE', 'REJECT'):
        return jsonify({'success': False, 'message': 'Decision must be APPROVE or REJECT.'}), 400
    if decision == 'REJECT' and not reason:
        return jsonify({'success': False, 'message': 'A reason is required when rejecting a mapping.'}), 400

    actor = g.current_user
    try:
        result = review_curriculum_mapping(mapping_id, actor['id'], decision, reason)
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action='CURRICULUM_MAPPING_APPROVED' if decision == 'APPROVE' else 'CURRICULUM_MAPPING_REJECTED',
            resource='ACADEMIC_CURRICULUM_MAPPING',
            details={
                'mappingId': mapping_id,
                'decision': decision,
                'reason': reason if decision == 'REJECT' else None,
                'isCurrent': result.get('isCurrent'),
            },
            ip_address=_client_ip(),
        )
        return jsonify({'success': True, 'result': result})
    except Exception as exc:
        return _send_mapping_error(exc)
