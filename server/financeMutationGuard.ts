import type { NextFunction, Request, Response } from 'express';

type FinanceState = {
  invoices?: Array<Record<string, any>>;
  payments?: Array<Record<string, any>>;
};

export type FinanceGuardDecision = {
  status: number;
  code: string;
  message: string;
} | null;

/**
 * Prevent client-controlled invoice settlement and destructive payment-ledger
 * mutations. Payment settlement must be performed only by a verified backend
 * provider callback or an explicitly authorized reconciliation workflow.
 */
function isPositiveInvoiceAmount(value: unknown): boolean {
  if (typeof value !== 'number' && typeof value !== 'string') return false;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return false;
  const rounded = Math.round(amount * 100) / 100;
  return Math.abs(amount - rounded) <= 1e-7;
}

export function evaluateFinanceMutationGuard(
  method: string,
  requestPath: string,
  body: unknown,
  state: FinanceState
): FinanceGuardDecision {
  const verb = method.toUpperCase();
  const pathname = requestPath.split('?')[0].replace(/\/+$/, '').toLowerCase();
  const payload = body && typeof body === 'object' && !Array.isArray(body)
    ? body as Record<string, unknown>
    : {};

  const invoiceCollection = pathname === '/api/v1/finance/invoices';
  const invoiceItem = /^\/api\/v1\/finance\/invoices\/([^/]+)$/.exec(pathname);
  const paymentItem = /^\/api\/v1\/finance\/payments\/([^/]+)$/.exec(pathname);

  if (verb === 'POST' && invoiceCollection) {
    if (['status', 'amountPaid', 'paidAt', 'paymentReference', 'providerReference'].some(
      (field) => Object.prototype.hasOwnProperty.call(payload, field)
    )) {
      return {
        status: 400,
        code: 'INVOICE_SETTLEMENT_FIELDS_SERVER_CONTROLLED',
        message: 'Invoice settlement fields are controlled by the server and cannot be supplied when creating an invoice.',
      };
    }
    if (typeof payload.studentId !== 'string' || !payload.studentId.trim() ||
        typeof payload.title !== 'string' || !payload.title.trim() ||
        !isPositiveInvoiceAmount(payload.amount)) {
      return {
        status: 400,
        code: 'INVOICE_DATA_INVALID',
        message: 'A valid student ID, invoice title and positive amount (maximum two decimal places) are required.',
      };
    }
  }

  if (verb === 'PUT' && invoiceItem) {
    if (['status', 'amountPaid', 'paidAt', 'paymentReference', 'providerReference'].some(
      (field) => Object.prototype.hasOwnProperty.call(payload, field)
    )) {
      return {
        status: 400,
        code: 'INVOICE_SETTLEMENT_FIELDS_SERVER_CONTROLLED',
        message: 'Invoice settlement fields can only be changed by verified payment processing.',
      };
    }
    if (Object.prototype.hasOwnProperty.call(payload, 'amount') &&
        !isPositiveInvoiceAmount(payload.amount)) {
      return {
        status: 400,
        code: 'INVOICE_AMOUNT_INVALID',
        message: 'Invoice amount must be positive and have no more than two decimal places.',
      };
    }

    const invoiceId = decodeURIComponent(invoiceItem[1]);
    const invoice = (state.invoices || []).find((item) => item.id === invoiceId);
    if (invoice && (state.payments || []).some(
      (payment) => payment.invoiceId === invoiceId
    ) && ['amount', 'studentId', 'session'].some(
      (field) => Object.prototype.hasOwnProperty.call(payload, field)
    )) {
      return {
        status: 409,
        code: 'INVOICE_WITH_PAYMENT_HISTORY_LOCKED',
        message: 'Invoice amount, student and session cannot be changed after a payment record or attempt exists.',
      };
    }
  }

  if (verb === 'DELETE' && invoiceItem) {
    const invoiceId = decodeURIComponent(invoiceItem[1]);
    const hasPayments = (state.payments || []).some((payment) => payment.invoiceId === invoiceId);
    if (hasPayments) {
      return {
        status: 409,
        code: 'INVOICE_HAS_PAYMENT_HISTORY',
        message: 'An invoice with payment history cannot be deleted. Use an auditable adjustment or reversal process.',
      };
    }
  }

  if (verb === 'DELETE' && paymentItem) {
    const paymentId = decodeURIComponent(paymentItem[1]);
    const payment = (state.payments || []).find((item) => String(item.id) === paymentId);
    if (payment) {
      return {
        status: 409,
        code: 'PAYMENT_HISTORY_IMMUTABLE',
        message: 'Payment attempts and verification records cannot be deleted. Preserve the audit trail and use an auditable correction process instead.',
      };
    }
  }

  return null;
}

export function financeMutationGuard(req: Request, res: Response, next: NextFunction): void {
  const verb = req.method.toUpperCase();
  const pathname = req.path.replace(/\/+$/, '').toLowerCase();
  const invoiceCollection = pathname === '/api/v1/finance/invoices';
  const invoiceItem = /^\/api\/v1\/finance\/invoices\/([^/]+)$/.test(pathname);
  const paymentItem = /^\/api\/v1\/finance\/payments\/([^/]+)$/.test(pathname);
  const targetMutation =
    (verb === 'POST' && invoiceCollection) ||
    (verb === 'PUT' && invoiceItem) ||
    (verb === 'DELETE' && (invoiceItem || paymentItem));

  if (!targetMutation) {
    next();
    return;
  }

  // Authenticate before returning policy details or inspecting payment history.
  void import('./auth').then(({ authenticateToken }) => {
    authenticateToken(req as import('./auth').AuthenticatedRequest, res, () => {
      const quickDecision = evaluateFinanceMutationGuard(
        verb,
        pathname,
        req.body,
        { invoices: [], payments: [] }
      );
      if (quickDecision) {
        res.status(quickDecision.status).json({
          success: false,
          code: quickDecision.code,
          message: quickDecision.message,
        });
        return;
      }

      const payload = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? req.body as Record<string, unknown>
        : {};
      const needsState =
        (verb === 'DELETE' && (invoiceItem || paymentItem)) ||
        (verb === 'PUT' && invoiceItem &&
          ['amount', 'studentId', 'session'].some((field) =>
            Object.prototype.hasOwnProperty.call(payload, field)
          ));

      if (!needsState) {
        next();
        return;
      }

      void import('./db').then(({ db }) => {
        const decision = evaluateFinanceMutationGuard(
          verb,
          pathname,
          req.body,
          db.getState()
        );
        if (decision) {
          res.status(decision.status).json({
            success: false,
            code: decision.code,
            message: decision.message,
          });
          return;
        }
        next();
      }).catch((error: unknown) => {
        console.error('[EDOCASTI] Finance mutation guard failed closed:', error instanceof Error ? error.message : 'Unknown error');
        res.status(503).json({
          success: false,
          code: 'FINANCE_GUARD_UNAVAILABLE',
          message: 'Finance operation is temporarily unavailable because its integrity checks could not be completed.',
        });
      });
    });
  }).catch((error: unknown) => {
    console.error('[EDOCASTI] Finance authorization guard failed closed:', error instanceof Error ? error.message : 'Unknown error');
    res.status(503).json({
      success: false,
      code: 'FINANCE_GUARD_UNAVAILABLE',
      message: 'Finance operation is temporarily unavailable because its authorization checks could not be completed.',
    });
  });
}
