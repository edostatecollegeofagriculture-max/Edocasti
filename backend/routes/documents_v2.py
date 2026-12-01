import random
import time
from datetime import datetime, timedelta, timezone

from flask import Blueprint, g, jsonify, request

from backend.auth import authenticate_token, require_roles
from backend.db import db, utc_now_iso
from backend.services.acceptance_fee import (
    has_student_paid_acceptance_fee,
    resolve_acceptance_fee_amount,
)
from backend.services.progression import (
    compute_honours_class_from_cgpa,
    evaluate_nd_graduation_eligibility,
)

documents_v2_bp = Blueprint('documents_v2', __name__)


def _client_ip() -> str:
    return request.headers.get('X-Forwarded-For', request.remote_addr or 'unknown').split(',')[0].strip()


@documents_v2_bp.get('/')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def list_documents_v2():
    state = db.get_state()
    docs = []
    for doc in state.get('issuedDocuments') or []:
        inv = next((i for i in state.get('invoices', []) if i.get('id') == doc.get('invoiceId')), None)
        published_results = []
        for r in state.get('results', []):
            if r.get('studentId') == doc.get('studentId') and r.get('status') == 'PUBLISHED':
                crs = next((c for c in state.get('courses', []) if c.get('id') == r.get('courseId')), None)
                published_results.append({
                    **r,
                    'courseCode': crs.get('code') if crs else r.get('courseId'),
                    'courseTitle': crs.get('title') if crs else 'Course',
                    'creditUnits': crs.get('creditUnits', 3) if crs else 3,
                })
        docs.append({
            **doc,
            'paymentStatus': inv.get('status', 'UNPAID') if inv else 'UNPAID',
            'resultsSnapshot': published_results,
        })
    return jsonify({'success': True, 'documents': docs})


@documents_v2_bp.get('/my-documents')
@authenticate_token
def get_my_documents_v2():
    state = db.get_state()
    user = g.current_user
    student = next((s for s in state.get('students', []) if s.get('userId') == user['id']), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student profile not found.'}), 404

    usr = next((u for u in state.get('users', []) if u.get('id') == student.get('userId')), None)
    admission_app = next(
        (
            a
            for a in state.get('applications', [])
            if a.get('userId') == student.get('userId') and a.get('status') == 'ACCEPTED'
        ),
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
    acceptance_fee_amount = student.get('acceptanceFeeAmount') or resolve_acceptance_fee_amount(state, student)

    issued_docs = []
    for doc in state.get('issuedDocuments') or []:
        if doc.get('studentId') != student['id']:
            continue
        inv = next((i for i in state.get('invoices', []) if i.get('id') == doc.get('invoiceId')), None)
        payment_status = inv.get('status', 'UNPAID') if inv else 'UNPAID'
        requires_acceptance = doc.get('type') == 'FINAL_CERTIFICATE'
        is_unlocked = payment_status == 'PAID' and (not requires_acceptance or acceptance_paid)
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
            'paymentStatus': payment_status,
            'acceptanceFeePaid': acceptance_paid,
            'acceptanceFeeAmount': acceptance_fee_amount,
            'isUnlocked': is_unlocked,
        }
        if published_results is not None:
            item['resultsSnapshot'] = published_results
        issued_docs.append(item)

    return jsonify({
        'success': True,
        'documents': [*admission_letter, *issued_docs],
        'acceptanceFeePaid': acceptance_paid,
        'acceptanceFeeAmount': acceptance_fee_amount,
    })


@documents_v2_bp.post('/generate')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def generate_document_v2():
    body = request.get_json(silent=True) or {}
    student_id = body.get('studentId')
    doc_type = body.get('type')
    fee_amount = body.get('feeAmount')
    remarks = body.get('remarks')
    classification = body.get('classification')

    if not student_id or doc_type not in ('TRANSCRIPT', 'FINAL_CERTIFICATE'):
        return jsonify({
            'success': False,
            'message': 'Valid studentId and document type (TRANSCRIPT or FINAL_CERTIFICATE) are required.',
        }), 400

    state = db.get_state()
    student = next((s for s in state.get('students', []) if s.get('id') == student_id), None)
    if not student:
        return jsonify({'success': False, 'message': 'Student not found.'}), 404

    usr = next((u for u in state.get('users', []) if u.get('id') == student.get('userId')), None)
    prog = next((p for p in state.get('programmes', []) if p.get('id') == student.get('programmeId')), None)
    dept = next((d for d in state.get('departments', []) if d.get('id') == student.get('departmentId')), None)
    app = next((a for a in state.get('applications', []) if a.get('userId') == student.get('userId')), None)

    existing = next(
        (d for d in (state.get('issuedDocuments') or []) if d.get('studentId') == student_id and d.get('type') == doc_type),
        None,
    )
    if existing:
        label = 'Transcript' if doc_type == 'TRANSCRIPT' else 'Final Certificate'
        return jsonify({
            'success': False,
            'message': f'{label} has already been generated for this student.',
        }), 409

    actor = g.current_user
    ip = _client_ip()

    if doc_type == 'FINAL_CERTIFICATE':
        eligibility = evaluate_nd_graduation_eligibility(state, student_id)
        if eligibility.get('currentStage') != 'GRADUATED':
            db.log_audit(
                user_id=actor['id'],
                user_email=actor['email'],
                action='DOCUMENT_GENERATION_BLOCKED_NOT_GRADUATED',
                resource='DOCUMENT',
                details={'studentId': student_id, 'type': doc_type, 'currentStage': eligibility.get('currentStage')},
                ip_address=ip,
            )
            return jsonify({
                'success': False,
                'message': 'Final certificate can only be issued to graduated students.',
                'currentStage': eligibility.get('currentStage'),
            }), 409

    unpaid_obligations = [
        o for o in (state.get('studentFeeObligations') or [])
        if o.get('studentId') == student_id and float(o.get('balance', 0)) > 0
    ]
    unpaid_invoices = [
        i for i in (state.get('invoices') or [])
        if i.get('studentId') == student_id
        and i.get('status') != 'PAID'
        and not str(i.get('id', '')).startswith('inv-doc-')
    ]

    if unpaid_obligations or unpaid_invoices:
        db.log_audit(
            user_id=actor['id'],
            user_email=actor['email'],
            action='DOCUMENT_GENERATION_BLOCKED_UNPAID_FEES',
            resource='DOCUMENT',
            details={
                'studentId': student_id,
                'type': doc_type,
                'unpaidObligationCount': len(unpaid_obligations),
                'unpaidInvoiceCount': len(unpaid_invoices),
                'totalObligationBalance': sum(float(o.get('balance', 0)) for o in unpaid_obligations),
                'totalInvoiceBalance': sum(float(i.get('amount', 0)) - float(i.get('amountPaid', 0)) for i in unpaid_invoices),
            },
            ip_address=ip,
        )
        doc_label = 'certificate' if doc_type == 'FINAL_CERTIFICATE' else 'transcript'
        total_items = len(unpaid_obligations) + len(unpaid_invoices)
        return jsonify({
            'success': False,
            'message': f'Cannot generate {doc_label}: {total_items} unpaid fee item(s).',
            'unpaidObligations': [
                {
                    'kind': 'OBLIGATION',
                    'id': o.get('id'),
                    'feeName': o.get('feeNameSnapshot'),
                    'session': o.get('session'),
                    'level': o.get('level'),
                    'amountDue': o.get('amountDue'),
                    'amountPaid': o.get('amountPaid'),
                    'balance': o.get('balance'),
                }
                for o in unpaid_obligations
            ],
            'unpaidInvoices': [
                {
                    'kind': 'INVOICE',
                    'id': i.get('id'),
                    'feeName': i.get('title'),
                    'session': i.get('session'),
                    'amountDue': i.get('amount'),
                    'amountPaid': i.get('amountPaid'),
                    'balance': float(i.get('amount', 0)) - float(i.get('amountPaid', 0)),
                }
                for i in unpaid_invoices
            ],
        }), 409

    settings = state.get('settings', {})
    default_fee = (
        settings.get('transcriptFee') or 10000
        if doc_type == 'TRANSCRIPT'
        else settings.get('certificateFee') or 25000
    )
    resolved_fee = float(fee_amount) if fee_amount is not None else float(default_fee)

    now_ms = int(time.time() * 1000)
    current_session = settings.get('currentSession', '2025/2026')
    inv = {
        'id': f'inv-doc-{now_ms}',
        'invoiceNumber': f"INV/{current_session[:4]}/{random.randint(10000, 99999)}",
        'studentId': student['id'],
        'session': current_session,
        'title': (
            'Official Academic Transcript Processing Fee'
            if doc_type == 'TRANSCRIPT'
            else 'Final Graduation Certificate Issuance Fee'
        ),
        'amount': resolved_fee,
        'amountPaid': 0,
        'status': 'PAID' if resolved_fee <= 0 else 'UNPAID',
        'dueDate': (datetime.now(timezone.utc) + timedelta(days=30)).strftime('%Y-%m-%d'),
        'createdAt': utc_now_iso(),
    }
    state.setdefault('invoices', []).append(inv)

    issued_list = state.setdefault('issuedDocuments', [])
    prefix = 'TRN' if doc_type == 'TRANSCRIPT' else 'CERT'
    year = datetime.now(timezone.utc).year
    doc_number = f'{prefix}/EDOCASTI/{year}/{str(len(issued_list) + 1).zfill(4)}'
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
        'title': (
            'Official Academic Transcript'
            if doc_type == 'TRANSCRIPT'
            else 'Final Diploma / Graduation Certificate'
        ),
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
        ip_address=ip,
    )

    return jsonify({
        'success': True,
        'document': {**doc, 'paymentStatus': inv['status']},
        'invoice': inv,
    }), 201


@documents_v2_bp.put('/<doc_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def update_document_v2(doc_id: str):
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


@documents_v2_bp.delete('/<doc_id>')
@authenticate_token
@require_roles('SUPER_ADMIN', 'INSTITUTION_ADMIN', 'REGISTRAR')
def delete_document_v2(doc_id: str):
    state = db.get_state()
    docs = state.get('issuedDocuments') or []
    idx = next((i for i, d in enumerate(docs) if d.get('id') == doc_id), -1)
    if idx == -1:
        return jsonify({'success': False, 'message': 'Document not found.'}), 404
    docs.pop(idx)
    db.save_state()
    return jsonify({'success': True, 'message': 'Issued document deleted.'})
