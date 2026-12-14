import random
import time
from typing import Any, Dict, Optional, Tuple

from backend.db import utc_now_iso

DEFAULT_ACCEPTANCE_FEE = 15000
ALLOWED_CHANNELS = {'Remita', 'Bank Transfer', 'Interswitch', 'Card'}


def resolve_acceptance_fee_amount(state: Dict[str, Any], student: Optional[Dict[str, Any]] = None) -> float:
    schedules = [
        fee
        for fee in (state.get('feeSchedules') or [])
        if str(fee.get('category', '')).strip().lower() == 'acceptance'
        and isinstance(fee.get('amount'), (int, float))
        and float(fee['amount']) > 0
    ]
    if not schedules:
        return DEFAULT_ACCEPTANCE_FEE

    if student:
        current_session = (state.get('settings') or {}).get('currentSession')
        for fee in schedules:
            if (
                fee.get('programmeId') == student.get('programmeId')
                and (not fee.get('level') or fee.get('level') == 'All' or fee.get('level') == student.get('level'))
                and (
                    not fee.get('session')
                    or fee.get('session') == student.get('sessionAdmitted')
                    or fee.get('session') == current_session
                )
            ):
                return float(fee['amount'])

        for fee in schedules:
            if fee.get('programmeId') == student.get('programmeId'):
                return float(fee['amount'])

        for fee in schedules:
            if not fee.get('programmeId') and (
                not fee.get('level') or fee.get('level') == 'All' or fee.get('level') == student.get('level')
            ):
                return float(fee['amount'])

    return float(schedules[0].get('amount') or DEFAULT_ACCEPTANCE_FEE)


def has_student_paid_acceptance_fee(state: Dict[str, Any], student: Optional[Dict[str, Any]]) -> bool:
    if not student:
        return False
    if student.get('acceptanceFeePaid') is True:
        return True

    student_id = student.get('id')
    for inv in state.get('invoices') or []:
        if (
            inv.get('studentId') == student_id
            and inv.get('status') == 'PAID'
            and (str(inv.get('id', '')).startswith('inv-acc-') or 'acceptance' in str(inv.get('title', '')).lower())
        ):
            return True

    for ob in state.get('studentFeeObligations') or []:
        if (
            ob.get('studentId') == student_id
            and float(ob.get('balance', 0)) <= 0
            and ob.get('status') == 'PAID'
            and 'acceptance' in str(ob.get('feeNameSnapshot', '')).lower()
        ):
            return True

    return False


def settle_student_acceptance_fee_mock(
    state: Dict[str, Any],
    student: Dict[str, Any],
    requested_channel: Optional[str] = None,
) -> Dict[str, Any]:
    existing_amount = student.get('acceptanceFeeAmount')
    amount = (
        float(existing_amount)
        if existing_amount and float(existing_amount) > 0
        else resolve_acceptance_fee_amount(state, student)
    )

    student_id = student['id']
    invoices = state.setdefault('invoices', [])
    payments = state.setdefault('payments', [])

    existing_paid_inv = next(
        (
            inv
            for inv in invoices
            if inv.get('studentId') == student_id
            and inv.get('status') == 'PAID'
            and (str(inv.get('id', '')).startswith('inv-acc-') or 'acceptance' in str(inv.get('title', '')).lower())
        ),
        None,
    )

    now_ms = int(time.time() * 1000)
    now_iso = utc_now_iso()
    current_session = (state.get('settings') or {}).get('currentSession') or student.get('sessionAdmitted') or '2025/2026'

    if has_student_paid_acceptance_fee(state, student):
        existing_tx = next(
            (
                p
                for p in payments
                if p.get('studentId') == student_id
                and (
                    (existing_paid_inv and p.get('invoiceId') == existing_paid_inv.get('id'))
                    or (student.get('acceptancePaymentRef') and p.get('reference') == student.get('acceptancePaymentRef'))
                )
            ),
            None,
        )
        student['acceptanceFeePaid'] = True
        student['acceptanceFeeAmount'] = amount
        inv_obj = existing_paid_inv or {
            'id': f'inv-acc-settled-{student_id}',
            'invoiceNumber': f"INV/{current_session[:4]}/ACC-{student_id[-4:]}",
            'studentId': student_id,
            'session': current_session,
            'title': 'Admission Acceptance Fee',
            'amount': amount,
            'amountPaid': amount,
            'status': 'PAID',
            'dueDate': now_iso.split('T')[0],
            'createdAt': student.get('acceptancePaidAt') or now_iso,
        }
        tx_obj = existing_tx or {
            'id': f'pay-acc-{now_ms}',
            'reference': student.get('acceptancePaymentRef') or f'EDOCASTI-ACC-{str(now_ms)[-6:]}',
            'invoiceId': inv_obj['id'],
            'studentId': student_id,
            'amount': amount,
            'channel': 'Remita',
            'status': 'VERIFIED',
            'providerReference': f'RRR-ACC-{str(now_ms)[-6:]}',
            'paidAt': student.get('acceptancePaidAt') or now_iso,
            'verifiedBy': 'Mock Payment Gateway Reconciler',
        }
        return {
            'student': student,
            'invoice': inv_obj,
            'transaction': tx_obj,
            'alreadyPaid': True,
        }

    channel = requested_channel if requested_channel in ALLOWED_CHANNELS else 'Remita'

    invoice = next(
        (
            inv
            for inv in invoices
            if inv.get('studentId') == student_id
            and inv.get('status') != 'PAID'
            and (str(inv.get('id', '')).startswith('inv-acc-') or 'acceptance' in str(inv.get('title', '')).lower())
        ),
        None,
    )

    if not invoice:
        invoice = {
            'id': f'inv-acc-{now_ms}',
            'invoiceNumber': f"INV/{current_session[:4]}/{random.randint(10000, 99999)}",
            'studentId': student_id,
            'session': current_session,
            'title': 'Admission Acceptance Fee (Clearance)',
            'amount': amount,
            'amountPaid': amount,
            'status': 'PAID',
            'dueDate': now_iso.split('T')[0],
            'createdAt': now_iso,
        }
        invoices.insert(0, invoice)
    else:
        invoice['amountPaid'] = invoice['amount']
        invoice['status'] = 'PAID'

    ref = f'EDOCASTI-ACC-{str(now_ms)[-6:]}{random.randint(100, 999)}'
    transaction = {
        'id': f'pay-acc-{now_ms}',
        'reference': ref,
        'invoiceId': invoice['id'],
        'studentId': student_id,
        'amount': invoice['amount'],
        'channel': channel,
        'status': 'VERIFIED',
        'providerReference': f'MOCK-RRR-{random.randint(1000, 9999)}-{str(now_ms)[-4:]}',
        'paidAt': now_iso,
        'verifiedBy': 'Mock Acceptance Gateway Reconciler',
    }
    payments.insert(0, transaction)

    student['acceptanceFeePaid'] = True
    student['acceptancePaidAt'] = now_iso
    student['acceptancePaymentRef'] = ref
    student['acceptanceFeeAmount'] = invoice['amount']

    return {
        'student': student,
        'invoice': invoice,
        'transaction': transaction,
        'alreadyPaid': False,
    }
