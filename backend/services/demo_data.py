import copy
import json
import os
from typing import Any, Dict, List

from backend.db import db, utc_now_iso

MANIFEST_KEY = 'demoSeedManifest'


def _assert_demo_controls_enabled() -> None:
    if os.environ.get('EDOCASTI_DISABLE_DEMO_CONTROLS') == 'true':
        raise RuntimeError('Demo data controls have been disabled in this environment.')


def _snapshot(value: Any) -> str:
    return json.dumps(value, sort_keys=True, default=str)


def get_demo_seed_status() -> Dict[str, Any]:
    _assert_demo_controls_enabled()
    state = db.get_state()
    manifest = state.get(MANIFEST_KEY)
    conflicts: List[Dict[str, Any]] = []

    for change in (manifest or {}).get('changes', []):
        col = change['collection']
        rec_id = change['id']
        current = next((r for r in state.get(col, []) if r.get('id') == rec_id), None)
        if not current:
            conflicts.append({'collection': col, 'id': rec_id, 'issue': 'missing', 'changedFields': []})
            continue
        if _snapshot(current) == _snapshot(change['after']):
            continue
        after_dict = change.get('after') or {}
        keys = set(after_dict.keys()) | set(current.keys())
        changed_fields = sorted(k for k in keys if _snapshot(current.get(k)) != _snapshot(after_dict.get(k)))
        conflicts.append({'collection': col, 'id': rec_id, 'issue': 'changed', 'changedFields': changed_fields})

    return {
        'success': True,
        'seeded': bool(manifest),
        'createdAt': manifest.get('createdAt') if manifest else None,
        'recordCount': len(manifest.get('changes', [])) if manifest else 0,
        'conflicts': conflicts,
        'counts': {
            'users': len(state.get('users', [])),
            'departments': len(state.get('departments', [])),
            'programmes': len(state.get('programmes', [])),
            'courses': len(state.get('courses', [])),
            'students': len(state.get('students', [])),
            'registrations': len(state.get('registrations', [])),
            'results': len(state.get('results', [])),
            'invoices': len(state.get('invoices', [])),
        },
    }


def seed_demo_academic_data(actor: Dict[str, str]) -> Dict[str, Any]:
    _assert_demo_controls_enabled()
    state = db.get_state()
    if state.get(MANIFEST_KEY):
        raise ValueError('Demo data is already seeded. Unseed it before running Seed again.')

    users = state.get('users', [])
    hod = next((u for u in users if u.get('id') == 'usr-hod-agric' and u.get('role') == 'HOD'), None)
    lecturer = next((u for u in users if u.get('id') == 'usr-lecturer-agric' and u.get('role') == 'LECTURER'), None)
    student_user = next((u for u in users if u.get('id') == 'usr-student-1' and u.get('role') == 'STUDENT'), None)
    exam_officer = next((u for u in users if u.get('id') == 'usr-examofficer' and u.get('role') == 'EXAM_OFFICER'), None)

    if not all([hod, lecturer, student_user, exam_officer]):
        raise ValueError('Required demo user accounts are missing. Restore the standard HOD, Lecturer, Student and Exam Officer accounts first.')

    if hod.get('departmentId') != 'dept-agric' or lecturer.get('departmentId') != 'dept-agric':
        raise ValueError('The HOD and Lecturer demo accounts are not linked to the expected Agriculture department. No records were changed.')

    course_ids = [
        'demo-e2e-course-agric' if idx == 0 else f'demo-e2e-course-agric-{idx + 1:02d}'
        for idx in range(8)
    ]
    existing_dept = next((d for d in state.get('departments', []) if d.get('id') == 'dept-agric'), None)
    ids_to_check = (
        ([] if existing_dept else ['dept-agric'])
        + ['demo-e2e-programme-agric']
        + course_ids
        + ['demo-e2e-student-agric', 'demo-e2e-registration-agric', 'demo-e2e-result-agric']
    )

    preserved_student = next((r for r in state.get('students', []) if r.get('id') == 'demo-e2e-student-agric'), None)
    if preserved_student and preserved_student.get('userId') != student_user['id']:
        raise ValueError('The existing demo student record is linked to a different account. Refusing to overwrite it.')

    existing_ids = set(
        [r.get('id') for r in state.get('departments', [])]
        + [r.get('id') for r in state.get('programmes', [])]
        + [r.get('id') for r in state.get('courses', [])]
        + [r.get('id') for r in state.get('students', []) if r.get('id') != 'demo-e2e-student-agric']
        + [r.get('id') for r in state.get('registrations', [])]
        + [r.get('id') for r in state.get('results', [])]
    )
    if any(i in existing_ids for i in ids_to_check):
        raise ValueError('A demo seed identifier already exists without a matching seed manifest. Refusing to overwrite existing data.')

    changes: List[Dict[str, Any]] = []

    def add(collection: str, record: Dict[str, Any]) -> None:
        state.setdefault(collection, []).append(record)
        changes.append({'collection': collection, 'id': record['id'], 'before': None, 'after': copy.deepcopy(record)})

    now = utc_now_iso()
    department = existing_dept or {
        'id': 'dept-agric',
        'code': 'E2E-AGRIC',
        'name': '[DEMO] Agriculture Department',
        'hodId': hod['id'],
    }
    programme = {
        'id': 'demo-e2e-programme-agric',
        'departmentId': department['id'],
        'code': 'E2E-NDAG',
        'name': '[DEMO] National Diploma in Agriculture',
        'qualification': 'ND',
        'semester': 'First Semester',
        'durationYears': 2,
        'description': 'Automated staging workflow test programme.',
        'requirements': [],
    }
    course_specs = [
        {'code': 'E2E-AGR101', 'title': '[DEMO] Introduction to Agriculture', 'creditUnits': 2},
        {'code': 'E2E-AGR103', 'title': '[DEMO] Principles of Crop Production', 'creditUnits': 2},
        {'code': 'E2E-AGR105', 'title': '[DEMO] Principles of Animal Production', 'creditUnits': 2},
        {'code': 'E2E-AGR107', 'title': '[DEMO] Soil Science Fundamentals', 'creditUnits': 2},
        {'code': 'E2E-AGR109', 'title': '[DEMO] Agricultural Economics', 'creditUnits': 2},
        {'code': 'E2E-AGR111', 'title': '[DEMO] Farm Power and Machinery', 'creditUnits': 2},
        {'code': 'E2E-AGR113', 'title': '[DEMO] Agricultural Extension', 'creditUnits': 2},
        {'code': 'E2E-AGR115', 'title': '[DEMO] Basic Farm Management', 'creditUnits': 2},
    ]
    courses = [
        {
            'id': course_ids[idx],
            'departmentId': department['id'],
            'programmeId': programme['id'],
            'code': spec['code'],
            'title': spec['title'],
            'creditUnits': spec['creditUnits'],
            'level': 'ND I',
            'semester': 'First Semester',
            'lecturerId': lecturer['id'],
            'lecturerName': lecturer['fullName'],
            'isCompulsory': True,
        }
        for idx, spec in enumerate(course_specs)
    ]
    course = courses[0]
    current_session = (state.get('settings') or {}).get('currentSession') or '2025/2026'
    student = preserved_student or {
        'id': 'demo-e2e-student-agric',
        'matricNumber': 'E2E/ND/2026/001',
        'userId': student_user['id'],
        'programmeId': programme['id'],
        'departmentId': department['id'],
        'level': 'ND I',
        'sessionAdmitted': current_session,
        'academicStatus': 'Good Standing',
        'progressionStage': 'ND_I',
        'progressionStatus': 'ACTIVE',
        'extensionYear': 0,
        'gender': 'Not specified',
        'dob': '2000-01-01',
        'emergencyContact': 'Staging demo only',
        'nextOfKin': 'Staging demo only',
        'cgpa': 0,
        'totalCreditsEarned': 0,
        'acceptanceFeePaid': False,
        'acceptanceFeeAmount': 15000,
    }
    registration = {
        'id': 'demo-e2e-registration-agric',
        'studentId': student['id'],
        'session': current_session,
        'semester': 'First Semester',
        'level': 'ND I',
        'courseIds': [c['id'] for c in courses],
        'totalCredits': sum(c['creditUnits'] for c in courses),
        'status': 'SUBMITTED',
        'createdAt': now,
    }
    result = {
        'id': 'demo-e2e-result-agric',
        'courseId': course['id'],
        'studentId': student['id'],
        'matricNumber': student['matricNumber'],
        'studentName': student_user['fullName'],
        'session': registration['session'],
        'semester': registration['semester'],
        'caScore': 24,
        'examScore': 56,
        'totalScore': 80,
        'grade': 'A',
        'gradePoint': 5,
        'status': 'SUBMITTED',
        'submittedBy': f"{lecturer['fullName']} ({lecturer['role']})",
    }

    if not existing_dept:
        add('departments', department)
    add('programmes', programme)
    for item in courses:
        add('courses', item)
    if not preserved_student:
        add('students', student)
    add('registrations', registration)
    add('results', result)

    exam_officer_before = copy.deepcopy(exam_officer)
    exam_officer['departmentId'] = department['id']
    changes.append({
        'collection': 'users',
        'id': exam_officer['id'],
        'before': exam_officer_before,
        'after': copy.deepcopy(exam_officer),
    })

    state[MANIFEST_KEY] = {'version': 1, 'createdAt': now, 'changes': changes}
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='STAGING_DEMO_DATA_SEEDED',
        resource='STAGING_DEMO_DATA',
        details={'recordCount': len(changes), 'ids': [c['id'] for c in changes]},
    )
    return {'success': True, 'message': 'Demo academic workflow data created.', 'recordCount': len(changes)}


def unseed_demo_academic_data(actor: Dict[str, str]) -> Dict[str, Any]:
    _assert_demo_controls_enabled()
    state = db.get_state()
    manifest = state.get(MANIFEST_KEY)
    if not manifest:
        raise ValueError('No tracked demo data is currently seeded.')

    for change in manifest.get('changes', []):
        current = next((r for r in state.get(change['collection'], []) if r.get('id') == change['id']), None)
        if not current or _snapshot(current) != _snapshot(change['after']):
            raise ValueError('Unseed stopped safely: one or more seeded records have been edited or removed. No records were deleted. Review the demo records before trying again.')

    for change in reversed(manifest.get('changes', [])):
        records = state.get(change['collection'], [])
        idx = next((i for i, r in enumerate(records) if r.get('id') == change['id']), -1)
        if change['before'] is None:
            if idx != -1:
                records.pop(idx)
        elif idx != -1:
            records[idx] = change['before']

    state.pop(MANIFEST_KEY, None)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='STAGING_DEMO_DATA_UNSEEDED',
        resource='STAGING_DEMO_DATA',
        details={'recordCount': len(manifest['changes']), 'ids': [c['id'] for c in manifest['changes']]},
    )
    return {
        'success': True,
        'message': 'Tracked demo data removed; pre-existing account settings restored.',
        'recordCount': len(manifest['changes']),
    }


def preserve_edited_demo_student_and_clean(actor: Dict[str, str]) -> Dict[str, Any]:
    _assert_demo_controls_enabled()
    state = db.get_state()
    manifest = state.get(MANIFEST_KEY)
    if not manifest:
        raise ValueError('No tracked demo data is currently seeded.')

    student_change = next(
        (c for c in manifest.get('changes', []) if c['collection'] == 'students' and c['id'] == 'demo-e2e-student-agric'),
        None,
    )
    if not student_change or student_change['before'] is not None:
        raise ValueError('The tracked demo student is not in the expected seed-created state. No records were changed.')

    current_student = next((r for r in state.get('students', []) if r.get('id') == student_change['id']), None)
    if not current_student or current_student.get('userId') != 'usr-student-1':
        raise ValueError('The demo student record is missing or linked to an unexpected account. No records were changed.')

    current_without_photo = dict(current_student)
    original_without_photo = dict(student_change['after'])
    current_without_photo.pop('photoUrl', None)
    original_without_photo.pop('photoUrl', None)
    if _snapshot(current_without_photo) != _snapshot(original_without_photo):
        raise ValueError('The demo student has changes beyond photoUrl. No records were changed.')

    for change in manifest.get('changes', []):
        if change is student_change:
            continue
        current = next((r for r in state.get(change['collection'], []) if r.get('id') == change['id']), None)
        if not current or _snapshot(current) != _snapshot(change['after']):
            raise ValueError('Other seeded records have also changed or are missing. No records were changed; review the conflict report first.')

    for change in reversed(manifest.get('changes', [])):
        if change is student_change:
            continue
        records = state.get(change['collection'], [])
        idx = next((i for i, r in enumerate(records) if r.get('id') == change['id']), -1)
        if change['before'] is None:
            if idx != -1:
                records.pop(idx)
        elif idx != -1:
            records[idx] = change['before']

    removed_count = len(manifest['changes']) - 1
    state.pop(MANIFEST_KEY, None)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='STAGING_DEMO_DATA_CLEANED_PRESERVING_STUDENT',
        resource='STAGING_DEMO_DATA',
        details={'preservedStudentId': student_change['id'], 'preservedField': 'photoUrl', 'removedChangeCount': removed_count},
    )
    return {
        'success': True,
        'message': 'Unchanged demo records were removed. The edited student record and photo were preserved; Seed can now recreate the academic workflow around that student.',
        'recordCount': removed_count,
        'preservedStudentId': student_change['id'],
    }


def empty_database_except_users(actor: Dict[str, str]) -> Dict[str, Any]:
    _assert_demo_controls_enabled()
    state = db.get_state()

    keys_to_clear = [
        'departments',
        'programmes',
        'courses',
        'applications',
        'students',
        'registrations',
        'results',
        'feeSchedules',
        'invoices',
        'payments',
        'attendance',
        'supportTickets',
        'progressionHistory',
        'issuedDocuments',
    ]
    removed_counts = {k: len(state.get(k) or []) for k in keys_to_clear}

    for k in keys_to_clear + [
        'feeCatalogItems',
        'programFeeSchedules',
        'programFeeScheduleItems',
        'studentFeeObligations',
        'studentPayments',
        'studentPaymentAllocations',
    ]:
        state[k] = []

    state.pop(MANIFEST_KEY, None)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='DATABASE_EMPTIED_EXCEPT_USERS',
        resource='DATABASE',
        details={'preservedUsersCount': len(state.get('users', [])), 'removedCounts': removed_counts},
    )

    total_removed = sum(removed_counts.values())
    return {
        'success': True,
        'message': f"Database emptied ({total_removed} records removed). {len(state.get('users', []))} user account(s) preserved.",
        'preservedUsersCount': len(state.get('users', [])),
        'recordCount': total_removed,
    }


def reseed_database_defaults_preserving_users(actor: Dict[str, str]) -> Dict[str, Any]:
    _assert_demo_controls_enabled()
    state = db.get_state()
    fresh = db.generate_seed_data()

    preserved_users = state.setdefault('users', [])
    preserved_ids = {u.get('id') for u in preserved_users}
    for default_user in fresh['users']:
        if default_user['id'] not in preserved_ids:
            preserved_users.append(default_user)

    for k in (
        'departments',
        'programmes',
        'courses',
        'applications',
        'students',
        'registrations',
        'results',
        'feeSchedules',
        'invoices',
        'payments',
        'attendance',
        'supportTickets',
        'progressionHistory',
        'issuedDocuments',
        'feeCatalogItems',
        'programFeeSchedules',
        'programFeeScheduleItems',
        'studentFeeObligations',
        'studentPayments',
        'studentPaymentAllocations',
    ):
        state[k] = fresh.get(k, [])

    state.pop(MANIFEST_KEY, None)
    db.save_state()
    db.log_audit(
        user_id=actor['id'],
        user_email=actor['email'],
        action='DATABASE_RESEEDED_PRESERVING_USERS',
        resource='DATABASE',
        details={
            'preservedUsersCount': len(state['users']),
            'departments': len(state['departments']),
            'programmes': len(state['programmes']),
            'courses': len(state['courses']),
            'students': len(state['students']),
        },
    )
    return {
        'success': True,
        'message': f"Full default portal data reseeded cleanly while preserving {len(state['users'])} user account(s).",
        'recordCount': len(state['departments']) + len(state['programmes']) + len(state['courses']) + len(state['students']),
    }
