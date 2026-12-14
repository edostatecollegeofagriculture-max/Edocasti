import math
import random
import re
import time
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List

from flask import g, jsonify, request

from backend.auth import (
    authenticate_token,
    can_exam_officer_moderate_result,
    can_hod_approve_result,
    is_hod_approved_for_publication,
    require_roles,
)
from backend.db import compute_grade_and_points, db, utc_now_iso
from backend.routes.api_core import api_bp, client_ip
from backend.services.acceptance_fee import (
    has_student_paid_acceptance_fee,
    resolve_acceptance_fee_amount,
    settle_student_acceptance_fee_mock,
)
from backend.services.progression import (
    append_academic_result_event,
    compute_honours_class_from_cgpa,
    evaluate_nd_graduation_eligibility,
    list_academic_result_attempts,
)


# ==================== COURSE REGISTRATION ====================


@api_bp.get('/registrations')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD', 'LECTURER')
def get_registrations():
    session = request.args.get('session')
    semester = request.args.get('semester')
    student_id = request.args.get('studentId')
    state = db.get_state()
    regs = state.get('registrations', [])
    actor = g.current_user
    role = actor.get('role')

    if role == 'HOD':
        dept_id = actor.get('departmentId')
        dept_course_ids = {c['id'] for c in state.get('courses', []) if c.get('departmentId') == dept_id}
        if dept_id:
            filtered = []
            for r in regs:
                reg_student = next((s for s in state.get('students', []) if s.get('id') == r.get('studentId')), None)
                if (reg_student and reg_student.get('departmentId') == dept_id) or all(
                    cid in dept_course_ids for cid in r.get('courseIds', [])
                ):
                    filtered.append(r)
            regs = filtered
        else:
            regs = []

    if role == 'LECTURER':
        assigned_course_ids = {c['id'] for c in state.get('courses', []) if c.get('lecturerId') == actor['id']}
        regs = [
            {**r, 'courseIds': [cid for cid in r.get('courseIds', []) if cid in assigned_course_ids]}
            for r in regs
            if r.get('status') == 'APPROVED_BY_HOD' and any(cid in assigned_course_ids for cid in r.get('courseIds', []))
        ]

    if session:
        regs = [r for r in regs if r.get('session') == session]
    if semester:
        regs = [r for r in regs if r.get('semester') == semester]
    if student_id:
        regs = [r for r in regs if r.get('studentId') == student_id]

    enriched = []
    for reg in regs:
        student = next((s for s in state.get('students', []) if s.get('id') == reg.get('studentId')), None)
        usr = next((u for u in state.get('users', []) if u.get('id') == student.get('userId')), None) if student else None
        courses = []
        for cid in reg.get('courseIds', []):
            c = next((item for item in state.get('courses', []) if item.get('id') == cid), None)
            if c:
                courses.append({
                    'id': c['id'],
                    'code': c['code'],
                    'title': c['title'],
                    'creditUnits': c['creditUnits'],
                    'level': c['level'],
                    'semester': c['semester'],
                    'lecturerName': c.get('lecturerName'),
                })
        prog = next((p for p in state.get('programmes', []) if p.get('id') == (student.get('programmeId') if student else None)), None)
        dept = next((d for d in state.get('departments', []) if d.get('id') == (student.get('departmentId') if student else None)), None)
        enriched.append({
            **reg,
            'studentName': usr.get('fullName', 'Unknown Student') if usr else 'Unknown Student',
            'matricNumber': student.get('matricNumber', '') if student else '',
            'programmeName': prog.get('name', '') if prog else '',
            'departmentName': dept.get('name', '') if dept else '',
            'courses': courses,
        })
    return jsonify({'success': True, 'registrations': enriched})


@api_bp.get('/registrations/my-registration')
@authenticate_token
def get_my_registration():
    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('userId') == g.current_user['id']), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    q_sem = request.args.get('semester', '').strip()
    target_semester = q_sem or state.get('settings', {}).get('currentSemester', 'First Semester')
    current_session = state.get('settings', {}).get('currentSession')
    student_regs = [
        r
        for r in state.get('registrations', [])
        if r.get('studentId') == student['id'] and r.get('session') == current_session
    ]
    reg = next((r for r in student_regs if r.get('semester') == target_semester), None)
    return jsonify({'success': True, 'registration': reg, 'registrations': student_regs})


@api_bp.post('/registrations/register')
@authenticate_token
def register_courses():
    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('userId') == g.current_user['id']), None)
    if not student:
        return jsonify({'success': False, 'message': 'Only active students can register courses.'}), 403

    body = request.get_json(silent=True) or {}
    course_ids = body.get('courseIds')
    sem = body.get('semester')
    target_semester = (
        sem.strip()
        if isinstance(sem, str) and sem.strip() in ('First Semester', 'Second Semester')
        else state.get('settings', {}).get('currentSemester', 'First Semester')
    )
    if not isinstance(course_ids, list) or len(course_ids) == 0:
        return jsonify({'success': False, 'message': 'Must select at least one course.'}), 400

    unique_ids = list(dict.fromkeys(str(cid) for cid in course_ids))
    courses = [c for c in state.get('courses', []) if c.get('id') in unique_ids]
    if len(courses) != len(unique_ids):
        return jsonify({'success': False, 'message': 'One or more selected courses are invalid.'}), 400

    wrong_prog = next((c for c in courses if c.get('programmeId') and c.get('programmeId') != student.get('programmeId')), None)
    if wrong_prog:
        return jsonify({
            'success': False,
            'message': f"Course {wrong_prog['code']} does not belong to your programme.",
        }), 400

    wrong_sem = next((c for c in courses if c.get('semester') != target_semester), None)
    if wrong_sem:
        return jsonify({
            'success': False,
            'message': f"Course {wrong_sem['code']} belongs to {wrong_sem['semester']}, not {target_semester}.",
        }), 400

    total_credits = sum(int(c.get('creditUnits', 0)) for c in courses)
    current_session = state.get('settings', {}).get('currentSession')
    regs = state.setdefault('registrations', [])
    existing = next(
        (
            r
            for r in regs
            if r.get('studentId') == student['id']
            and r.get('session') == current_session
            and r.get('semester') == target_semester
        ),
        None,
    )
    if existing and existing.get('status') != 'REJECTED':
        return jsonify({
            'success': False,
            'message': f'Your {target_semester} course registration has already been submitted. It cannot be changed unless rejected by your HOD.',
            'registration': existing,
        }), 409

    reg_data = {
        'id': existing['id'] if existing else f'reg-{int(time.time() * 1000)}',
        'studentId': student['id'],
        'session': current_session,
        'semester': target_semester,
        'level': student.get('level'),
        'courseIds': unique_ids,
        'totalCredits': total_credits,
        'status': 'SUBMITTED',
        'createdAt': utc_now_iso(),
    }
    if existing:
        idx = next(i for i, r in enumerate(regs) if r.get('id') == existing['id'])
        regs[idx] = reg_data
    else:
        regs.append(reg_data)

    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='COURSE_REGISTRATION_SUBMITTED',
        resource='REGISTRATION',
        details={'semester': target_semester, 'totalCredits': total_credits, 'coursesCount': len(unique_ids)},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'registration': reg_data})


def _hod_can_access_reg(state: Dict[str, Any], actor: Dict[str, Any], reg: Dict[str, Any]) -> bool:
    dept_id = actor.get('departmentId')
    if not dept_id:
        return False
    reg_student = next((s for s in state.get('students', []) if s.get('id') == reg.get('studentId')), None)
    allowed_course_ids = {c['id'] for c in state.get('courses', []) if c.get('departmentId') == dept_id}
    return bool(
        (reg_student and reg_student.get('departmentId') == dept_id)
        or all(cid in allowed_course_ids for cid in reg.get('courseIds', []))
    )


@api_bp.patch('/registrations/<reg_id>/approve')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD')
def approve_registration(reg_id: str):
    state = db.get_state()
    reg = next((r for r in state.get('registrations', []) if r.get('id') == reg_id), None)
    if not reg:
        return jsonify({'success': False, 'message': 'Registration not found.'}), 404

    actor = g.current_user
    if actor.get('role') == 'HOD' and not _hod_can_access_reg(state, actor, reg):
        return jsonify({'success': False, 'message': 'You can only approve registrations for your department.'}), 403
    if reg.get('status') == 'APPROVED_BY_HOD':
        return jsonify({'success': False, 'message': 'This registration has already been approved.'}), 409
    if reg.get('status') != 'SUBMITTED':
        return jsonify({'success': False, 'message': 'Only submitted registrations can be approved.'}), 400

    reg['status'] = 'APPROVED_BY_HOD'
    reg['approvedAt'] = utc_now_iso()
    reg['approvedBy'] = f"{actor['fullName']} ({actor['role']})"
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='COURSE_REGISTRATION_APPROVED',
        resource='REGISTRATION',
        details={'registrationId': reg_id, 'approvedBy': reg['approvedBy']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'registration': reg})


@api_bp.post('/registrations/approve-bulk')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD')
def approve_registrations_bulk():
    body = request.get_json(silent=True) or {}
    reg_ids = body.get('registrationIds')
    session = body.get('session')
    semester = body.get('semester')
    if not isinstance(reg_ids, list) and not session and not semester:
        return jsonify({'success': False, 'message': 'Provide registrationIds or a session/semester filter.'}), 400

    state = db.get_state()
    selected_ids = set(reg_ids) if isinstance(reg_ids, list) else None
    now = utc_now_iso()
    approved_count = 0
    actor = g.current_user
    is_hod = actor.get('role') == 'HOD'

    for reg in state.get('registrations', []):
        selected = (
            reg['id'] in selected_ids
            if selected_ids is not None
            else (not session or reg.get('session') == session) and (not semester or reg.get('semester') == semester)
        )
        within_dept = (not is_hod) or _hod_can_access_reg(state, actor, reg)
        if selected and within_dept and reg.get('status') == 'SUBMITTED':
            reg['status'] = 'APPROVED_BY_HOD'
            reg['approvedAt'] = now
            reg['approvedBy'] = f"{actor['fullName']} ({actor['role']})"
            approved_count += 1

    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='COURSE_REGISTRATIONS_BULK_APPROVED',
        resource='REGISTRATION',
        details={
            'approvedCount': approved_count,
            'registrationIds': reg_ids if isinstance(reg_ids, list) else None,
            'session': session,
            'semester': semester,
        },
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'approvedCount': approved_count})


@api_bp.patch('/registrations/<reg_id>/reject')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD')
def reject_registration(reg_id: str):
    state = db.get_state()
    reg = next((r for r in state.get('registrations', []) if r.get('id') == reg_id), None)
    if not reg:
        return jsonify({'success': False, 'message': 'Registration not found.'}), 404
    actor = g.current_user
    if actor.get('role') == 'HOD' and not _hod_can_access_reg(state, actor, reg):
        return jsonify({'success': False, 'message': 'You can only reject registrations for your department.'}), 403
    reg['status'] = 'REJECTED'
    reg['approvedAt'] = utc_now_iso()
    reg['approvedBy'] = f"{actor['fullName']} ({actor['role']})"
    db.save_state()
    return jsonify({'success': True, 'registration': reg})


@api_bp.put('/registrations/<reg_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'HOD')
def update_registration(reg_id: str):
    state = db.get_state()
    reg = next((r for r in state.get('registrations', []) if r.get('id') == reg_id), None)
    if not reg:
        return jsonify({'success': False, 'message': 'Registration not found.'}), 404
    actor = g.current_user
    if actor.get('role') == 'HOD' and not _hod_can_access_reg(state, actor, reg):
        return jsonify({'success': False, 'message': 'You can only edit registrations for your department.'}), 403
    if reg.get('status') == 'APPROVED_BY_HOD':
        return jsonify({'success': False, 'message': 'Approved registrations are locked against changes.'}), 409

    body = request.get_json(silent=True) or {}
    if 'courseIds' in body:
        cids = body['courseIds']
        if not isinstance(cids, list) or len(cids) == 0:
            return jsonify({'success': False, 'message': 'At least one course must be selected.'}), 400
        courses = [c for c in state.get('courses', []) if c.get('id') in cids]
        if len(courses) != len(set(cids)):
            return jsonify({'success': False, 'message': 'One or more selected courses are invalid.'}), 400
        reg['courseIds'] = cids
        reg['totalCredits'] = sum(int(c.get('creditUnits', 0)) for c in courses)
    db.save_state()
    return jsonify({'success': True, 'registration': reg})


@api_bp.delete('/registrations/<reg_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def delete_registration(reg_id: str):
    regs = db.get_state().get('registrations', [])
    idx = next((i for i, r in enumerate(regs) if r.get('id') == reg_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Registration not found.'}), 404
    regs.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Registration deleted.'})


# ==================== RESULTS & EXAMINATIONS ====================


def _recalculate_student_academic_totals(state: Dict[str, Any], student_id: str) -> None:
    student_results = [
        r for r in state.get('results', []) if r.get('studentId') == student_id and r.get('status') == 'PUBLISHED'
    ]
    student = next((s for s in state.get('students', []) if s.get('id') == student_id), None)
    if not student or not student_results:
        return

    total_weighted = 0.0
    total_units = 0
    earned_credits = 0
    for r in student_results:
        crs = next((c for c in state.get('courses', []) if c.get('id') == r.get('courseId')), None)
        units = int(crs.get('creditUnits', 3)) if crs else 3
        gp = float(r.get('gradePoint', 0))
        total_weighted += gp * units
        total_units += units
        if gp > 0:
            earned_credits += units
    if total_units > 0:
        student['cgpa'] = round(total_weighted / total_units, 2)
        student['totalCreditsEarned'] = earned_credits


@api_bp.get('/results')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'EXAM_OFFICER', 'HOD', 'LECTURER')
def get_results():
    course_id = request.args.get('courseId')
    session = request.args.get('session')
    semester = request.args.get('semester')
    student_id = request.args.get('studentId')
    status = request.args.get('status')
    state = db.get_state()
    results = state.get('results', [])

    if course_id:
        results = [r for r in results if r.get('courseId') == course_id]
    if session:
        results = [r for r in results if r.get('session') == session]
    if semester:
        results = [r for r in results if r.get('semester') == semester]
    if student_id:
        results = [r for r in results if r.get('studentId') == student_id]
    if status:
        results = [r for r in results if r.get('status') == status]

    actor = g.current_user
    role = actor.get('role')
    if role == 'LECTURER':
        assigned_ids = {c['id'] for c in state.get('courses', []) if c.get('lecturerId') == actor['id']}
        results = [r for r in results if r.get('courseId') in assigned_ids]
    if role == 'HOD':
        dept_id = actor.get('departmentId')
        dept_course_ids = {c['id'] for c in state.get('courses', []) if c.get('departmentId') == dept_id}
        results = [r for r in results if r.get('courseId') in dept_course_ids] if dept_id else []

    return jsonify({'success': True, 'results': results})


@api_bp.get('/results/neon-attempts')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER', 'EXAM_OFFICER')
def get_neon_result_attempts():
    try:
        state = db.get_state()
        allowed_statuses = {'SUBMITTED', 'VERIFIED', 'APPROVED', 'PUBLISHED', 'INVALIDATED', 'CANCELLED'}
        for label, max_len in (('studentId', 200), ('courseId', 200), ('session', 40)):
            if label in request.args:
                val = request.args.get(label, '')
                if not val.strip() or len(val.strip()) > max_len:
                    return jsonify({'success': False, 'message': f'Invalid {label} filter.'}), 400
        sem_arg = request.args.get('semester')
        if sem_arg is not None and sem_arg not in ('First Semester', 'Second Semester'):
            return jsonify({'success': False, 'message': 'Invalid semester filter.'}), 400
        status_arg = request.args.get('status')
        if status_arg is not None and status_arg not in allowed_statuses:
            return jsonify({'success': False, 'message': 'Invalid result status filter.'}), 400

        attempts = list_academic_result_attempts(
            student_id=request.args.get('studentId', '').strip() or None,
            course_id=request.args.get('courseId', '').strip() or None,
            academic_session=request.args.get('session', '').strip() or None,
            semester=sem_arg,
        )
        actor = g.current_user
        assigned_course_ids = (
            {c['id'] for c in state.get('courses', []) if c.get('lecturerId') == actor['id']}
            if actor.get('role') == 'LECTURER'
            else None
        )
        out = []
        for att in attempts:
            if assigned_course_ids is not None and str(att.get('course_id')) not in assigned_course_ids:
                continue
            if status_arg is not None and att.get('latest_event_type') != status_arg:
                continue
            student = next((s for s in state.get('students', []) if s.get('id') == att.get('student_id')), None)
            usr = next((u for u in state.get('users', []) if u.get('id') == student.get('userId')), None) if student else None
            out.append({
                'id': att['result_attempt_id'],
                'legacyResultId': att.get('legacy_result_id'),
                'courseId': att['course_id'],
                'studentId': att['student_id'],
                'matricNumber': student.get('matricNumber', '') if student else '',
                'studentName': usr.get('fullName', 'Student') if usr else 'Student',
                'session': att['academic_session'],
                'semester': att['semester'],
                'attemptNumber': att['attempt_number'],
                'caScore': float(att['ca_score']),
                'examScore': float(att['exam_score']),
                'totalScore': float(att['total_score']),
                'grade': att['grade'],
                'gradePoint': float(att['grade_point']),
                'status': att.get('latest_event_type'),
                'submittedBy': att.get('entered_by'),
                'latestEvent': {
                    'actorUserId': att.get('latest_event_actor_user_id'),
                    'reason': att.get('latest_event_reason'),
                    'at': att.get('latest_event_at'),
                },
                'createdAt': att.get('created_at'),
            })
        return jsonify({'success': True, 'results': out, 'source': 'NEON_ATTEMPT_LEDGER'})
    except Exception:
        return jsonify({'success': False, 'message': 'Neon result attempts are temporarily unavailable.'}), 503


@api_bp.post('/results/neon-attempts/<attempt_id>/events')
@authenticate_token
@require_roles('SUPER_ADMIN', 'EXAM_OFFICER')
def post_neon_result_event(attempt_id: str):
    clean_id = (attempt_id or '').strip()
    body = request.get_json(silent=True) or {}
    event_type = body.get('eventType')
    idem = body.get('idempotencyKey')
    reason = body.get('reason')
    if not clean_id or len(clean_id) > 200:
        return jsonify({'success': False, 'message': 'A valid result attempt ID is required.'}), 400
    if event_type not in ('VERIFIED', 'APPROVED', 'PUBLISHED'):
        return jsonify({'success': False, 'message': 'Only VERIFIED, APPROVED, or PUBLISHED events may be recorded here.'}), 400
    if not isinstance(idem, str) or not idem.strip() or len(idem.strip()) > 200:
        return jsonify({'success': False, 'message': 'A valid idempotency key is required.'}), 400
    if reason is not None and (not isinstance(reason, str) or len(reason) > 1000):
        return jsonify({'success': False, 'message': 'The reason must be text no longer than 1000 characters.'}), 400

    actor = g.current_user
    try:
        outcome = append_academic_result_event(
            result_attempt_id=clean_id,
            event_type=event_type,
            actor_user_id=actor['id'],
            idempotency_key=idem.strip(),
            reason=reason.strip() if isinstance(reason, str) else None,
        )
        if outcome.get('created'):
            try:
                db.log_audit(
                    user_id=actor['id'],
                    user_email=actor['email'],
                    action=f'ACADEMIC_RESULT_{event_type}',
                    resource='ACADEMIC_RESULT_ATTEMPT',
                    details={'resultAttemptId': clean_id, 'eventId': outcome['event']['id']},
                    ip_address=client_ip(),
                )
            except Exception:
                pass
        ev = outcome['event']
        return jsonify({
            'success': True,
            'created': outcome['created'],
            'event': {
                'id': ev['id'],
                'resultAttemptId': ev['result_attempt_id'],
                'eventType': ev['event_type'],
                'actorUserId': ev['actor_user_id'],
                'createdAt': ev['created_at'],
            },
        }), (201 if outcome['created'] else 200)
    except Exception as exc:
        if str(exc) == 'Academic result attempt not found.':
            return jsonify({'success': False, 'message': 'Academic result attempt not found.'}), 404
        return jsonify({
            'success': False,
            'message': 'The result workflow transition was rejected. Check the current stage and use a new idempotency key only for a new action.',
        }), 409


@api_bp.get('/results/my-results')
@authenticate_token
def get_my_results():
    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('userId') == g.current_user['id']), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student record not found.'}), 404

    out = []
    for r in state.get('results', []):
        if r.get('studentId') != student['id']:
            continue
        if r.get('status') == 'PUBLISHED':
            out.append(r)
        else:
            out.append({
                'id': r.get('id'),
                'courseId': r.get('courseId'),
                'studentId': r.get('studentId'),
                'matricNumber': r.get('matricNumber'),
                'studentName': r.get('studentName'),
                'session': r.get('session'),
                'semester': r.get('semester'),
                'status': r.get('status'),
                'submittedBy': r.get('submittedBy'),
                'hodApprovedBy': r.get('hodApprovedBy'),
                'hodApprovedAt': r.get('hodApprovedAt'),
                'approvedBy': r.get('approvedBy'),
                'publishedAt': r.get('publishedAt'),
            })
    return jsonify({'success': True, 'results': out})


@api_bp.post('/results/score-entry')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER')
def post_result_score_entry():
    body = request.get_json(silent=True) or {}
    course_id = body.get('courseId')
    student_id = body.get('studentId')
    if not course_id or not student_id:
        return jsonify({'success': False, 'message': 'Course and student must be specified.'}), 400

    state = db.get_state()
    target_course = next((c for c in state.get('courses', []) if c.get('id') == course_id), None)
    if not target_course:
        return jsonify({'success': False, 'message': 'Course not found.'}), 404
    actor = g.current_user
    if actor.get('role') == 'LECTURER' and target_course.get('lecturerId') != actor['id']:
        return jsonify({'success': False, 'message': 'You can only enter scores for courses assigned to you.'}), 403

    settings = state.get('settings', {})
    target_session = body.get('session') or settings.get('currentSession', '2025/2026')
    target_semester = body.get('semester') or settings.get('currentSemester', 'First Semester')
    ca_max = float(settings.get('caMaxMarks', 40))
    ex_max = float(settings.get('examMaxMarks', 60))
    ca = max(0.0, min(float(body.get('caScore') or 0), ca_max))
    ex = max(0.0, min(float(body.get('examScore') or 0), ex_max))
    total = ca + ex
    gp_info = compute_grade_and_points(total)

    results = state.setdefault('results', [])
    existing = next(
        (
            r
            for r in results
            if r.get('courseId') == course_id
            and r.get('studentId') == student_id
            and r.get('session') == target_session
            and r.get('semester') == target_semester
        ),
        None,
    )

    result_record = {
        'id': existing['id'] if existing else f"res-{int(time.time() * 1000)}-{random.randint(0, 99)}",
        'courseId': course_id,
        'studentId': student_id,
        'matricNumber': body.get('matricNumber') or 'EDOCASTI/ND/2024/0000',
        'studentName': body.get('studentName') or 'Student',
        'session': target_session,
        'semester': target_semester,
        'caScore': ca,
        'examScore': ex,
        'totalScore': total,
        'grade': gp_info['grade'],
        'gradePoint': gp_info['gradePoint'],
        'status': 'SUBMITTED',
        'submittedBy': f"{actor['fullName']} ({actor['role']})",
    }
    if existing:
        idx = next(i for i, r in enumerate(results) if r.get('id') == existing['id'])
        results[idx] = result_record
    else:
        results.append(result_record)

    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='RESULT_SCORE_ENTERED',
        resource='RESULT',
        details={'courseId': course_id, 'studentId': student_id, 'ca': ca, 'exam': ex, 'total': total, 'grade': gp_info['grade']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'result': result_record})


@api_bp.patch('/results/<res_id>/hod-approve')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD')
def hod_approve_result(res_id: str):
    state = db.get_state()
    result = next((r for r in state.get('results', []) if r.get('id') == res_id), None)
    if not result:
        return jsonify({'success': False, 'message': 'Result not found.'}), 404

    actor = g.current_user
    course = next((c for c in state.get('courses', []) if c.get('id') == result.get('courseId')), None)
    if not can_hod_approve_result(actor, course, result):
        return jsonify({'success': False, 'message': 'You can only approve submitted results for courses in your department.'}), 403

    result['status'] = 'HOD_APPROVED'
    result['hodApprovedAt'] = utc_now_iso()
    result['hodApprovedBy'] = f"{actor['fullName']} ({actor['role']})"
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='RESULT_HOD_APPROVED',
        resource='RESULT',
        details={'resultId': result['id'], 'courseId': result['courseId'], 'studentId': result['studentId']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'result': result})


@api_bp.post('/results/hod-approve-bulk')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'HOD')
def hod_approve_results_bulk():
    body = request.get_json(silent=True) or {}
    result_ids = body.get('resultIds')
    course_id = body.get('courseId')
    if result_ids is not None and (not isinstance(result_ids, list) or any(not isinstance(i, str) for i in result_ids)):
        return jsonify({'success': False, 'message': 'Result IDs must be an array of valid IDs.'}), 400
    requested_ids = set(result_ids or [])
    has_course = isinstance(course_id, str) and len(course_id.strip()) > 0
    if len(requested_ids) == 0 and not has_course:
        return jsonify({'success': False, 'message': 'Select submitted results or specify a course.'}), 400

    actor = g.current_user
    is_admin_override = actor.get('role') in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR')
    dept_id = actor.get('departmentId')
    if not is_admin_override and not dept_id:
        return jsonify({'success': False, 'message': 'Your account has no assigned department.'}), 403

    state = db.get_state()
    dept_course_ids = (
        {c['id'] for c in state.get('courses', [])}
        if is_admin_override
        else {c['id'] for c in state.get('courses', []) if c.get('departmentId') == dept_id}
    )
    if not is_admin_override and has_course and course_id not in dept_course_ids:
        return jsonify({'success': False, 'message': 'You can only approve results for courses in your department.'}), 403

    now = utc_now_iso()
    eligible = []
    for r in state.get('results', []):
        crs = next((c for c in state.get('courses', []) if c.get('id') == r.get('courseId')), None)
        if (
            can_hod_approve_result(actor, crs, r)
            and (is_admin_override or r.get('courseId') in dept_course_ids)
            and (r['id'] in requested_ids or (has_course and r.get('courseId') == course_id))
        ):
            eligible.append(r)

    for r in eligible:
        r['status'] = 'HOD_APPROVED'
        r['hodApprovedAt'] = now
        r['hodApprovedBy'] = f"{actor['fullName']} ({actor['role']})"

    if eligible:
        db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='RESULTS_HOD_BULK_APPROVED',
        resource='RESULT',
        details={'count': len(eligible), 'resultIds': [r['id'] for r in eligible]},
        ip_address=client_ip(),
    )
    return jsonify({
        'success': True,
        'approvedCount': len(eligible),
        'skippedCount': max(0, len(requested_ids) - len(eligible)),
    })


@api_bp.patch('/results/<res_id>/publish')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'EXAM_OFFICER')
def publish_result(res_id: str):
    state = db.get_state()
    res_item = next((r for r in state.get('results', []) if r.get('id') == res_id), None)
    if not res_item:
        return jsonify({'success': False, 'message': 'Result not found.'}), 404
    if not is_hod_approved_for_publication(res_item):
        return jsonify({'success': False, 'message': 'Results must be approved by the HOD before Exam Officer moderation and publication.'}), 409

    actor = g.current_user
    if actor.get('role') == 'EXAM_OFFICER':
        course = next((c for c in state.get('courses', []) if c.get('id') == res_item.get('courseId')), None)
        if not can_exam_officer_moderate_result(actor, course, res_item):
            return jsonify({'success': False, 'message': 'You can only moderate HOD-approved results for your department.'}), 403

    res_item['status'] = 'PUBLISHED'
    res_item['publishedAt'] = utc_now_iso()
    res_item['approvedBy'] = f"{actor['fullName']} ({actor['role']})"
    _recalculate_student_academic_totals(state, res_item['studentId'])
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='RESULT_APPROVED_AND_PUBLISHED',
        resource='RESULT',
        details={'resultId': res_id, 'courseId': res_item['courseId'], 'studentId': res_item['studentId']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'result': res_item})


@api_bp.post('/results/approve-bulk')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'EXAM_OFFICER')
def approve_results_bulk():
    body = request.get_json(silent=True) or {}
    result_ids = body.get('resultIds')
    course_id = body.get('courseId')
    if result_ids is not None and (not isinstance(result_ids, list) or any(not isinstance(i, str) for i in result_ids)):
        return jsonify({'success': False, 'message': 'Result IDs must be an array of valid IDs.'}), 400
    requested_ids = set(result_ids or [])
    has_course = isinstance(course_id, str) and len(course_id.strip()) > 0
    if len(requested_ids) == 0 and not has_course:
        return jsonify({'success': False, 'message': 'Select submitted results or specify a course.'}), 400

    state = db.get_state()
    actor = g.current_user
    now = utc_now_iso()
    touched_students = set()
    eligible = []
    for r in state.get('results', []):
        if not is_hod_approved_for_publication(r):
            continue
        if actor.get('role') == 'EXAM_OFFICER':
            crs = next((c for c in state.get('courses', []) if c.get('id') == r.get('courseId')), None)
            if not can_exam_officer_moderate_result(actor, crs, r):
                continue
        if r['id'] in requested_ids or (has_course and r.get('courseId') == course_id):
            eligible.append(r)

    for r in eligible:
        r['status'] = 'PUBLISHED'
        r['publishedAt'] = now
        r['approvedBy'] = f"{actor['fullName']} ({actor['role']})"
        touched_students.add(r['studentId'])

    for sid in touched_students:
        _recalculate_student_academic_totals(state, sid)
    if eligible:
        db.save_state()

    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='RESULTS_BULK_APPROVED',
        resource='RESULT',
        details={
            'count': len(eligible),
            'requestedCount': len(requested_ids),
            'courseId': course_id if has_course else None,
            'resultIds': [r['id'] for r in eligible],
        },
        ip_address=client_ip(),
    )
    return jsonify({
        'success': True,
        'approvedCount': len(eligible),
        'skippedCount': max(0, len(requested_ids) - len(eligible)),
    })


@api_bp.put('/results/<res_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER')
def update_result(res_id: str):
    state = db.get_state()
    res_item = next((r for r in state.get('results', []) if r.get('id') == res_id), None)
    if not res_item:
        return jsonify({'success': False, 'message': 'Result not found.'}), 404

    actor = g.current_user
    course = next((c for c in state.get('courses', []) if c.get('id') == res_item.get('courseId')), None)
    if actor.get('role') == 'LECTURER' and (not course or course.get('lecturerId') != actor['id']):
        return jsonify({'success': False, 'message': 'You can only update results for courses assigned to you.'}), 403

    body = request.get_json(silent=True) or {}
    if body.get('status') is not None:
        if actor.get('role') == 'LECTURER':
            return jsonify({'success': False, 'message': 'Lecturers cannot approve or publish results.'}), 403
        return jsonify({'success': False, 'message': 'Result status can only be changed through the approval workflow.'}), 400

    settings = state.get('settings', {})
    if body.get('caScore') is not None:
        res_item['caScore'] = max(0.0, min(float(body['caScore']), float(settings.get('caMaxMarks', 40))))
    if body.get('examScore') is not None:
        res_item['examScore'] = max(0.0, min(float(body['examScore']), float(settings.get('examMaxMarks', 60))))

    res_item['totalScore'] = float(res_item.get('caScore', 0)) + float(res_item.get('examScore', 0))
    gp_info = compute_grade_and_points(res_item['totalScore'])
    res_item['grade'] = gp_info['grade']
    res_item['gradePoint'] = gp_info['gradePoint']
    res_item['status'] = 'SUBMITTED'
    for k in ('hodApprovedBy', 'hodApprovedAt', 'approvedBy', 'publishedAt'):
        res_item.pop(k, None)

    _recalculate_student_academic_totals(state, res_item['studentId'])
    db.save_state()
    return jsonify({'success': True, 'result': res_item})


@api_bp.delete('/results/<res_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'EXAM_OFFICER')
def delete_result(res_id: str):
    results = db.get_state().get('results', [])
    idx = next((i for i, r in enumerate(results) if r.get('id') == res_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Result not found.'}), 404
    results.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Result record deleted.'})


@api_bp.delete('/results/student/<student_id>')
@authenticate_token
@require_roles('SUPER_ADMIN')
def delete_student_results(student_id: str):
    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == student_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student not found.'}), 404

    original_count = len(state.get('results', []))
    state['results'] = [r for r in state.get('results', []) if r.get('studentId') != student_id]
    deleted_count = original_count - len(state['results'])
    student['cgpa'] = 0
    student['totalCreditsEarned'] = 0
    db.save_state()

    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='STUDENT_RESULTS_CLEARED',
        resource='RESULT',
        details={
            'studentId': student['id'],
            'matricNumber': student.get('matricNumber'),
            'studentName': student.get('matricNumber'),
            'deletedCount': deleted_count,
        },
        ip_address=client_ip(),
    )
    return jsonify({
        'success': True,
        'message': 'Student results cleared.' if deleted_count > 0 else 'No result records were found for this student.',
        'deletedCount': deleted_count,
    })


# ==================== LEGACY DOCUMENTS (/documents*) ====================


@api_bp.get('/documents')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def get_legacy_documents():
    state = db.get_state()
    docs = []
    for doc in state.get('issuedDocuments') or []:
        inv = next((i for i in state.get('invoices', []) if i.get('id') == doc.get('invoiceId')), None)
        published = []
        for r in state.get('results', []):
            if r.get('studentId') == doc.get('studentId') and r.get('status') == 'PUBLISHED':
                crs = next((c for c in state.get('courses', []) if c.get('id') == r.get('courseId')), None)
                published.append({
                    **r,
                    'courseCode': crs.get('code') if crs else r.get('courseId'),
                    'courseTitle': crs.get('title') if crs else 'Course',
                    'creditUnits': crs.get('creditUnits', 3) if crs else 3,
                })
        docs.append({
            **doc,
            'paymentStatus': inv.get('status', 'UNPAID') if inv else 'UNPAID',
            'resultsSnapshot': published,
        })
    return jsonify({'success': True, 'documents': docs})


@api_bp.get('/documents/my-documents')
@authenticate_token
def get_my_legacy_documents():
    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('userId') == g.current_user['id']), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student profile not found.'}), 404

    usr = next((u for u in state.get('users', []) if u.get('id') == student.get('userId')), None)
    admission_app = next(
        (a for a in state.get('applications', []) if a.get('userId') == student.get('userId') and a.get('status') == 'ACCEPTED'),
        None,
    )
    programme = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    department = next((d for d in state.get('departments', []) if d.get('id') == student.get('departmentId')), None)
    admission_letter = []
    if admission_app:
        fallback_name = f"{admission_app.get('firstName', '')} {admission_app.get('lastName', '')}".strip()
        admission_letter.append({
            'id': f"admission-{admission_app['id']}",
            'studentId': student['id'],
            'type': 'ADMISSION_LETTER',
            'title': 'Official Admission Letter',
            'documentNumber': admission_app.get('applicationNumber'),
            'matricNumber': student.get('matricNumber'),
            'studentName': (usr.get('fullName') if usr else None) or fallback_name,
            'programmeName': programme.get('name') if programme else 'National Diploma Programme',
            'departmentName': department.get('name', '') if department else '',
            'level': student.get('level'),
            'photoUrl': student.get('photoUrl') or (usr.get('photoUrl') if usr else '') or admission_app.get('photoUrl') or '',
            'session': admission_app.get('session'),
            'generatedAt': admission_app.get('decisionAt') or admission_app.get('submittedAt'),
            'generatedBy': admission_app.get('reviewedBy') or 'Admissions Office',
            'paymentStatus': 'NOT_REQUIRED',
            'isUnlocked': True,
            'remarks': 'Admission offer accepted. This letter confirms the student admission.',
        })

    acceptance_paid = has_student_paid_acceptance_fee(state, student)
    acceptance_amount = student.get('acceptanceFeeAmount') or resolve_acceptance_fee_amount(state, student)
    issued_docs = []
    for doc in state.get('issuedDocuments') or []:
        if doc.get('studentId') != student['id']:
            continue
        inv = next((i for i in state.get('invoices', []) if i.get('id') == doc.get('invoiceId')), None)
        pay_status = inv.get('status', 'UNPAID') if inv else 'UNPAID'
        req_acc = doc.get('type') == 'FINAL_CERTIFICATE'
        is_unlocked = pay_status == 'PAID' and (not req_acc or acceptance_paid)
        published_results = None
        if is_unlocked:
            published_results = []
            for r in state.get('results', []):
                if r.get('studentId') == student['id'] and r.get('status') == 'PUBLISHED':
                    crs = next((c for c in state.get('courses', []) if c.get('id') == r.get('courseId')), None)
                    published_results.append({
                        **r,
                        'courseCode': crs.get('code') if crs else r.get('courseId'),
                        'courseTitle': crs.get('title') if crs else 'Academic Course',
                        'creditUnits': crs.get('creditUnits', 3) if crs else 3,
                    })
        item = {
            **doc,
            'photoUrl': doc.get('photoUrl') or student.get('photoUrl') or (usr.get('photoUrl') if usr else '') or '',
            'paymentStatus': pay_status,
            'acceptanceFeePaid': acceptance_paid,
            'acceptanceFeeAmount': acceptance_amount,
            'isUnlocked': is_unlocked,
        }
        if published_results is not None:
            item['resultsSnapshot'] = published_results
        issued_docs.append(item)

    return jsonify({
        'success': True,
        'documents': [*admission_letter, *issued_docs],
        'acceptanceFeePaid': acceptance_paid,
        'acceptanceFeeAmount': acceptance_amount,
    })


@api_bp.post('/documents/generate')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def generate_legacy_document():
    body = request.get_json(silent=True) or {}
    student_id = body.get('studentId')
    doc_type = body.get('type')
    fee_amount = body.get('feeAmount')
    remarks = body.get('remarks')
    classification = body.get('classification')

    if not student_id or doc_type not in ('TRANSCRIPT', 'FINAL_CERTIFICATE'):
        return jsonify({'success': False, 'message': 'Valid studentId and document type (TRANSCRIPT or FINAL_CERTIFICATE) are required.'}), 400

    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == student_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student not found.'}), 404

    existing = next((d for d in (state.get('issuedDocuments') or []) if d.get('studentId') == student_id and d.get('type') == doc_type), None)
    if existing:
        label = 'Transcript' if doc_type == 'TRANSCRIPT' else 'Final Certificate'
        return jsonify({'success': False, 'message': f'{label} has already been generated for this student.'}), 409

    if doc_type == 'FINAL_CERTIFICATE':
        eligibility = evaluate_nd_graduation_eligibility(state, student_id)
        if eligibility.get('currentStage') != 'GRADUATED':
            return jsonify({
                'success': False,
                'message': 'Final certificate can only be issued to graduated students.',
                'currentStage': eligibility.get('currentStage'),
            }), 409

    usr = next((u for u in state.get('users', []) if u.get('id') == student.get('userId')), None)
    prog = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    dept = next((d for d in state.get('departments', []) if d.get('id') == student.get('departmentId')), None)
    app = next((a for a in state.get('applications', []) if a.get('userId') == student.get('userId')), None)

    settings = state.get('settings', {})
    default_fee = (settings.get('transcriptFee') or 10000) if doc_type == 'TRANSCRIPT' else (settings.get('certificateFee') or 25000)
    resolved_fee = float(fee_amount) if fee_amount is not None else float(default_fee)

    now_ms = int(time.time() * 1000)
    current_session = settings.get('currentSession', '2025/2026')
    inv = {
        'id': f'inv-doc-{now_ms}',
        'invoiceNumber': f"INV/{current_session[:4]}/{random.randint(10000, 99999)}",
        'studentId': student['id'],
        'session': current_session,
        'title': 'Official Academic Transcript Processing Fee' if doc_type == 'TRANSCRIPT' else 'Final Graduation Certificate Issuance Fee',
        'amount': resolved_fee,
        'amountPaid': 0,
        'status': 'PAID' if resolved_fee <= 0 else 'UNPAID',
        'dueDate': (datetime.now(timezone.utc) + timedelta(days=30)).strftime('%Y-%m-%d'),
        'createdAt': utc_now_iso(),
    }
    state.setdefault('invoices', []).append(inv)

    issued_list = state.setdefault('issuedDocuments', [])
    prefix = 'TRN' if doc_type == 'TRANSCRIPT' else 'CERT'
    doc_number = f'{prefix}/EDOCASTI/{datetime.now(timezone.utc).year}/{str(len(issued_list) + 1).zfill(4)}'
    actor = g.current_user
    cgpa_val = float(student.get('cgpa', 0) or 0)
    doc = {
        'id': f'doc-{now_ms}',
        'studentId': student['id'],
        'matricNumber': student.get('matricNumber'),
        'studentName': usr.get('fullName', 'Student') if usr else 'Student',
        'programmeName': prog.get('name', 'National Diploma Programme') if prog else 'National Diploma Programme',
        'departmentName': dept.get('name', '') if dept else '',
        'level': student.get('level'),
        'photoUrl': student.get('photoUrl') or (usr.get('photoUrl') if usr else '') or (app.get('photoUrl') if app else '') or '',
        'type': doc_type,
        'documentNumber': doc_number,
        'title': 'Official Academic Transcript' if doc_type == 'TRANSCRIPT' else 'Final Diploma / Graduation Certificate',
        'session': current_session,
        'cgpa': cgpa_val,
        'classification': classification or student.get('graduationClass') or compute_honours_class_from_cgpa(cgpa_val),
        'remarks': remarks or 'Completed all academic & practical requirements in good standing.',
        'feeAmount': resolved_fee,
        'invoiceId': inv['id'],
        'generatedBy': f"{actor['fullName']} ({actor['role']})",
        'generatedAt': utc_now_iso(),
    }
    issued_list.insert(0, doc)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action=f'{doc_type}_GENERATED',
        resource='ISSUED_DOCUMENT',
        details={'documentNumber': doc_number, 'studentId': student['id'], 'feeAmount': resolved_fee},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'document': {**doc, 'paymentStatus': inv['status']}, 'invoice': inv}), 201


@api_bp.put('/documents/<doc_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def update_legacy_document(doc_id: str):
    state = db.get_state()
    doc = next((d for d in (state.get('issuedDocuments') or []) if d.get('id') == doc_id), None)
    if not doc:
        return jsonify({'success': False, 'message': 'Document not found.'}), 404
    body = request.get_json(silent=True) or {}
    if 'classification' in body and body['classification'] is not None:
        doc['classification'] = body['classification']
    if 'remarks' in body and body['remarks'] is not None:
        doc['remarks'] = body['remarks']
    if 'feeAmount' in body and body['feeAmount'] is not None:
        doc['feeAmount'] = float(body['feeAmount'])
        inv = next((i for i in state.get('invoices', []) if i.get('id') == doc.get('invoiceId')), None)
        if inv and inv.get('status') != 'PAID':
            inv['amount'] = float(body['feeAmount'])
    db.save_state()
    return jsonify({'success': True, 'document': doc})


@api_bp.delete('/documents/<doc_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def delete_legacy_document(doc_id: str):
    docs = db.get_state().get('issuedDocuments') or []
    idx = next((i for i, d in enumerate(docs) if d.get('id') == doc_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Document not found.'}), 404
    docs.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Issued document deleted.'})


# ==================== LEGACY FINANCE & PAYMENTS ====================


@api_bp.get('/finance/fee-schedules')
def get_legacy_fee_schedules():
    return jsonify({'success': True, 'feeSchedules': db.get_state().get('feeSchedules', [])})


@api_bp.post('/finance/fee-schedules')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR')
def create_legacy_fee_schedule():
    body = request.get_json(silent=True) or {}
    state = db.get_state()
    clean_title = str(body.get('title') or '').strip()
    clean_category = str(body.get('category') or '').strip()
    clean_session = str(body.get('session') or state.get('settings', {}).get('currentSession') or '').strip()
    clean_level = str(body.get('level') or 'All').strip()
    amount = body.get('amount')
    programme_id = body.get('programmeId')

    allowed_levels = {'All', 'ND I', 'ND II', 'HND I', 'HND II'}
    allowed_cats = {'Tuition', 'Acceptance', 'Registration', 'Laboratory', 'Hostel', 'Other'}

    if not clean_title or not clean_category or amount is None or not clean_session:
        return jsonify({'success': False, 'message': 'Fee title, category, amount, and academic session are required.'}), 400
    if clean_category not in allowed_cats:
        return jsonify({'success': False, 'message': 'Select a valid fee category.'}), 400
    try:
        num_amount = float(amount)
        if not math.isfinite(num_amount) or num_amount < 0:
            raise ValueError()
    except Exception:
        return jsonify({'success': False, 'message': 'Fee amount must be a valid non-negative number.'}), 400
    if clean_level not in allowed_levels:
        return jsonify({'success': False, 'message': 'Select a valid fee level.'}), 400
    if clean_category == 'Tuition' and not programme_id:
        return jsonify({'success': False, 'message': 'Tuition fee schedules must be linked to a specific academic programme.'}), 400
    if programme_id and not any(p.get('id') == str(programme_id) for p in state.get('programmes', [])):
        return jsonify({'success': False, 'message': 'The selected programme does not exist.'}), 400

    new_fee = {
        'id': f'fee-{int(time.time() * 1000)}',
        'programmeId': str(programme_id) if programme_id else None,
        'title': clean_title,
        'category': clean_category,
        'level': clean_level,
        'session': clean_session,
        'amount': num_amount,
    }
    state.setdefault('feeSchedules', []).append(new_fee)
    db.save_state()
    return jsonify({'success': True, 'feeSchedule': new_fee}), 201


@api_bp.put('/finance/fee-schedules/<fee_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR')
def update_legacy_fee_schedule(fee_id: str):
    state = db.get_state()
    fee = next((f for f in state.get('feeSchedules', []) if f.get('id') == fee_id), None)
    if not fee:
        return jsonify({'success': False, 'message': 'Fee schedule item not found.'}), 404

    body = request.get_json(silent=True) or {}
    allowed_levels = {'All', 'ND I', 'ND II', 'HND I', 'HND II'}
    allowed_cats = {'Tuition', 'Acceptance', 'Registration', 'Laboratory', 'Hostel', 'Other'}
    updated = dict(fee)

    if 'title' in body and body['title'] is not None:
        updated['title'] = str(body['title']).strip()
    if 'category' in body and body['category'] is not None:
        cat = str(body['category']).strip()
        if cat not in allowed_cats:
            return jsonify({'success': False, 'message': 'Select a valid fee category.'}), 400
        updated['category'] = cat
    if 'level' in body and body['level'] is not None:
        updated['level'] = str(body['level']).strip()
    if 'session' in body and body['session'] is not None:
        updated['session'] = str(body['session']).strip()
    if 'programmeId' in body:
        updated['programmeId'] = str(body['programmeId']) if body['programmeId'] else None
    if 'amount' in body and body['amount'] is not None:
        updated['amount'] = body['amount']

    if not updated.get('title'):
        return jsonify({'success': False, 'message': 'Fee title cannot be empty.'}), 400
    if not updated.get('category'):
        return jsonify({'success': False, 'message': 'Fee category cannot be empty.'}), 400
    if not updated.get('session'):
        return jsonify({'success': False, 'message': 'Academic session cannot be empty.'}), 400
    if str(updated.get('level') or 'All') not in allowed_levels:
        return jsonify({'success': False, 'message': 'Select a valid fee level.'}), 400
    try:
        amt = float(updated.get('amount'))
        if not math.isfinite(amt) or amt < 0:
            raise ValueError()
        updated['amount'] = amt
    except Exception:
        return jsonify({'success': False, 'message': 'Fee amount must be a valid non-negative number.'}), 400
    if updated.get('category') == 'Tuition' and not updated.get('programmeId'):
        return jsonify({'success': False, 'message': 'Tuition fee schedules must be linked to a specific academic programme.'}), 400
    if updated.get('programmeId') and not any(p.get('id') == updated['programmeId'] for p in state.get('programmes', [])):
        return jsonify({'success': False, 'message': 'The selected programme does not exist.'}), 400

    fee.update(updated)
    db.save_state()
    return jsonify({'success': True, 'feeSchedule': fee})


@api_bp.delete('/finance/fee-schedules/<fee_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR')
def delete_legacy_fee_schedule(fee_id: str):
    schedules = db.get_state().get('feeSchedules', [])
    idx = next((i for i, f in enumerate(schedules) if f.get('id') == fee_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Fee schedule item not found.'}), 404
    schedules.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Fee item deleted.'})


@api_bp.get('/finance/invoices')
@authenticate_token
def get_legacy_invoices():
    user = g.current_user
    if user.get('role') != 'STUDENT' and user.get('role') not in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'BURSAR'):
        return jsonify({'success': False, 'message': 'You do not have permission to view the fee ledger.'}), 403
    state = db.get_state()
    invoices = state.get('invoices', [])
    if user.get('role') == 'STUDENT':
        student = next((s for s in state.get('students', []) if s.get('userId') == user['id']), None)
        sid = student['id'] if student else None
        invoices = [i for i in invoices if i.get('studentId') == sid]
    elif request.args.get('studentId'):
        sid = request.args.get('studentId')
        invoices = [i for i in invoices if i.get('studentId') == sid]
    return jsonify({'success': True, 'invoices': invoices})


@api_bp.post('/finance/pay')
@authenticate_token
def pay_legacy_invoice():
    body = request.get_json(silent=True) or {}
    invoice_id = body.get('invoiceId')
    channel = body.get('channel')
    state = db.get_state()
    invoice = next((i for i in state.get('invoices', []) if i.get('id') == invoice_id), None)
    actor = g.current_user
    paying_student = next((s for s in state.get('students', []) if s.get('userId') == actor['id']), None)

    if actor.get('role') != 'STUDENT' or not paying_student or not invoice or invoice.get('studentId') != paying_student['id']:
        if not invoice and actor.get('role') == 'STUDENT' and paying_student:
            pass
        else:
            return jsonify({'success': False, 'message': 'You can only pay invoices assigned to your own student account.'}), 403
    if not invoice:
        return jsonify({'success': False, 'message': 'Invoice not found.'}), 404

    remaining = float(invoice.get('amount', 0)) - float(invoice.get('amountPaid', 0))
    if remaining <= 0:
        return jsonify({'success': False, 'message': 'Invoice is already fully settled.'}), 400

    now_ms = int(time.time() * 1000)
    ref = f'EDOCASTI-TX-{str(now_ms)[-6:]}{random.randint(100, 999)}'
    paid_at = utc_now_iso()
    tx = {
        'id': f'pay-{now_ms}',
        'reference': ref,
        'invoiceId': invoice['id'],
        'studentId': invoice['studentId'],
        'amount': remaining,
        'channel': channel or 'Remita',
        'status': 'VERIFIED',
        'providerReference': f'RRR-{random.randint(1000, 9999)}-{str(now_ms)[-4:]}',
        'paidAt': paid_at,
        'verifiedBy': 'Automated Gateway Reconciler',
    }
    invoice['amountPaid'] = invoice['amount']
    invoice['status'] = 'PAID'

    if str(invoice['id']).startswith('inv-acc-') or 'acceptance' in str(invoice.get('title', '')).lower():
        paying_student['acceptanceFeePaid'] = True
        paying_student['acceptancePaidAt'] = paid_at
        paying_student['acceptancePaymentRef'] = ref
        paying_student['acceptanceFeeAmount'] = invoice['amount']

    state.setdefault('payments', []).insert(0, tx)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='PAYMENT_SETTLED_VERIFIED',
        resource='FINANCE',
        details={'invoiceId': invoice['id'], 'reference': ref, 'amount': remaining, 'channel': tx['channel']},
        ip_address=client_ip(),
    )
    return jsonify({
        'success': True,
        'message': 'Payment verified and receipt generated successfully.',
        'transaction': tx,
        'invoice': invoice,
    })


@api_bp.post('/finance/pay-acceptance')
@authenticate_token
def pay_acceptance_fee():
    state = db.get_state()
    actor = g.current_user
    student = next((s for s in state.get('students', []) if s.get('userId') == actor['id']), None)
    if actor.get('role') != 'STUDENT' or not student:
        return jsonify({'success': False, 'message': 'Only active students can settle their admission acceptance fee.'}), 403

    body = request.get_json(silent=True) or {}
    channel = body.get('channel').strip() if isinstance(body.get('channel'), str) else None
    result = settle_student_acceptance_fee_mock(state, student, channel)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='ACCEPTANCE_FEE_PAYMENT_CHECKED' if result['alreadyPaid'] else 'ACCEPTANCE_FEE_PAID_MOCK',
        resource='FINANCE',
        details={
            'studentId': student['id'],
            'invoiceId': result['invoice']['id'],
            'reference': result['transaction']['reference'],
            'amount': result['transaction']['amount'],
            'channel': result['transaction']['channel'],
        },
        ip_address=client_ip(),
    )
    return jsonify({
        'success': True,
        'message': (
            'Admission Acceptance Fee has already been settled.'
            if result['alreadyPaid']
            else 'Mock Acceptance Fee payment verified! Your Student ID Card and Final Certificate access are now unlocked.'
        ),
        'alreadyPaid': result['alreadyPaid'],
        'student': {
            **result['student'],
            'acceptanceFeePaid': True,
            'acceptanceFeeAmount': result['invoice']['amount'],
        },
        'invoice': result['invoice'],
        'transaction': result['transaction'],
    })


@api_bp.get('/finance/payments')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR')
def get_legacy_payments():
    return jsonify({'success': True, 'payments': db.get_state().get('payments', [])})


@api_bp.post('/finance/invoices')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR')
def create_legacy_invoice():
    body = request.get_json(silent=True) or {}
    student_id = body.get('studentId')
    title = body.get('title')
    amount = body.get('amount')
    if not student_id or not title or amount is None:
        return jsonify({'success': False, 'message': 'Student, title, and amount are required.'}), 400
    state = db.get_state()
    current_session = state.get('settings', {}).get('currentSession', '2025/2026')
    status = body.get('status') or 'UNPAID'
    num_amt = float(amount)
    inv = {
        'id': f'inv-{int(time.time() * 1000)}',
        'invoiceNumber': f"INV/{current_session[:4]}/{random.randint(10000, 99999)}",
        'studentId': student_id,
        'session': body.get('session') or current_session,
        'title': str(title).strip(),
        'amount': num_amt,
        'amountPaid': num_amt if status == 'PAID' else 0,
        'status': status,
        'dueDate': body.get('dueDate') or (datetime.now(timezone.utc) + timedelta(days=30)).strftime('%Y-%m-%d'),
        'createdAt': utc_now_iso(),
    }
    state.setdefault('invoices', []).insert(0, inv)
    db.save_state()
    return jsonify({'success': True, 'invoice': inv}), 201


@api_bp.put('/finance/invoices/<inv_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR')
def update_legacy_invoice(inv_id: str):
    inv = next((i for i in db.get_state().get('invoices', []) if i.get('id') == inv_id), None)
    if not inv:
        return jsonify({'success': False, 'message': 'Invoice not found.'}), 404
    body = request.get_json(silent=True) or {}
    if body.get('title') is not None:
        inv['title'] = str(body['title']).strip()
    if body.get('amount') is not None:
        inv['amount'] = float(body['amount'])
    if body.get('amountPaid') is not None:
        inv['amountPaid'] = float(body['amountPaid'])
    if body.get('status') is not None:
        inv['status'] = body['status']
    if body.get('dueDate') is not None:
        inv['dueDate'] = body['dueDate']
    if body.get('session') is not None:
        inv['session'] = body['session']
    db.save_state()
    return jsonify({'success': True, 'invoice': inv})


@api_bp.delete('/finance/invoices/<inv_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR')
def delete_legacy_invoice(inv_id: str):
    invoices = db.get_state().get('invoices', [])
    idx = next((i for i, item in enumerate(invoices) if item.get('id') == inv_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Invoice not found.'}), 404
    invoices.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Invoice deleted.'})


@api_bp.delete('/finance/payments/<pay_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'BURSAR')
def delete_legacy_payment(pay_id: str):
    payments = db.get_state().get('payments', [])
    idx = next((i for i, p in enumerate(payments) if p.get('id') == pay_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Payment not found.'}), 404
    payments.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Payment record deleted.'})


# ==================== ATTENDANCE ====================


@api_bp.get('/attendance')
@authenticate_token
def get_attendance():
    user = g.current_user
    if user.get('role') not in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'LECTURER'):
        return jsonify({'success': False, 'message': 'You do not have permission to view attendance records.'}), 403
    state = db.get_state()
    records = state.get('attendance', [])
    if user.get('role') == 'LECTURER':
        assigned = {c['id'] for c in state.get('courses', []) if c.get('lecturerId') == user['id']}
        records = [r for r in records if r.get('courseId') in assigned]
    cid = request.args.get('courseId')
    if cid:
        records = [r for r in records if r.get('courseId') == cid]
    return jsonify({'success': True, 'attendance': records})


@api_bp.post('/attendance')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER')
def post_attendance():
    body = request.get_json(silent=True) or {}
    course_id = body.get('courseId')
    topic = body.get('topic')
    if not course_id or not topic:
        return jsonify({'success': False, 'message': 'Course and topic are required.'}), 400

    state = db.get_state()
    course = next((c for c in state.get('courses', []) if c.get('id') == course_id), None)
    if not course:
        return jsonify({'success': False, 'message': 'Course not found.'}), 404
    actor = g.current_user
    if actor.get('role') == 'LECTURER' and course.get('lecturerId') != actor['id']:
        return jsonify({'success': False, 'message': 'You can only record attendance for courses assigned to you.'}), 403

    records = body.get('records') or []
    new_session = {
        'id': f'att-{int(time.time() * 1000)}',
        'courseId': course_id,
        'lecturerId': actor['id'],
        'date': datetime.now(timezone.utc).strftime('%Y-%m-%d'),
        'type': body.get('type') or 'Lecture',
        'topic': topic,
        'records': records,
    }
    state.setdefault('attendance', []).insert(0, new_session)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='ATTENDANCE_SESSION_RECORDED',
        resource='ATTENDANCE',
        details={'courseId': course_id, 'topic': topic, 'attendeesCount': len(records)},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'session': new_session}), 201


@api_bp.put('/attendance/<att_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'LECTURER', 'HOD')
def update_attendance(att_id: str):
    session = next((a for a in db.get_state().get('attendance', []) if a.get('id') == att_id), None)
    if not session:
        return jsonify({'success': False, 'message': 'Attendance session not found.'}), 404
    if g.current_user.get('role') == 'LECTURER' and session.get('lecturerId') != g.current_user['id']:
        return jsonify({'success': False, 'message': 'You can only update attendance sessions you recorded.'}), 403
    body = request.get_json(silent=True) or {}
    if body.get('topic') is not None:
        session['topic'] = str(body['topic']).strip()
    if body.get('type') is not None:
        session['type'] = body['type']
    if body.get('date') is not None:
        session['date'] = body['date']
    db.save_state()
    return jsonify({'success': True, 'session': session})


@api_bp.delete('/attendance/<att_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def delete_attendance(att_id: str):
    attendance = db.get_state().get('attendance', [])
    idx = next((i for i, a in enumerate(attendance) if a.get('id') == att_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Attendance session not found.'}), 404
    attendance.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Attendance session deleted.'})


# ==================== SUPPORT TICKETS ====================


@api_bp.get('/support')
@authenticate_token
def get_support_tickets():
    user = g.current_user
    role = user.get('role')
    tickets = db.get_state().get('supportTickets', [])
    if role in ('STUDENT', 'APPLICANT'):
        tickets = [t for t in tickets if t.get('userId') == user['id']]
    elif role == 'BURSAR':
        tickets = [t for t in tickets if t.get('category') == 'Bursary & Payments']
    elif role == 'ADMISSIONS_OFFICER':
        tickets = [t for t in tickets if t.get('category') == 'Admissions']
    elif role == 'REGISTRAR':
        tickets = [t for t in tickets if t.get('category') in ('Course Registration', 'Results')]
    elif role not in ('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR'):
        return jsonify({'success': False, 'message': 'You do not have permission to view support queues.'}), 403
    return jsonify({'success': True, 'tickets': tickets})


@api_bp.post('/support')
@authenticate_token
def create_support_ticket():
    user = g.current_user
    body = request.get_json(silent=True) or {}
    subject = body.get('subject')
    message = body.get('message')
    if not subject or not message:
        return jsonify({'success': False, 'message': 'Subject and message are required.'}), 400

    state = db.get_state()
    tickets = state.setdefault('supportTickets', [])
    ticket_number = f'TKT-{datetime.now(timezone.utc).year}-{str(len(tickets) + 42).zfill(4)}'
    category = body.get('category') or 'Admissions'
    ticket = {
        'id': f'tkt-{int(time.time() * 1000)}',
        'ticketNumber': ticket_number,
        'userId': user['id'],
        'userName': user['fullName'],
        'userEmail': user['email'],
        'subject': str(subject).strip(),
        'category': category,
        'priority': body.get('priority') or 'MEDIUM',
        'status': 'OPEN',
        'messages': [{
            'sender': user['fullName'],
            'role': user['role'],
            'message': str(message).strip(),
            'timestamp': utc_now_iso(),
        }],
        'createdAt': utc_now_iso(),
    }
    tickets.insert(0, ticket)
    db.save_state()
    db.log_audit(
        user_id=user['id'],
        user_email=user['email'],
        action='SUPPORT_TICKET_CREATED',
        resource='SUPPORT',
        details={'ticketNumber': ticket_number, 'category': category, 'subject': subject},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'ticket': ticket}), 201


@api_bp.post('/support/<ticket_id>/reply')
@authenticate_token
def reply_support_ticket(ticket_id: str):
    body = request.get_json(silent=True) or {}
    message = body.get('message', '')
    user = g.current_user
    ticket = next((t for t in db.get_state().get('supportTickets', []) if t.get('id') == ticket_id), None)
    if not ticket:
        return jsonify({'success': False, 'message': 'Ticket not found.'}), 404

    support_roles = {'SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR', 'REGISTRAR', 'ADMISSIONS_OFFICER', 'BURSAR'}
    if ticket.get('userId') != user['id'] and user.get('role') not in support_roles:
        return jsonify({'success': False, 'message': 'You can only reply to your own ticket or an authorized support queue.'}), 403
    if ticket.get('userId') != user['id'] and user.get('role') == 'BURSAR' and ticket.get('category') != 'Bursary & Payments':
        return jsonify({'success': False, 'message': 'This ticket is outside the Bursar support queue.'}), 403
    if ticket.get('userId') != user['id'] and user.get('role') == 'ADMISSIONS_OFFICER' and ticket.get('category') != 'Admissions':
        return jsonify({'success': False, 'message': 'This ticket is outside the Admissions support queue.'}), 403
    if ticket.get('userId') != user['id'] and user.get('role') == 'REGISTRAR' and ticket.get('category') not in ('Course Registration', 'Results'):
        return jsonify({'success': False, 'message': 'This ticket is outside the Registry support queue.'}), 403

    ticket.setdefault('messages', []).append({
        'sender': user['fullName'],
        'role': user['role'],
        'message': str(message).strip(),
        'timestamp': utc_now_iso(),
    })
    if user.get('role') not in ('STUDENT', 'APPLICANT') and ticket.get('status') == 'OPEN':
        ticket['status'] = 'IN_PROGRESS'
    db.save_state()
    return jsonify({'success': True, 'ticket': ticket})


@api_bp.patch('/support/<ticket_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR', 'ADMISSIONS_OFFICER', 'BURSAR')
def patch_support_ticket(ticket_id: str):
    ticket = next((t for t in db.get_state().get('supportTickets', []) if t.get('id') == ticket_id), None)
    if not ticket:
        return jsonify({'success': False, 'message': 'Ticket not found.'}), 404
    role = g.current_user.get('role')
    if role == 'BURSAR' and ticket.get('category') != 'Bursary & Payments':
        return jsonify({'success': False, 'message': 'This ticket is outside the Bursar support queue.'}), 403
    if role == 'ADMISSIONS_OFFICER' and ticket.get('category') != 'Admissions':
        return jsonify({'success': False, 'message': 'This ticket is outside the Admissions support queue.'}), 403
    if role == 'REGISTRAR' and ticket.get('category') not in ('Course Registration', 'Results'):
        return jsonify({'success': False, 'message': 'This ticket is outside the Registry support queue.'}), 403

    body = request.get_json(silent=True) or {}
    if body.get('status') is not None:
        ticket['status'] = body['status']
    if body.get('priority') is not None:
        ticket['priority'] = body['priority']
    if body.get('subject') is not None:
        ticket['subject'] = str(body['subject']).strip()
    if body.get('category') is not None:
        ticket['category'] = body['category']
    db.save_state()
    return jsonify({'success': True, 'ticket': ticket})


@api_bp.delete('/support/<ticket_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def delete_support_ticket(ticket_id: str):
    tickets = db.get_state().get('supportTickets', [])
    idx = next((i for i, t in enumerate(tickets) if t.get('id') == ticket_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Ticket not found.'}), 404
    tickets.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Support ticket deleted.'})


# ==================== AUDIT TRAIL & STATS ====================


@api_bp.get('/audit')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def get_audit_logs():
    action = request.args.get('action')
    search = request.args.get('search')
    try:
        limit = int(request.args.get('limit', 50))
    except Exception:
        limit = 50
    logs = db.get_state().get('auditLogs', [])
    if action:
        logs = [l for l in logs if l.get('action') == action]
    if search:
        q = str(search).lower()
        logs = [
            l
            for l in logs
            if q in str(l.get('action', '')).lower()
            or q in str(l.get('userEmail') or '').lower()
            or q in str(l.get('resource', '')).lower()
        ]
    return jsonify({'success': True, 'logs': logs[:limit]})


@api_bp.get('/dashboard/stats')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'RECTOR')
def get_dashboard_stats():
    state = db.get_state()
    staff_count = sum(1 for u in state.get('users', []) if u.get('role') in ('LECTURER', 'HOD', 'REGISTRAR', 'BURSAR'))
    total_revenue = sum(float(p.get('amount', 0)) for p in state.get('payments', []) if p.get('status') == 'VERIFIED')
    pending_apps = sum(1 for a in state.get('applications', []) if a.get('status') in ('SUBMITTED', 'UNDER_REVIEW'))
    pending_regs = sum(1 for r in state.get('registrations', []) if r.get('status') == 'SUBMITTED')
    return jsonify({
        'success': True,
        'stats': {
            'studentsCount': len(state.get('students', [])),
            'applicantsCount': len(state.get('applications', [])),
            'staffCount': staff_count,
            'coursesCount': len(state.get('courses', [])),
            'totalRevenue': total_revenue,
            'pendingApplications': pending_apps,
            'pendingRegistrations': pending_regs,
            'departmentsCount': len(state.get('departments', [])),
            'programmesCount': len(state.get('programmes', [])),
        },
    })


# ==================== CMS: NEWS, SLIDES, PAGE CONTENT ====================


@api_bp.get('/cms/news')
def get_cms_news():
    category = request.args.get('category')
    status = request.args.get('status')
    slider_only = request.args.get('sliderOnly')
    search = request.args.get('search')
    articles = list(db.get_state().get('newsArticles', []))
    if category and category != 'ALL':
        articles = [a for a in articles if a.get('category') == category]
    if status and status != 'ALL':
        articles = [a for a in articles if a.get('status') == status]
    if slider_only == 'true':
        articles = [a for a in articles if a.get('isFeaturedInSlider') and a.get('status') == 'PUBLISHED']
    if search:
        q = str(search).lower()
        articles = [
            a
            for a in articles
            if q in str(a.get('title', '')).lower()
            or q in str(a.get('summary', '')).lower()
            or q in str(a.get('content', '')).lower()
            or q in str(a.get('author', '')).lower()
        ]
    articles.sort(key=lambda a: str(a.get('publishedAt') or ''), reverse=True)
    return jsonify({'success': True, 'articles': articles})


@api_bp.get('/cms/news/<news_id>')
def get_cms_news_item(news_id: str):
    article = next(
        (a for a in db.get_state().get('newsArticles', []) if a.get('id') == news_id or a.get('slug') == news_id),
        None,
    )
    if not article:
        return jsonify({'success': False, 'message': 'Article not found.'}), 404
    article['views'] = int(article.get('views') or 0) + 1
    db.save_state()
    return jsonify({'success': True, 'article': article})


@api_bp.post('/cms/news')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def create_cms_news():
    body = request.get_json(silent=True) or {}
    title = body.get('title')
    summary = body.get('summary')
    content = body.get('content')
    if not title or not summary or not content:
        return jsonify({'success': False, 'message': 'Title, summary, and content are required.'}), 400

    slug = re.sub(r'(^-|-$)+', '', re.sub(r'[^a-z0-9]+', '-', str(title).lower()))[:80]
    actor = g.current_user
    new_article = {
        'id': f'news-{int(time.time() * 1000)}',
        'title': str(title).strip(),
        'slug': f'{slug}-{random.randint(0, 999)}',
        'summary': str(summary).strip(),
        'content': str(content).strip(),
        'category': body.get('category') or 'Academics',
        'imageUrl': body.get('imageUrl') or '',
        'isFeaturedInSlider': bool(body.get('isFeaturedInSlider')),
        'status': body.get('status') or 'PUBLISHED',
        'author': str(body['author']).strip() if body.get('author') else actor['fullName'],
        'publishedAt': utc_now_iso(),
        'views': 0,
    }
    db.get_state().setdefault('newsArticles', []).insert(0, new_article)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='NEWS_ARTICLE_CREATED',
        resource='CMS_NEWS',
        details={'articleId': new_article['id'], 'title': new_article['title'], 'status': new_article['status']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'article': new_article}), 201


@api_bp.put('/cms/news/<news_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def update_cms_news(news_id: str):
    article = next((a for a in db.get_state().get('newsArticles', []) if a.get('id') == news_id), None)
    if not article:
        return jsonify({'success': False, 'message': 'Article not found.'}), 404
    body = request.get_json(silent=True) or {}
    if body.get('title'):
        article['title'] = str(body['title']).strip()
    if body.get('summary'):
        article['summary'] = str(body['summary']).strip()
    if body.get('content'):
        article['content'] = str(body['content']).strip()
    if body.get('category'):
        article['category'] = body['category']
    if 'imageUrl' in body and body['imageUrl'] is not None:
        article['imageUrl'] = body['imageUrl']
    if 'isFeaturedInSlider' in body and body['isFeaturedInSlider'] is not None:
        article['isFeaturedInSlider'] = bool(body['isFeaturedInSlider'])
    if body.get('status'):
        article['status'] = body['status']
    if body.get('author'):
        article['author'] = str(body['author']).strip()

    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='NEWS_ARTICLE_UPDATED',
        resource='CMS_NEWS',
        details={'articleId': article['id'], 'title': article['title']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'article': article})


@api_bp.delete('/cms/news/<news_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def delete_cms_news(news_id: str):
    articles = db.get_state().get('newsArticles', [])
    idx = next((i for i, a in enumerate(articles) if a.get('id') == news_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Article not found.'}), 404
    removed = articles.pop(idx)
    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='NEWS_ARTICLE_DELETED',
        resource='CMS_NEWS',
        details={'articleId': news_id, 'title': removed.get('title')},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'message': 'Article deleted successfully.'})


@api_bp.patch('/cms/news/<news_id>/toggle-slider')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def toggle_cms_news_slider(news_id: str):
    article = next((a for a in db.get_state().get('newsArticles', []) if a.get('id') == news_id), None)
    if not article:
        return jsonify({'success': False, 'message': 'Article not found.'}), 404
    article['isFeaturedInSlider'] = not bool(article.get('isFeaturedInSlider'))
    db.save_state()
    return jsonify({'success': True, 'isFeaturedInSlider': article['isFeaturedInSlider']})


@api_bp.get('/cms/slides')
def get_cms_slides():
    slides = list(db.get_state().get('sliderSlides', []))
    if request.args.get('activeOnly') == 'true':
        slides = [s for s in slides if s.get('isActive')]
    slides.sort(key=lambda s: int(s.get('order', 0)))
    return jsonify({'success': True, 'slides': slides})


@api_bp.post('/cms/slides')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def create_cms_slide():
    body = request.get_json(silent=True) or {}
    title = body.get('title')
    subtitle = body.get('subtitle')
    if not title or not subtitle:
        return jsonify({'success': False, 'message': 'Title and subtitle are required.'}), 400

    slides = db.get_state().setdefault('sliderSlides', [])
    new_slide = {
        'id': f'slide-{int(time.time() * 1000)}',
        'title': str(title).strip(),
        'subtitle': str(subtitle).strip(),
        'badge': body.get('badge') or 'College Update',
        'bgGradient': body.get('bgGradient') or 'from-emerald-950 via-emerald-900 to-slate-950',
        'accentColor': body.get('accentColor') or 'amber-400',
        'bgColor': body.get('bgColor') or '',
        'bgSecondaryColor': body.get('bgSecondaryColor') or '',
        'textColor': body.get('textColor') or '',
        'subtitleColor': body.get('subtitleColor') or '',
        'accentHex': body.get('accentHex') or '',
        'ctaBgColor': body.get('ctaBgColor') or '',
        'ctaTextColor': body.get('ctaTextColor') or '',
        'secondaryBtnBgColor': body.get('secondaryBtnBgColor') or '',
        'secondaryBtnTextColor': body.get('secondaryBtnTextColor') or '',
        'footerBarBgColor': body.get('footerBarBgColor') or '',
        'imageUrl': body.get('imageUrl') or '',
        'ctaText': body.get('ctaText') or 'Learn More',
        'ctaTab': body.get('ctaTab') or 'public',
        'ctaSubSection': body.get('ctaSubSection') or 'overview',
        'iconName': body.get('iconName') or 'Sparkles',
        'order': int(body['order']) if body.get('order') is not None else len(slides) + 1,
        'isActive': bool(body['isActive']) if body.get('isActive') is not None else True,
    }
    slides.append(new_slide)
    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='HERO_SLIDE_CREATED',
        resource='CMS_SLIDER',
        details={'slideId': new_slide['id'], 'title': new_slide['title']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'slide': new_slide}), 201


@api_bp.put('/cms/slides/<slide_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def update_cms_slide(slide_id: str):
    slide = next((s for s in db.get_state().get('sliderSlides', []) if s.get('id') == slide_id), None)
    if not slide:
        return jsonify({'success': False, 'message': 'Slide not found.'}), 404

    body = request.get_json(silent=True) or {}
    for field in (
        'title', 'subtitle', 'badge', 'ctaText',
    ):
        if body.get(field) is not None:
            slide[field] = str(body[field]).strip()
    for field in (
        'bgGradient', 'accentColor', 'bgColor', 'bgSecondaryColor', 'textColor',
        'subtitleColor', 'accentHex', 'ctaBgColor', 'ctaTextColor',
        'secondaryBtnBgColor', 'secondaryBtnTextColor', 'footerBarBgColor',
        'imageUrl', 'ctaTab', 'ctaSubSection', 'iconName',
    ):
        if field in body and body[field] is not None:
            slide[field] = body[field]
    if body.get('order') is not None:
        slide['order'] = int(body['order'])
    if body.get('isActive') is not None:
        slide['isActive'] = bool(body['isActive'])

    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='HERO_SLIDE_UPDATED',
        resource='CMS_SLIDER',
        details={'slideId': slide['id'], 'title': slide['title']},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'slide': slide})


@api_bp.delete('/cms/slides/<slide_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def delete_cms_slide(slide_id: str):
    slides = db.get_state().get('sliderSlides', [])
    idx = next((i for i, s in enumerate(slides) if s.get('id') == slide_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Slide not found.'}), 404
    removed = slides.pop(idx)
    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='HERO_SLIDE_DELETED',
        resource='CMS_SLIDER',
        details={'slideId': slide_id, 'title': removed.get('title')},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'message': 'Slide deleted successfully.'})


@api_bp.get('/cms/page-content')
def get_cms_page_content():
    return jsonify({'success': True, 'pageContent': db.get_state().get('pageContent', {})})


@api_bp.put('/cms/page-content')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN')
def update_cms_page_content():
    body = request.get_json(silent=True) or {}
    state = db.get_state()
    updated = {**state.get('pageContent', {}), **body}
    state['pageContent'] = updated
    db.save_state()
    actor = g.current_user
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='PAGE_CONTENT_UPDATED',
        resource='CMS_PAGE_BUILDER',
        details={'updatedFields': list(body.keys())},
        ip_address=client_ip(),
    )
    return jsonify({'success': True, 'pageContent': updated})
