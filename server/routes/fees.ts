import {
  createFeeDesignation,
  listFeeDesignations,
  updateFeeDesignation,
  updateFeeDesignationAmount,
  setFeeDesignationActive,
  deleteFeeDesignation,
  listFeeWorkflowAssignments,
  saveFeeWorkflowAssignment,
  updateFeeWorkflowAssignment,
  deleteFeeWorkflowAssignment,
  listFeeWorkflowKeyOptions,
  createFeeWorkflowKeyOption,
  updateFeeWorkflowKeyOption,
  deleteFeeWorkflowKeyOption,
} from '../services/fees';
import { Router, type NextFunction, type Response } from 'express';
import {
  authenticateToken,
  requireRoles,
  type AuthenticatedRequest,
} from '../auth';
import { db } from '../db';
import {
  addFeeScheduleItem,
  cloneProgramFeeSchedule,
  createFeeCatalogItem,
  createProgramFeeSchedule,
  updateProgramFeeSchedule,
  deleteFeeCatalogItem,
  designateFeeCatalogItem,
  getProgramFeeSchedule,
  getStudentFeesPg,
  getStudentPaymentHistoryPg,
  listFeeCatalogItems,
  listProgramFeeSchedules,
  publishProgramFeeSchedule,
  recordFeePayment,
  removeFeeScheduleItem,
  setFeeScheduleActive,
  unpublishProgramFeeSchedule,
  updateFeeCatalogItem,
  createStudentIdCardObligation,
  updateFeeScheduleItem,
  deleteProgramFeeSchedule,
} from '../services/fees';

const feesRouter = Router();

const MANAGERS = ['BURSAR', 'SUPER_ADMIN'];
const VIEW_ROLES = [
  'SUPER_ADMIN',
  'BURSAR',
  'INSTITUTION_ADMIN',
  'RECTOR',
  'REGISTRAR',
  'ADMISSIONS_OFFICER',
  'HOD',
  'LECTURER',
  'EXAM_OFFICER',
];

function requireBursaryAuthority(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const user = req.user;
  if (!user) {
    return res.status(401).json({ success: false, message: 'Authentication required.' });
  }
  if (!MANAGERS.includes(user.role)) {
    return res.status(403).json({
      success: false,
      code: 'BURSAR_AUTHORITY_REQUIRED',
      message: `Forbidden. Only authorized Bursary personnel may manage fee catalog items, schedules, and fee designations (role '${user.role}' is not permitted).`,
    });
  }
  return next();
}

function clientIp(req: AuthenticatedRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded || req.ip || 'unknown';
  return String(raw).split(',')[0].trim();
}

feesRouter.get('/public-admission-fees', async (_req, res: Response) => {
  try {
    const [assignments, workflowOptions] = await Promise.all([
      listFeeWorkflowAssignments(),
      listFeeWorkflowKeyOptions(false),
    ]);

    const fees = assignments
      .filter((assignment) =>
        assignment.isActive === true &&
        assignment.feeCatalogItemId &&
        assignment.feeItem?.isActive === true &&
        Number.isFinite(Number(assignment.feeItem?.amount)) &&
        Number(assignment.feeItem?.amount) > 0
      )
      .map((assignment) => {
        const option = workflowOptions.find((item) =>
          item.workflowKey === assignment.workflowKey &&
          item.contextKey === assignment.contextKey
        );

        return {
          systemCode: option?.systemCode ?? null,
          workflowKey: assignment.workflowKey,
          contextKey: assignment.contextKey,
          name: assignment.feeItem!.name,
          amount: Number(assignment.feeItem?.amount),
        };
      });

    return res.json({ success: true, fees });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.use((req: AuthenticatedRequest, res: Response, next) => {
  if (req.method === 'OPTIONS') return next();
  return authenticateToken(req, res, () => {
    const isFeeConfigurationManagementRoute =
      /^(?:\/designations(?:\/[^/]+(?:\/(?:amount|active))?)?|\/workflow-assignments(?:\/[^/]+)?|\/workflow-key-options(?:\/[^/]+)?)\/?$/.test(req.path);

    if (
      process.env.FEE_MANAGEMENT_ENABLED !== 'true' &&
      !isFeeConfigurationManagementRoute
    ) {
      return res.status(503).json({
        success: false,
        code: 'FEE_MANAGEMENT_DISABLED',
        message: 'The fee management system is not currently available.',
      });
    }

    return next();
  });
});

function handleFeeError(res: Response, err: unknown) {
  const msg = err instanceof Error ? err.message : String(err || '');
  const explicitStatus = err && typeof (err as any).statusCode === 'number' ? Number((err as any).statusCode) : null;
  if (explicitStatus && explicitStatus >= 400 && explicitStatus < 600) {
    return res.status(explicitStatus).json({ success: false, message: msg });
  }
  if (msg.includes('Authentication required')) {
    return res.status(401).json({ success: false, message: 'Authentication is required.' });
  }
  if (msg.includes('not permitted') || msg.includes('only access your own')) {
    return res.status(403).json({
      success: false,
      message: 'You are not permitted to access this fee record.',
    });
  }
  if (
    msg.includes('required') ||
    msg.includes('must be') ||
    msg.includes('too long') ||
    msg.includes('cannot') ||
    msg.startsWith('Invalid ')
  ) {
    return res.status(400).json({ success: false, message: msg });
  }
  if (msg.includes('not found') || msg.includes('was not found')) {
    return res.status(404).json({ success: false, message: msg });
  }
  if (msg.includes('already') || msg.includes('published') || msg.includes('active schedule')) {
    return res.status(409).json({ success: false, message: msg });
  }
  return res.status(500).json({
    success: false,
    message: 'The fee operation could not be completed.',
  });
}

function bodyObject(req: AuthenticatedRequest): Record<string, any> {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    throw new Error('A valid request body is required.');
  }
  return req.body;
}

function reqString(val: unknown, field: string, maxLen = 256): string {
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`${field} is required.`);
  }
  const s = val.trim();
  if (s.length > maxLen) {
    throw new Error(`${field} cannot exceed ${maxLen} characters.`);
  }
  return s;
}

function reqAmount(val: unknown): number {
  if (typeof val === 'boolean' || typeof val !== 'number') {
    throw new Error('Amount must be positive and have no more than two decimal places.');
  }
  if (!Number.isFinite(val) || val <= 0 || Math.round(val * 100) !== val * 100) {
    throw new Error('Amount must be positive and have no more than two decimal places.');
  }
  return val;
}

function optionalBool(val: unknown, defaultVal = false): boolean {
  if (val === undefined || val === null || val === '') return defaultVal;
  if (val === true || val === 'true') return true;
  if (val === false || val === 'false') return false;
  throw new Error('Expected a true or false value.');
}

function validateProgrammeExists(programmeId: unknown): string {
  const pid = reqString(programmeId, 'Programme ID');
  if (!(db.getState().programmes || []).some((p: any) => p.id === pid)) {
    throw new Error('Selected programme was not found.');
  }
  return pid;
}

function resolveStudentId(user: Record<string, any> | undefined, requestedStudentId?: string): string {
  if (!user) throw new Error('Authentication required.');
  if (user.role === 'STUDENT') {
    const student = (db.getState().students || []).find((s: any) => s.userId === user.id);
    if (!student) throw new Error('Student record was not found.');
    if (requestedStudentId && requestedStudentId !== student.id) {
      throw new Error('You can only access your own fee records.');
    }
    return student.id;
  }
  if (!VIEW_ROLES.includes(user.role)) {
    throw new Error('You are not permitted to view fee records.');
  }
  return reqString(requestedStudentId, 'Student ID');
}

feesRouter.post('/designations', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const code = reqString(body.code, 'Designation code');
    const displayName = reqString(body.displayName, 'Display name');
    const description = typeof body.description === 'string' ? body.description : '';

    const designation = await createFeeDesignation(
      req.user?.id || '',
      code,
      displayName,
      description,
      req.ip
    );

    return res.status(201).json({ success: true, data: designation });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Unable to create fee designation.'
    });
  }
});
feesRouter.get('/designations', requireRoles('SUPER_ADMIN'), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await listFeeDesignations();
    return res.json({ success: true, data: result, designations: result });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

feesRouter.patch('/designations/:code', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const result = await updateFeeDesignation(
      req.user?.id || '',
      reqString(req.params.code, 'Designation code'),
      reqString(body.displayName, 'Display name'),
      typeof body.description === 'string' ? body.description : '',
      req.ip
    );
    return res.json({ success: true, data: result });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

feesRouter.patch('/designations/:code/amount', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const amount = body.amount;

    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || Math.round(amount * 100) !== amount * 100) {
      return res.status(400).json({
        success: false,
        message: 'Amount must be a positive number with no more than two decimal places.'
      });
    }

    const result = await updateFeeDesignationAmount(
      req.user?.id || '',
      reqString(req.params.code, 'Designation code'),
      amount,
      req.ip
    );
    return res.json({ success: true, data: result });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

feesRouter.patch('/designations/:code/active', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    if (typeof body.active !== 'boolean') {
      return res.status(400).json({ success: false, message: 'Active must be a boolean.' });
    }
    const result = await setFeeDesignationActive(
      req.user?.id || '',
      reqString(req.params.code, 'Designation code'),
      body.active,
      req.ip
    );
    return res.json({ success: true, data: result });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

feesRouter.delete('/designations/:code', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await deleteFeeDesignation(
      req.user?.id || '',
      reqString(req.params.code, 'Designation code'),
      req.ip
    );
    return res.json({ success: true, data: result });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});
feesRouter.get('/workflow-assignments', requireRoles('SUPER_ADMIN'), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const assignments = await listFeeWorkflowAssignments();
    return res.json({ success: true, data: assignments });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Unable to list workflow assignments.'
    });
  }
});

feesRouter.post('/workflow-assignments', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);

    if (typeof body.contextKey !== 'string' || !body.contextKey.trim()) {
      return res.status(400).json({ success: false, message: 'Context key is required.' });
    }

    const workflowKey = reqString(body.workflowKey, 'Workflow key');
    const contextKey = body.contextKey.trim();
    const validWorkflowOptions = await listFeeWorkflowKeyOptions(false);
    const validWorkflowPair = validWorkflowOptions.some(
      (option) => option.workflowKey === workflowKey && option.contextKey === contextKey
    );

    if (!validWorkflowPair) {
      return res.status(400).json({
        success: false,
        message: 'Select an active Workflow Key and Context Key combination.'
      });
    }
    if (body.feeCatalogItemId !== null && typeof body.feeCatalogItemId !== 'string') {
      return res.status(400).json({ success: false, message: 'Fee Item ID must be a string or null.' });
    }
    if (body.isActive !== undefined && typeof body.isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'isActive must be a boolean.' });
    }

    const assignment = await saveFeeWorkflowAssignment({
      workflowKey,
      contextKey: body.contextKey,
      feeCatalogItemId: body.feeCatalogItemId,
      isActive: body.isActive,
      actorUserId: req.user?.id || '',
      ipAddress: req.ip
    });

    return res.status(201).json({ success: true, data: assignment });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Unable to save workflow assignment.'
    });
  }
});

feesRouter.put('/workflow-assignments/:assignmentId', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);

    if (typeof body.contextKey !== 'string' || !body.contextKey.trim()) {
      return res.status(400).json({ success: false, message: 'Context key is required.' });
    }

    const workflowKey = reqString(body.workflowKey, 'Workflow key');
    const contextKey = body.contextKey.trim();
    const validWorkflowOptions = await listFeeWorkflowKeyOptions(false);
    const validWorkflowPair = validWorkflowOptions.some(
      (option) => option.workflowKey === workflowKey && option.contextKey === contextKey
    );

    if (!validWorkflowPair) {
      return res.status(400).json({
        success: false,
        message: 'Select an active Workflow Key and Context Key combination.'
      });
    }
    if (body.feeCatalogItemId !== null && typeof body.feeCatalogItemId !== 'string') {
      return res.status(400).json({ success: false, message: 'Fee Item ID must be a string or null.' });
    }
    if (body.isActive !== undefined && typeof body.isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'isActive must be a boolean.' });
    }

    const assignment = await updateFeeWorkflowAssignment(
      reqString(req.params.assignmentId, 'Assignment ID'),
      {
        workflowKey,
        contextKey: body.contextKey,
        feeCatalogItemId: body.feeCatalogItemId,
        isActive: body.isActive,
        actorUserId: req.user?.id || '',
        ipAddress: req.ip
      }
    );

    return res.json({ success: true, data: assignment });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Unable to update workflow assignment.'
    });
  }
});
feesRouter.delete('/workflow-assignments/:assignmentId', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await deleteFeeWorkflowAssignment(
      reqString(req.params.assignmentId, 'Assignment ID'),
      req.user?.id || '',
      req.ip
    );
    return res.json({ success: true, data: result });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Unable to delete workflow assignment.'
    });
  }
});
feesRouter.get('/workflow-key-options', requireRoles('SUPER_ADMIN'), async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const options = await listFeeWorkflowKeyOptions(true);
    return res.json({ success: true, data: options });
  } catch (error: any) {
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || 'Unable to list workflow key options.'
    });
  }
});

feesRouter.post('/workflow-key-options', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    if (typeof body.workflowKey !== 'string' || !body.workflowKey.trim()) {
      return res.status(400).json({ success: false, message: 'Workflow key is required.' });
    }
    if (typeof body.contextKey !== 'string' || !body.contextKey.trim()) {
      return res.status(400).json({ success: false, message: 'Context key is required.' });
    }

    const option = await createFeeWorkflowKeyOption({
      workflowKey: body.workflowKey,
      contextKey: body.contextKey,
      actorUserId: req.user?.id || '',
      ipAddress: clientIp(req)
    });
    return res.status(201).json({ success: true, data: option });
  } catch (error: any) {
    return res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Unable to create workflow key option.'
    });
  }
});

feesRouter.put('/workflow-key-options/:optionId', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    if (typeof body.workflowKey !== 'string' || !body.workflowKey.trim()) {
      return res.status(400).json({ success: false, message: 'Workflow key is required.' });
    }
    if (typeof body.contextKey !== 'string' || !body.contextKey.trim()) {
      return res.status(400).json({ success: false, message: 'Context key is required.' });
    }
    if (typeof body.isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'isActive must be a boolean.' });
    }

    const option = await updateFeeWorkflowKeyOption(
      reqString(req.params.optionId, 'Option ID'),
      {
        workflowKey: body.workflowKey,
        contextKey: body.contextKey,
        isActive: body.isActive,
        actorUserId: req.user?.id || '',
        ipAddress: clientIp(req)
      }
    );
    return res.json({ success: true, data: option });
  } catch (error: any) {
    return res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Unable to update workflow key option.'
    });
  }
});

feesRouter.delete('/workflow-key-options/:optionId', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await deleteFeeWorkflowKeyOption(
      reqString(req.params.optionId, 'Option ID'),
      req.user?.id || '',
      clientIp(req)
    );
    return res.json({ success: true, data: result });
  } catch (error: any) {
    return res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Unable to delete workflow key option.'
    });
  }
});
feesRouter.get('/catalog', requireRoles(...VIEW_ROLES), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const includeInactive = optionalBool(req.query.includeInactive);
    if (includeInactive && !VIEW_ROLES.includes(req.user?.role)) {
      return res.status(403).json({ success: false, message: 'You cannot view inactive fee items.' });
    }
    const items = await listFeeCatalogItems(includeInactive);
    return res.json({ success: true, items });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.post('/catalog', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    let chargeMode: 'ACADEMIC' | 'ON_REQUEST' | null = null;
    if (body.chargeMode !== undefined && body.chargeMode !== null) {
      if (body.chargeMode !== 'ACADEMIC' && body.chargeMode !== 'ON_REQUEST') {
        const error = new Error('Invalid fee charging mode.');
        (error as any).statusCode = 400;
        throw error;
      }
      chargeMode = body.chargeMode;
    }
    const item = await createFeeCatalogItem({
      actorUserId: req.user!.id,
      name: reqString(body.name, 'Fee name'),
      amount: reqAmount(body.amount),
      feeType: reqString(body.feeType, 'Fee type'),
      category: reqString(body.category, 'Fee category'),
      description: typeof body.description === 'string' ? body.description : null,
      chargeMode,
      feeCode:
        body.feeCode === undefined || body.feeCode === null
          ? null
          : typeof body.feeCode === 'string'
          ? body.feeCode
          : String(body.feeCode),
      ipAddress: clientIp(req),
    });
    return res.status(201).json({ success: true, item });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.patch('/catalog/:itemId', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const cid = reqString(req.params.itemId, 'Fee catalog ID');
    const updates: Record<string, any> = {};
    for (const field of ['name', 'amount', 'feeType', 'category', 'isActive', 'description', 'feeCode', 'chargeMode', 'scope']) {
      if (field in body) updates[field] = body[field];
    }
    if ('amount' in updates) {
      updates.amount = reqAmount(updates.amount);
    }
    const item = await updateFeeCatalogItem(req.user!.id, cid, updates, clientIp(req));
    return res.json({ success: true, item });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.post('/catalog/:itemId/designate', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const cid = reqString(req.params.itemId, 'Fee catalog ID');
    const item = await designateFeeCatalogItem(req.user!.id, cid, body.feeCode, clientIp(req));
    return res.json({ success: true, item });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.delete('/catalog/:itemId', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await deleteFeeCatalogItem(
      reqString(req.params.itemId, 'Fee catalog ID'),
      req.user!.id,
      clientIp(req)
    );
    return res.json({ success: true, result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.get('/schedules', requireRoles(...VIEW_ROLES), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const includeInactive = optionalBool(req.query.includeInactive);
    const schedules = await listProgramFeeSchedules(includeInactive);
    return res.json({ success: true, schedules });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.get('/schedules/:scheduleId', requireRoles(...VIEW_ROLES), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await getProgramFeeSchedule(reqString(req.params.scheduleId, 'Schedule ID'));
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.post('/schedules', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const result = await createProgramFeeSchedule({
      programmeId: validateProgrammeExists(body.programmeId),
      session: reqString(body.session, 'Academic session'),
      level: reqString(body.level, 'Level'),
      actorUserId: req.user!.id,
      ipAddress: clientIp(req),
    });
    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.patch('/schedules/:scheduleId', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const result = await updateProgramFeeSchedule({
      scheduleId: reqString(req.params.scheduleId, 'Schedule ID'),
      programmeId: validateProgrammeExists(body.programmeId),
      session: reqString(body.session, 'Academic session'),
      level: reqString(body.level, 'Level'),
      actorUserId: req.user!.id,
      ipAddress: clientIp(req),
    });
    return res.json({ success: true, schedule: result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.post('/schedules/:scheduleId/items', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const amountOverride =
      'amountOverride' in body && body.amountOverride !== null && body.amountOverride !== undefined
        ? reqAmount(body.amountOverride)
        : null;
    const priority =
      body.allocationPriority !== undefined && body.allocationPriority !== null
        ? Number(body.allocationPriority)
        : null;
    const result = await addFeeScheduleItem({
      scheduleId: reqString(req.params.scheduleId, 'Schedule ID'),
      feeCatalogItemId: reqString(body.feeCatalogItemId, 'Fee catalog item ID'),
      amountOverride,
      allocationPriority: priority,
      actorUserId: req.user!.id,
      ipAddress: clientIp(req),
    });
    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.patch('/schedules/:scheduleId/items/:itemId', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const updates: Record<string, any> = {};
    if ('amountOverride' in body) {
      updates.amountOverride =
        body.amountOverride === null || body.amountOverride === undefined
          ? null
          : reqAmount(body.amountOverride);
    }
    if (body.allocationPriority !== undefined && body.allocationPriority !== null) {
      updates.allocationPriority = Number(body.allocationPriority);
    }
    const result = await updateFeeScheduleItem({
      scheduleId: reqString(req.params.scheduleId, 'Schedule ID'),
      itemId: reqString(req.params.itemId, 'Schedule item ID'),
      updates,
      actorUserId: req.user!.id,
      ipAddress: clientIp(req),
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.delete('/schedules/:scheduleId/items/:itemId', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await removeFeeScheduleItem({
      scheduleId: reqString(req.params.scheduleId, 'Schedule ID'),
      itemId: reqString(req.params.itemId, 'Schedule item ID'),
      actorUserId: req.user!.id,
      ipAddress: clientIp(req),
    });
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.post('/schedules/:scheduleId/clone', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const result = await cloneProgramFeeSchedule({
      sourceScheduleId: reqString(req.params.scheduleId, 'Source schedule ID'),
      programmeId:
        body.programmeId === undefined || body.programmeId === null
          ? null
          : validateProgrammeExists(body.programmeId),
      session:
        body.session === undefined || body.session === null
          ? null
          : reqString(body.session, 'Academic session'),
      level:
        body.level === undefined || body.level === null ? null : reqString(body.level, 'Level'),
      actorUserId: req.user!.id,
      ipAddress: clientIp(req),
    });
    return res.status(201).json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.post('/schedules/:scheduleId/publish', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await publishProgramFeeSchedule(
      reqString(req.params.scheduleId, 'Schedule ID'),
      req.user!.id,
      clientIp(req)
    );
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.post('/schedules/:scheduleId/unpublish', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await unpublishProgramFeeSchedule(
      reqString(req.params.scheduleId, 'Schedule ID'),
      req.user!.id,
      clientIp(req)
    );
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.patch('/schedules/:scheduleId/active', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    if (typeof body.active !== 'boolean') {
      throw new Error('Active must be true or false.');
    }
    const result = await setFeeScheduleActive(
      reqString(req.params.scheduleId, 'Schedule ID'),
      body.active,
      req.user!.id,
      clientIp(req)
    );
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.delete('/schedules/:scheduleId', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await deleteProgramFeeSchedule(
      reqString(req.params.scheduleId, 'Schedule ID'),
      req.user!.id,
      clientIp(req)
    );
    return res.json({ success: true, ...result });
  } catch (err) {
    return handleFeeError(res, err);
  }
});
feesRouter.get('/students/me/fees', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const studentId = resolveStudentId(req.user);
    const obligations = await getStudentFeesPg(studentId);
    return res.json({ success: true, studentId, obligations });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.get('/students/:studentId/fees', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const resolved = resolveStudentId(req.user, reqString(req.params.studentId, 'Student ID'));
    const obligations = await getStudentFeesPg(resolved);
    return res.json({ success: true, studentId: resolved, obligations });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.post('/students/:studentId/id-card-obligation', requireRoles('SUPER_ADMIN'), async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);

    const result = await createStudentIdCardObligation({
      studentId: reqString(req.params.studentId, 'Student ID'),
      programmeId: reqString(body.programmeId, 'Programme ID'),
      session: reqString(body.session, 'Academic session'),
      level: reqString(body.level, 'Student level'),
      feeCatalogItemId: reqString(body.feeCatalogItemId, 'Fee Item ID'),
      actorUserId: req.user?.id || '',
      ipAddress: clientIp(req),
    });

    return res.status(result.created ? 201 : 200).json({
      success: true,
      data: result,
      message: result.created
        ? 'Student ID Card fee obligation created.'
        : 'Student ID Card fee obligation already exists.',
    });
  } catch (error: any) {
    return res.status(error.statusCode || 400).json({
      success: false,
      message: error.message || 'Unable to create Student ID Card fee obligation.',
    });
  }
});
feesRouter.post('/payments', requireBursaryAuthority, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const body = bodyObject(req);
    const user = req.user!;
    const headerIdem = req.headers['idempotency-key'];
    const idem = reqString(
      (Array.isArray(headerIdem) ? headerIdem[0] : headerIdem) || body.idempotencyKey,
      'Idempotency key'
    );
    const studentId = reqString(body.studentId, 'Student ID');
    if (!(db.getState().students || []).some((s: any) => s.id === studentId)) {
      throw new Error('Student record was not found.');
    }

    let allocCat: string | null = null;
    if ('allocationCategory' in body) {
      if (body.allocationCategory !== 'COMPULSORY' && body.allocationCategory !== 'OPTIONAL') {
        throw new Error('Allocation category must be COMPULSORY or OPTIONAL.');
      }
      allocCat = body.allocationCategory;
    }

    let feeCatId: string | null = null;
    if ('feeCatalogItemId' in body) {
      feeCatId = reqString(body.feeCatalogItemId, 'Fee catalog item ID');
    }

    if (allocCat && feeCatId) {
      throw new Error('Payment cannot specify both an allocation category and a fee item.');
    }

    const evidenceReference = reqString(body.notes, 'Payment evidence or receipt reference', 500);
    const payment = await recordFeePayment({
      studentId,
      amount: reqAmount(body.amount),
      method: reqString(body.method, 'Payment method'),
      recordedBy: user.id,
      idempotencyKey: idem,
      notes: evidenceReference,
      session: typeof body.session === 'string' ? body.session : null,
      ipAddress: clientIp(req),
      allocationCategory: allocCat,
      feeCatalogItemId: feeCatId,
    });
    return res.status(201).json({ success: true, payment });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.get('/students/me/payments', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const studentId = resolveStudentId(req.user);
    const history = await getStudentPaymentHistoryPg(studentId);
    return res.json({ success: true, studentId, ...history });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

feesRouter.get('/students/:studentId/payments', async (req: AuthenticatedRequest, res: Response) => {
  try {
    const resolved = resolveStudentId(req.user, reqString(req.params.studentId, 'Student ID'));
    const history = await getStudentPaymentHistoryPg(resolved);
    return res.json({ success: true, studentId: resolved, ...history });
  } catch (err) {
    return handleFeeError(res, err);
  }
});

export default feesRouter;




