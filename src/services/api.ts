const API_BASE = (import.meta.env.VITE_API_BASE_URL || '/api/v1').replace(/\/+$/, '');

export interface FeeCatalogItem {
  id: string;
  name: string;
  amount: number;
  feeType: 'ONE_TIME' | 'PER_SESSION';
  category: 'COMPULSORY' | 'OPTIONAL';
  isActive: boolean;
  description: string;
  feeCode?: 'TRANSCRIPT_PROCESSING_FEE' | 'FINAL_GRADUATION_CERTIFICATE_FEE' | string | null;
  chargeMode?: 'ACADEMIC' | 'ON_REQUEST' | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProgramFeeSchedule {
  id: string;
  programmeId: string;
  session: string;
  level: string;
  status: 'DRAFT' | 'PUBLISHED';
  isActive: boolean;
  createdAt: string;
  publishedAt: string | null;
  createdBy: string;
  itemCount: number;
  totalAmount: number;
}

export interface ProgramFeeScheduleItem {
  id: string;
  scheduleId: string;
  feeCatalogItemId: string;
  baseAmountSnapshot: number;
  amountOverride: number | null;
  effectiveAmount: number;
  feeNameSnapshot: string;
  feeCategorySnapshot: 'COMPULSORY' | 'OPTIONAL';
  feeTypeSnapshot: 'ONE_TIME' | 'PER_SESSION';
  allocationPriority: number;
}

export interface StudentFeeObligation {
  id: string;
  student_id: string;
  programme_id: string;
  session: string;
  level: string;
  fee_catalog_item_id: string;
  fee_name_snapshot: string;
  fee_category_snapshot: 'COMPULSORY' | 'OPTIONAL';
  fee_type_snapshot: 'ONE_TIME' | 'PER_SESSION';
  amount_due: number | string;
  amount_paid: number | string;
  balance: number | string;
  status: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID';
  due_date?: string | null;
  [key: string]: unknown;
}

export interface FeePaymentRecord {
  id: string;
  receipt_number: string;
  student_id: string;
  amount: number | string;
  method: string;
  recorded_by: string;
  recorded_at: string;
  notes?: string | null;
  session?: string | null;
  allocation_category?: 'COMPULSORY' | 'OPTIONAL' | null;
  fee_catalog_item_id?: string | null;
  [key: string]: unknown;
}

export interface FeePaymentAllocation {
  id: string;
  payment_id: string;
  obligation_id: string;
  fee_catalog_item_id: string;
  fee_name_snapshot: string;
  fee_category_snapshot: 'COMPULSORY' | 'OPTIONAL';
  amount_allocated: number | string;
}
class ApiService {
  private token: string | null = null;

  constructor() {
    this.token = localStorage.getItem('edocasti_token') || localStorage.getItem('edocas_token');
  }

  public setToken(token: string | null) {
    this.token = token;

    if (token) {
      localStorage.setItem('edocasti_token', token);
    } else {
      localStorage.removeItem('edocasti_token');
    }

    // Always remove the legacy key to prevent an outdated token from being reused.
    localStorage.removeItem('edocas_token');
  }

  getStagingDemoDataStatus() {
    return this.request<{
      success: boolean;
      seeded: boolean;
      createdAt: string | null;
      recordCount: number;
      conflicts: Array<{ collection: string; id: string; issue: 'missing' | 'changed'; changedFields: string[] }>;
      counts?: Record<string, number>;
    }>('/staging/demo-data/status');
  }

  seedStagingDemoData() {
    return this.request<{ success: boolean; message: string; recordCount: number }>('/staging/demo-data/seed', { method: 'POST' });
  }

  unseedStagingDemoData() {
    return this.request<{ success: boolean; message: string; recordCount: number }>('/staging/demo-data/unseed', { method: 'POST' });
  }

  preserveEditedDemoStudentAndClean() {
    return this.request<{ success: boolean; message: string; recordCount: number; preservedStudentId: string }>('/staging/demo-data/preserve-student-cleanup', { method: 'POST' });
  }

  emptyDatabaseExceptUsers() {
    return this.request<{ success: boolean; message: string; preservedUsersCount: number; recordCount: number }>('/staging/demo-data/empty-except-users', { method: 'POST' });
  }

  reseedDefaultPortalData() {
    return this.request<{ success: boolean; message: string; recordCount: number }>('/staging/demo-data/reseed-defaults', { method: 'POST' });
  }

  seedGeneralAgricDemoData() {
    return this.request<{
      success: boolean;
      message: string;
      department: { id: string; code: string; name: string; status: 'Created' | 'Already Exists' };
      programme: { id: string; code: string; name: string; qualification: string; status: 'Created' | 'Already Exists' };
      courses: Array<{ id: string; code: string; title: string; level: string; semester: string; creditUnits: number; status: 'Created' | 'Already Exists' }>;
      coursesByGroup: Array<{ groupLabel: string; courses: Array<{ id: string; code: string; title: string; level: string; semester: string; status: 'Created' | 'Already Exists' }> }>;
      totalCourses: number;
      createdCoursesCount: number;
      existingCoursesCount: number;
    }>('/staging/demo-data/seed-general-agric', { method: 'POST' });
  }

  public getToken(): string | null {
    return this.token;
  }

  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    };

    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    let response: Response;
    try {
      response = await fetch(`${API_BASE}${endpoint}`, {
        ...options,
        headers,
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'Network request failed';
      throw new Error(`Unable to reach the EDOCASTI API at ${API_BASE}${endpoint}. Confirm that the portal server is running and open this portal from the same server address. (${detail})`);
    }

    let data: any = null;
    let isJson = false;
    const rawText = await response.text().catch(() => '');
    if (rawText) {
      try {
        data = JSON.parse(rawText);
        isJson = true;
      } catch {
        data = null;
      }
    }

    if (!response.ok) {
      if (!isJson && (response.status === 502 || response.status === 503 || response.status === 504)) {
        throw new Error(
          `EDOCASTI API server is not reachable (HTTP ${response.status}). Confirm that the portal server is running.`
        );
      }
      throw new Error(data?.message || `Request failed with status ${response.status}`);
    }

    if (!isJson) {
      throw new Error(
        `Unexpected non-JSON response from ${API_BASE}${endpoint}. Confirm that the portal server is running and /api is routed correctly.`
      );
    }

    return data as T;
  }

  // Auth
  login(email: string, password: string) {
    return this.request<{ success: boolean; token: string; user: any }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  }

  registerApplicant(payload: { email: string; password: string; fullName: string; phone?: string; photoUrl?: string }) {
    return this.request<{ success: boolean; token: string; user: any }>('/auth/register-applicant', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  getMe() {
    return this.request<{ success: boolean; user: any }>('/auth/me');
  }

  updateProfile(payload: { fullName?: string; phone?: string; photoUrl?: string }) {
    return this.request<{ success: boolean; user: any }>('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  changePassword(currentPassword: string, newPassword: string) {
    return this.request<{ success: boolean; message: string }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  }

  forgotPassword(email: string) {
    return this.request<{
      success: boolean;
      message: string;
      devResetToken?: string;
      expiresInMinutes?: number;
      deliveryMode?: string;
    }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  }

  resetPassword(token: string, newPassword: string) {
    return this.request<{ success: boolean; message: string }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, newPassword }),
    });
  }

  // Settings
  getSettings() {
    return this.request<{ success: boolean; settings: any }>('/settings', { cache: 'no-store' });
  }

  updateSettings(payload: any) {
    return this.request<{ success: boolean; settings: any }>('/settings', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  updateAcademicPeriod(payload: { currentSession: string; currentSemester: string }) {
    return this.request<{ success: boolean; settings: any }>('/academics/current-period', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  // Users
  getUsers(params?: { role?: string; search?: string }) {
    const q = new URLSearchParams(params as any).toString();
    return this.request<{ success: boolean; users: any[] }>(`/users${q ? `?${q}` : ''}`);
  }

  createUser(payload: any) {
    return this.request<{ success: boolean; user: any }>('/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  toggleUserStatus(id: string, payload: { isActive?: boolean; isLocked?: boolean }) {
    return this.request<{ success: boolean; message: string }>(`/users/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  updateUser(id: string, payload: any) {
    return this.request<{ success: boolean; user: any }>(`/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  impersonateUser(id: string) {
    return this.request<{ success: boolean; token: string; user: any }>(`/users/${id}/impersonate`, {
      method: 'POST',
    });
  }

  deleteUser(id: string) {
    return this.request<{ success: boolean; message: string }>(`/users/${id}`, {
      method: 'DELETE',
    });
  }

  // Academics
  getSchools() {
    return this.request<{ success: boolean; schools: any[] }>('/academics/schools');
  }

  createSchool(payload: any) {
    return this.request<{ success: boolean; school: any }>('/academics/schools', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateSchool(id: string, payload: any) {
    return this.request<{ success: boolean; school: any }>(`/academics/schools/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteSchool(id: string) {
    return this.request<{ success: boolean; message: string }>(`/academics/schools/${id}`, {
      method: 'DELETE',
    });
  }

  getDepartments(params?: { schoolId?: string }) {
    const cleanParams = Object.fromEntries(
      Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')
    ) as Record<string, string>;
    const q = new URLSearchParams(cleanParams).toString();
    return this.request<{ success: boolean; departments: any[] }>(`/academics/departments${q ? `?${q}` : ''}`);
  }

  createDepartment(payload: any) {
    return this.request<{ success: boolean; department: any }>('/academics/departments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateDepartment(id: string, payload: any) {
    return this.request<{ success: boolean; department: any }>(`/academics/departments/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteDepartment(id: string) {
    return this.request<{ success: boolean; message: string }>(`/academics/departments/${id}`, {
      method: 'DELETE',
    });
  }

  getProgrammes(params?: { schoolId?: string; departmentId?: string; certificationLevel?: string; activeOnly?: boolean }) {
    const cleanParams = Object.fromEntries(
      Object.entries(params || {})
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => [k, String(v)])
    );
    const q = new URLSearchParams(cleanParams).toString();
    return this.request<{ success: boolean; programmes: any[] }>(`/academics/programmes${q ? `?${q}` : ''}`);
  }

  createProgramme(payload: any) {
    return this.request<{ success: boolean; programme: any }>('/academics/programmes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateProgramme(id: string, payload: any) {
    return this.request<{ success: boolean; programme: any }>(`/academics/programmes/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteProgramme(id: string) {
    return this.request<{ success: boolean; message: string }>(`/academics/programmes/${id}`, {
      method: 'DELETE',
    });
  }

  getCourses(params?: {
    schoolId?: string;
    departmentId?: string;
    programmeId?: string;
    level?: string;
    semester?: string;
    publishedOnly?: boolean;
  }) {
    const cleanParams = Object.fromEntries(
      Object.entries(params || {})
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => [k, String(v)])
    );
    const q = new URLSearchParams(cleanParams).toString();
    return this.request<{ success: boolean; courses: any[] }>(`/academics/courses${q ? `?${q}` : ''}`);
  }

  getMyCourses() {
    return this.request<{ success: boolean; courses: any[] }>('/academics/my-courses');
  }

  getCourseRoster(courseId: string, session?: string) {
    const q = session ? `?session=${encodeURIComponent(session)}` : '';
    return this.request<{ success: boolean; course: any; students: any[]; results: any[] }>(
      `/academics/courses/${encodeURIComponent(courseId)}/roster${q}`
    );
  }

  getLecturers() {
    return this.request<{ success: boolean; lecturers: any[] }>('/academics/lecturers');
  }

  createCourse(payload: any) {
    return this.request<{ success: boolean; course: any }>('/academics/courses', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateCourse(id: string, payload: any) {
    return this.request<{ success: boolean; course: any }>(`/academics/courses/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  toggleCoursePublish(courseId: string, isPublished?: boolean) {
    return this.request<{ success: boolean; course: any }>(`/academics/courses/${encodeURIComponent(courseId)}/publish`, {
      method: 'PATCH',
      body: JSON.stringify(typeof isPublished === 'boolean' ? { isPublished } : {}),
    });
  }

  assignCourseLecturer(courseId: string, payload: { lecturerId?: string; lecturerName?: string }) {
    return this.request<{ success: boolean; course: any }>(`/academics/courses/${courseId}/assign-lecturer`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  deleteCourse(id: string) {
    return this.request<{ success: boolean; message: string }>(`/academics/courses/${id}`, {
      method: 'DELETE',
    });
  }

  // CMS Supporting Documents Config
  getSupportingDocConfigs(params?: { appliesTo?: string; activeOnly?: boolean }) {
    const cleanParams = Object.fromEntries(
      Object.entries(params || {})
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => [k, String(v)])
    );
    const q = new URLSearchParams(cleanParams).toString();
    return this.request<{ success: boolean; configs: any[] }>(`/cms/supporting-documents${q ? `?${q}` : ''}`);
  }

  createSupportingDocConfig(payload: any) {
    return this.request<{ success: boolean; config: any }>('/cms/supporting-documents', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateSupportingDocConfig(id: string, payload: any) {
    return this.request<{ success: boolean; config: any }>(`/cms/supporting-documents/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteSupportingDocConfig(id: string) {
    return this.request<{ success: boolean; message: string }>(`/cms/supporting-documents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  // Admissions
  getApplications(params?: any) {
    const q = new URLSearchParams(params).toString();
    return this.request<{ success: boolean; applications: any[] }>(`/admissions${q ? `?${q}` : ''}`);
  }

  getMyApplication() {
    return this.request<{ success: boolean; application: any }>('/admissions/my-application', { cache: 'no-store' });
  }

  getApplicationById(id: string) {
    return this.request<{ success: boolean; application: any }>(`/admissions/${encodeURIComponent(id)}`);
  }

  submitApplication(payload: any) {
    return this.request<{ success: boolean; application: any; token?: string; user?: any }>('/admissions/apply', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  uploadGuestAdmissionDocument(payload: {
    fileName: string;
    label: string;
    mimeType: string;
    base64Data: string;
    configId?: string;
    configKey?: string;
  }) {
    return this.request<{
      success: boolean;
      draftToken?: string;
      document: {
        id: string;
        configId?: string;
        configKey?: string;
        label: string;
        fileName: string;
        mimeType: string;
        fileSize: number;
        url: string;
        uploadedAt: string;
        verificationStatus?: 'PENDING' | 'VERIFIED' | 'REJECTED';
      };
    }>('/admissions/upload-guest-document', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  uploadAdmissionDocument(payload: {
    fileName: string;
    label: string;
    mimeType: string;
    base64Data: string;
    configId?: string;
    configKey?: string;
  }) {
    return this.request<{
      success: boolean;
      draftToken?: string;
      document: {
        id: string;
        configId?: string;
        configKey?: string;
        label: string;
        fileName: string;
        mimeType: string;
        fileSize: number;
        url: string;
        uploadedAt: string;
        verificationStatus?: 'PENDING' | 'VERIFIED' | 'REJECTED';
      };
    }>('/admissions/upload-document', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async fetchProtectedDocumentBlobUrl(urlOrPath: string): Promise<{ blobUrl: string; mimeType: string }> {
    const cleanTarget = String(urlOrPath || '').trim();
    const resolvedUrl = cleanTarget.startsWith('http://') || cleanTarget.startsWith('https://')
      ? cleanTarget
      : cleanTarget.startsWith('/api/')
      ? cleanTarget
      : `${API_BASE}${cleanTarget.startsWith('/') ? cleanTarget : `/${cleanTarget}`}`;

    const headers: Record<string, string> = {};
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }

    const response = await fetch(resolvedUrl, { headers });
    if (!response.ok) {
      let msg = `Unable to load document (HTTP ${response.status})`;
      try {
        const errJson = await response.json();
        if (errJson?.message) msg = errJson.message;
      } catch {
        // ignore JSON parse error on binary/error body
      }
      throw new Error(msg);
    }

    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);
    return {
      blobUrl,
      mimeType: blob.type || response.headers.get('Content-Type') || 'application/octet-stream',
    };
  }

  updateApplication(id: string, payload: any) {
    return this.request<{ success: boolean; application: any }>(`/admissions/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteApplication(id: string) {
    return this.request<{ success: boolean; message: string }>(`/admissions/${id}`, {
      method: 'DELETE',
    });
  }

  verifyAdmissionDocument(
    appId: string,
    docId: string,
    payload: { verificationStatus: 'VERIFIED' | 'REJECTED' | 'PENDING'; rejectionReason?: string }
  ) {
    return this.request<{ success: boolean; application: any; document: any }>(
      `/admissions/${encodeURIComponent(appId)}/documents/${encodeURIComponent(docId)}/verify`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  }

  reuploadAdmissionDocument(appId: string, payload: { replaceDocId?: string; newDocument: any }) {
    return this.request<{ success: boolean; application: any }>(
      `/admissions/${encodeURIComponent(appId)}/reupload-document`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }

  unlockApplication(appId: string, unlocked = true) {
    return this.request<{ success: boolean; application: any }>(`/admissions/${encodeURIComponent(appId)}/unlock`, {
      method: 'PATCH',
      body: JSON.stringify({ unlocked }),
    });
  }
  revertApplicationToSubmitted(appId: string) {
    return this.request<{ success: boolean; application: any }>(
      `/admissions/${encodeURIComponent(appId)}/revert-to-submitted`,
      { method: 'PATCH' }
    );
  }
  initializeApplicationFeePayment(payload: { level: 'Basic' | 'ND' | 'HND'; email: string }) {
    return this.request<{
      success: boolean;
      authorizationUrl: string;
      reference: string;
      credential: string;
      amount: number;
      currency: 'NGN';
    }>('/admissions/application-fee/paystack/initialize', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  verifyApplicationFeePayment(payload: { reference: string; credential: string }) {
    return this.request<{
      success: boolean;
      verified: boolean;
      reference: string;
      email: string;
      level: 'Basic' | 'ND' | 'HND';
      amount: number;
      paidAt?: string;
      channel?: string;
      providerReference?: string;
      verifiedBy?: string;
      receiptCmsSnapshot?: {
        paymentReceiptHeading?: string;
        paymentReceiptTemplate?: string;
        paymentReceiptFooter?: string;
        paymentReceiptBursarName?: string;
        paymentReceiptBursarTitle?: string;
        paymentReceiptBursarSignatureUrl?: string;
        paymentReceiptSchoolStampUrl?: string;
      };
    }>('/admissions/application-fee/paystack/verify', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  // Retained for the controlled manual-payment review workflow. The server
  // ignores client-supplied amounts and calculates the amount from CMS.
  getPaymentStatus() {
    return this.request<{ success: boolean; applicationFeePaid: boolean; acceptanceFeePaid: boolean; applicationId?: string; application?: any; payments?: any[] }>(
      '/admissions/payment-status',
      { method: 'GET' }
    );
  }



  reviewApplication(id: string, payload: { status: string; screeningNotes?: string }) {
    return this.request<{ success: boolean; application: any }>(`/admissions/${id}/decision`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  acceptOffer(id: string) {
    return this.request<{ success: boolean; message: string; student: any; token?: string; user?: any }>(`/admissions/${id}/accept-offer`, {
      method: 'POST',
    });
  }

  declineOffer(id: string) {
    return this.request<{ success: boolean; application: any; message: string }>(`/admissions/${encodeURIComponent(id)}/decline-offer`, {
      method: 'POST',
    });
  }

  payApplicationAcceptanceFee(
    appId: string,
    payload: { paymentMethod: string; transactionReference: string; proofDocumentUrl?: string }
  ) {
    return this.request<{ success: boolean; message: string; application: any; student: any; token?: string; user?: any }>(
      `/admissions/${encodeURIComponent(appId)}/pay-acceptance`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }

  migrateApplicantToStudent(id: string) {
    return this.request<{ success: boolean; student: any; application: any }>(`/admissions/${id}/migrate-student`, {
      method: 'POST',
    });
  }

  // Students
  getStudents(params?: any) {
    const q = new URLSearchParams(params).toString();
    return this.request<{ success: boolean; students: any[] }>(`/students${q ? `?${q}` : ''}`);
  }

  getMyStudentProfile() {
    return this.request<{ success: boolean; student: any }>('/students/me');
  }

  getMyIdCard(issue = false) {
    const endpoint = issue
      ? '/students/me/id-card?issue=true'
      : '/students/me/id-card';
    return this.request<{ success: boolean; student: any }>(endpoint);
  }

  getMyStudentDocuments() {
    return this.request<{ success: boolean; documents: any[] }>('/students/me/documents');
  }

  uploadMyStudentDocument(payload: {
    label: string;
    fileName: string;
    mimeType: string;
    base64Data: string;
    configKey?: string;
  }) {
    return this.request<{ success: boolean; document: any; documents: any[] }>('/students/me/documents', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  createStudent(payload: any) {
    return this.request<{ success: boolean; student: any }>('/students', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateStudent(id: string, payload: any) {
    return this.request<{ success: boolean; student: any }>(`/students/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteStudent(id: string) {
    return this.request<{ success: boolean; message: string }>(`/students/${id}`, {
      method: 'DELETE',
    });
  }

  // Registrations
  getRegistrations(params?: any) {
    const q = new URLSearchParams(params).toString();
    return this.request<{ success: boolean; registrations: any[] }>(`/registrations${q ? `?${q}` : ''}`);
  }

  getCourseRegistrationReport(courseId: string, params?: { session?: string; semester?: string }) {
    const cleanParams: Record<string, string> = { courseId };
    if (params?.session) cleanParams.session = params.session;
    if (params?.semester) cleanParams.semester = params.semester;
    const q = new URLSearchParams(cleanParams).toString();
    return this.request<{
      success: boolean;
      course: any;
      session: string;
      semester: string;
      registeredStudents: any[];
      notRegisteredStudents: any[];
    }>(`/registrations/course-report?${q}`);
  }

  getMyRegistration(semester?: string, session?: string) {
    const params = new URLSearchParams();
    if (semester) params.set('semester', semester);
    if (session) params.set('session', session);
    const q = params.toString() ? `?${params.toString()}` : '';
    return this.request<{
      success: boolean;
      registration: any;
      registrations?: any[];
      activeLevel?: string;
      activeSession?: string;
      activeSemester?: string;
      registrationDeadline?: string;
    }>(`/registrations/my-registration${q}`);
  }

  registerCourses(courseIds: string[], semester?: string) {
    return this.request<{ success: boolean; registration: any }>('/registrations/register', {
      method: 'POST',
      body: JSON.stringify({ courseIds, ...(semester ? { semester } : {}) }),
    });
  }

  approveRegistration(id: string) {
    return this.request<{ success: boolean; registration: any }>(`/registrations/${id}/approve`, {
      method: 'PATCH',
    });
  }

  approveRegistrationsBulk(payload: {
    registrationIds?: string[];
    session?: string;
    semester?: string;
  }) {
    return this.request<{
      success: boolean;
      approvedCount: number;
    }>('/registrations/approve-bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  rejectRegistration(id: string, comment: string) {
    return this.request<{ success: boolean; registration: any }>(`/registrations/${id}/reject`, {
      method: 'PATCH',
      body: JSON.stringify({ comment }),
    });
  }

  updateRegistration(id: string, payload: any) {
    return this.request<{ success: boolean; registration: any }>(`/registrations/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteRegistration(id: string) {
    return this.request<{ success: boolean; message: string }>(`/registrations/${id}`, {
      method: 'DELETE',
    });
  }

  // Academic Progression
  getProgressionStudents() {
    return this.request<{ success: boolean; students: any[]; summary?: any; approvalHistory?: any[] }>(
      '/academic-progression/students'
    );
  }

  reassessGraduation(studentId?: string, autoGraduateEligible = false) {
    return this.request<{ success: boolean; transitioned?: boolean; reverted?: boolean; transitionedCount?: number; revertedCount?: number; eligibility?: any }>(
      '/academic-progression/reassess',
      {
        method: 'POST',
        body: JSON.stringify({
          ...(studentId ? { studentId } : {}),
          ...(autoGraduateEligible ? { autoGraduateEligible: true } : {}),
        }),
      }
    );
  }

  approveStudentGraduation(studentId: string, payload?: { academicSession?: string; notes?: string }) {
    return this.request<{ success: boolean; decision: any; progression: any; eligibility: any; student: any }>(
      `/academic-progression/students/${encodeURIComponent(studentId)}/approve-graduation`,
      {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      }
    );
  }

  bulkApproveGraduation(studentIds: string[], payload?: { academicSession?: string; notes?: string }) {
    return this.request<{
      success: boolean;
      totalRequested: number;
      approvedCount: number;
      skippedCount: number;
      failedCount: number;
      results: Array<{
        studentId: string;
        matricNumber?: string;
        fullName?: string;
        status: 'APPROVED' | 'SKIPPED' | 'FAILED';
        graduationClass?: string | null;
        reason: string;
      }>;
    }>('/academic-progression/bulk-approve-graduation', {
      method: 'POST',
      body: JSON.stringify({ studentIds, ...(payload || {}) }),
    });
  }

  getProgressionEligibility(studentId: string) {
    return this.request<{ success: boolean; eligibility: any }>(
      `/academic-progression/students/${encodeURIComponent(studentId)}/snapshot-eligibility`
    );
  }

  advanceStudentProgression(studentId: string, academicSession: string) {
    return this.request<{ success: boolean; decision: any; progression: any; eligibility: any }>(
      `/academic-progression/students/${encodeURIComponent(studentId)}/advance`,
      {
        method: 'POST',
        body: JSON.stringify({ academicSession }),
      }
    );
  }

  bulkAdvanceProgression(studentIds: string[], academicSession: string) {
    return this.request<{
      success: boolean;
      academicSession: string;
      totalRequested: number;
      advancedCount: number;
      skippedCount: number;
      failedCount: number;
      results: Array<{
        studentId: string;
        matricNumber?: string;
        fullName?: string;
        status: 'ADVANCED' | 'SKIPPED' | 'FAILED';
        decisionType?: string;
        fromStage?: string;
        toStage?: string;
        reason: string;
      }>;
    }>('/academic-progression/bulk-advance', {
      method: 'POST',
      body: JSON.stringify({ studentIds, academicSession }),
    });
  }

  getProgressionHistory(studentId: string) {
    return this.request<{
      success: boolean;
      studentId: string;
      matricNumber: string;
      currentStage: string | null;
      progressionStatus: string | null;
      currentSession: string | null;
      extensionYear: number;
      graduationClass?: string | null;
      graduationDate?: string | null;
      graduationSession?: string | null;
      graduationApprovedBy?: string | null;
      lastUpdated: string | null;
      history: Array<{
        id: string;
        sequence: number;
        fromStage: string | null;
        toStage: string;
        fromStatus: string | null;
        toStatus: string;
        session: string;
        extensionYear: number;
        decisionType: string;
        reason: string | null;
        decidedBy: string | null;
        approvedBy: string | null;
        date: string;
      }>;
    }>(`/academic-progression/students/${encodeURIComponent(studentId)}/history`);
  }

  getAdvancementRequests() {
    return this.request<{ success: boolean; requests: any[] }>('/academic-progression/advancement-requests');
  }

  createAdvancementRequest(payload: { studentIds: string[]; targetSession?: string; notes?: string }) {
    return this.request<{ success: boolean; requests: any[] }>('/academic-progression/advancement-requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  reviewAdvancementRequest(
    requestId: string,
    payload: { decision: 'APPROVE' | 'REJECT'; notes?: string; skipAutoSemesterSwitch?: boolean }
  ) {
    return this.request<{ success: boolean; request: any; progression?: any; activePeriod?: any }>(
      `/academic-progression/advancement-requests/${encodeURIComponent(requestId)}/review`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  }

  // Results & Result Complaints
  getResults(params?: any) {
    const q = new URLSearchParams(params).toString();
    return this.request<{ success: boolean; results: any[] }>(`/results${q ? `?${q}` : ''}`);
  }

  getMyResults() {
    return this.request<{ success: boolean; results: any[] }>('/results/my-results');
  }

  getResultComplaints() {
    return this.request<{ success: boolean; complaints: any[] }>('/complaints');
  }

  submitResultComplaint(payload: {
    courseId: string;
    complaintType: string;
    details: string;
    session?: string;
    semester?: string;
    supportingDocument?: any;
  }) {
    return this.request<{ success: boolean; complaint: any }>('/complaints', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateResultComplaintStatus(
    complaintId: string,
    payload: { status: 'UNDER_REVIEW' | 'RESOLVED' | 'REJECTED'; resolutionNotes?: string }
  ) {
    return this.request<{ success: boolean; complaint: any }>(
      `/complaints/${encodeURIComponent(complaintId)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  }

  submitScore(payload: any) {
    return this.request<{ success: boolean; result: any }>('/results/score-entry', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  approveResultsByHodBulk(payload: { resultIds?: string[]; courseId?: string }) {
    return this.request<{ success: boolean; approvedCount: number; skippedCount: number }>(
      '/results/hod-approve-bulk',
      { method: 'POST', body: JSON.stringify(payload) }
    );
  }
  clearStudentResults(studentId: string) {
    return this.request<{ success: boolean; message: string; deletedCount: number }>(
      `/results/student/${encodeURIComponent(studentId)}`,
      { method: 'DELETE' }
    );
  }
  approveResultByHod(id: string, comment?: string) {
    return this.request<{ success: boolean; result: any }>(`/results/${id}/hod-approve`, {
      method: 'PATCH',
      body: JSON.stringify(comment ? { comment } : {}),
    });
  }

  rejectResult(id: string, comment: string) {
    return this.request<{ success: boolean; result: any }>(`/results/${id}/reject`, {
      method: 'PATCH',
      body: JSON.stringify({ comment }),
    });
  }

  returnResultForCorrection(id: string, comment: string) {
    return this.request<{ success: boolean; result: any }>(`/results/${id}/return`, {
      method: 'PATCH',
      body: JSON.stringify({ comment }),
    });
  }

  moderateResult(
    id: string,
    payload: { caScore?: number; examScore?: number; moderationComment?: string; publish?: boolean }
  ) {
    return this.request<{ success: boolean; result: any }>(`/results/${id}/moderate`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  publishResult(id: string) {
    return this.request<{ success: boolean; result: any }>(`/results/${id}/publish`, {
      method: 'PATCH',
    });
  }

  approveResultsBulk(payload: { resultIds?: string[]; courseId?: string }) {
    return this.request<{ success: boolean; approvedCount: number; skippedCount?: number }>('/results/approve-bulk', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateResult(id: string, payload: any) {
    return this.request<{ success: boolean; result: any }>(`/results/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  superAdminOverrideResult(
    id: string,
    payload: { caScore: number; examScore: number; reason: string; confirmPublished?: boolean }
  ) {
    return this.request<{ success: boolean; result: any; studentProgression?: any }>(
      `/results/${encodeURIComponent(id)}/superadmin-override`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  }

  deleteResult(id: string) {
    return this.request<{ success: boolean; message: string }>(`/results/${id}`, {
      method: 'DELETE',
    });
  }

  // Transcripts & Final Certificates
  getIssuedDocuments() {
    return this.request<{ success: boolean; documents: any[] }>('/documents-v2');
  }

  getDocumentEligibility(studentId: string, type: 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT') {
    return this.request<{
      success: boolean;
      studentId: string;
      docType: 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT';
      alreadyIssued: boolean;
      existingDocument: any | null;
      currentStage: string;
      progressionStatus: string;
      graduationEligible: boolean;
      certificateAllowed: boolean;
      graduationClass: string | null;
      graduationDate: string | null;
      graduationSession: string | null;
      graduationApprovedBy?: string | null;
      blockedGraduationReason: string | null;
      nonGraduatingReasons: string[];
      paymentGate: {
        eligible: boolean;
        blockingItems: any[];
        pendingVerificationItems: any[];
        existingDocumentInvoice: any | null;
        documentFeeStatus: 'PAID' | 'PARTIAL' | 'UNPAID' | 'NOT_YET_ISSUED';
        documentFeeAmount: number | null;
        documentFeeCode?: string;
        documentFeeCatalogItemId?: string | null;
        documentFeeName?: string | null;
        documentFeeSource?: 'BURSARY_FEE_CATALOG' | 'EXISTING_INVOICE_SNAPSHOT' | 'UNAVAILABLE';
        documentFeeError?: string | null;
        documentFeeErrorCode?: string | null;
        statusLines: string[];
        totalApplicableAll: number;
        totalPaidAll: number;
        totalWaivedAll: number;
        totalOutstandingAll: number;
        totalOutstandingCompulsory: number;
        idCardEligible: boolean;
      };
    }>(`/documents-v2/eligibility/${encodeURIComponent(studentId)}?type=${encodeURIComponent(type)}`);
  }

  getMyDocuments() {
    return this.request<{ success: boolean; documents: any[]; acceptanceFeePaid?: boolean; acceptanceFeeAmount?: number }>('/documents-v2/my-documents', { cache: 'no-store' });
  }

  getOrCreateResultSlipBrandingSnapshot(payload: {
    session: string;
    semester: string;
  }) {
    return this.request<{ success: boolean; snapshot: any }>(
      '/documents-v2/my-documents/result-slip-branding-snapshot',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    );
  }

  generateDocument(payload: {
    studentId: string;
    type: 'TRANSCRIPT' | 'FINAL_CERTIFICATE' | 'STATEMENT_OF_RESULT';
    remarks?: string;
    classification?: string;
  }) {
    return this.request<{ success: boolean; document: any; invoice: any }>('/documents-v2/generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateIssuedDocument(id: string, payload: any) {
    return this.request<{ success: boolean; document: any }>(`/documents-v2/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteIssuedDocument(id: string) {
    return this.request<{ success: boolean; message: string }>(`/documents-v2/${id}`, {
      method: 'DELETE',
    });
  }

  // New PostgreSQL Fee Management API
  // Kept separate from the legacy Finance and Remita endpoints.

  getFeeDesignations(params?: { includeInactive?: boolean }) {
    const query = new URLSearchParams(
      params as Record<string, string>
    ).toString();

    return this.request<{
      success: boolean;
      designations: Array<{
        code: string;
        displayName: string;
        description?: string | null;
        workflowType?: string | null;
        amount?: number | null;
        isActive: boolean;
        isSystem: boolean;
      }>;
    }>(`/fees/designations${query ? `?${query}` : ''}`);
  }

  createFeeDesignation(payload: {
    code: string;
    displayName: string;
    description?: string;
  }) {
    return this.request('/fees/designations', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateFeeDesignation(code: string, payload: {
    displayName?: string;
    description?: string;
  }) {
    return this.request(`/fees/designations/${encodeURIComponent(code)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  updateFeeDesignationAmount(code: string, amount: number) {
    return this.request(`/fees/designations/${encodeURIComponent(code)}/amount`, {
      method: 'PATCH',
      body: JSON.stringify({ amount }),
    });
  }

  setFeeDesignationActive(code: string, isActive: boolean) {
    return this.request(`/fees/designations/${encodeURIComponent(code)}/active`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    });
  }

  deleteFeeDesignation(code: string) {
    return this.request(`/fees/designations/${encodeURIComponent(code)}`, {
      method: 'DELETE',
    });
  }
  getPublicAdmissionFees() {
    return this.request<{
      success: boolean;
      fees: Array<{
        systemCode: string | null;
        workflowKey: string;
        contextKey: string;
        name: string;
        amount: number;
      }>;
    }>('/fees/public-admission-fees');
  }
  getFeeWorkflowAssignments() {
    return this.request<{
      success: boolean;
      data: Array<{
        id: string;
        workflowKey: string;
        contextKey: string;
        feeCatalogItemId: string | null;
        isActive: boolean;
        feeItem: { id: string; name: string; amount: number; isActive: boolean } | null;
      }>;
    }>('/fees/workflow-assignments');
  }

  saveFeeWorkflowAssignment(payload: {
    workflowKey: string;
    contextKey?: string;
    feeCatalogItemId: string | null;
    isActive?: boolean;
  }) {
    return this.request('/fees/workflow-assignments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateFeeWorkflowAssignment(assignmentId: string, payload: {
    workflowKey: string;
    contextKey?: string;
    feeCatalogItemId: string | null;
    isActive?: boolean;
  }) {
    return this.request(
      `/fees/workflow-assignments/${encodeURIComponent(assignmentId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  }
  deleteFeeWorkflowAssignment(assignmentId: string) {
    return this.request(
      `/fees/workflow-assignments/${encodeURIComponent(assignmentId)}`,
      { method: 'DELETE' }
    );
  }
  getFeeWorkflowKeyOptions() {
    return this.request<{
      success: boolean;
      data: Array<{
        id: string;
        workflowKey: string;
        contextKey: string;
        isActive: boolean;
        createdAt: string;
        updatedAt: string;
      }>;
    }>('/fees/workflow-key-options');
  }

  createFeeWorkflowKeyOption(payload: {
    workflowKey: string;
    contextKey: string;
  }) {
    return this.request('/fees/workflow-key-options', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateFeeWorkflowKeyOption(optionId: string, payload: {
    workflowKey: string;
    contextKey: string;
    isActive: boolean;
  }) {
    return this.request(
      `/fees/workflow-key-options/${encodeURIComponent(optionId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  }

  deleteFeeWorkflowKeyOption(optionId: string) {
    return this.request(
      `/fees/workflow-key-options/${encodeURIComponent(optionId)}`,
      { method: 'DELETE' }
    );
  }
  getNewFeeCatalog(params?: { includeInactive?: boolean }) {
    const query = new URLSearchParams(
      params as Record<string, string>
    ).toString();

    return this.request<{
      success: boolean;
      items: FeeCatalogItem[];
    }>(`/fees/catalog${query ? `?${query}` : ''}`);
  }

  createNewFeeCatalogItem(payload: {
    name: string;
    amount: number;
    feeType: 'ONE_TIME' | 'PER_SESSION';
    category: 'COMPULSORY' | 'OPTIONAL';
    description?: string;
    feeCode?: string | null;
    chargeMode?: 'ACADEMIC' | 'ON_REQUEST' | null;
  }) {
    return this.request<{
      success: boolean;
      item: FeeCatalogItem;
    }>('/fees/catalog', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateNewFeeCatalogItem(
    id: string,
    payload: Partial<{
      name: string;
      amount: number;
      feeType: 'ONE_TIME' | 'PER_SESSION';
      category: 'COMPULSORY' | 'OPTIONAL';
      isActive: boolean;
      description: string;
      chargeMode: 'ACADEMIC' | 'ON_REQUEST' | null;
      feeCode: string | null;
      scope?: {
        type: 'GENERAL' | 'PROGRAMME' | 'PROGRAMME_LEVEL';
        programmeId?: string;
        level?: string;
      };
    }>
  ) {
    return this.request<{
      success: boolean;
      item: FeeCatalogItem;
    }>(`/fees/catalog/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  designateNewFeeCatalogItem(id: string, feeCode: string) {
    return this.request<{
      success: boolean;
      item: FeeCatalogItem;
    }>(`/fees/catalog/${encodeURIComponent(id)}/designate`, {
      method: 'POST',
      body: JSON.stringify({ feeCode }),
    });
  }

  deleteNewFeeCatalogItem(id: string) {
    return this.request<{
      success: boolean;
      result: { deleted?: boolean; deactivated?: boolean };
    }>(`/fees/catalog/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  getNewFeeSchedules(params?: { includeInactive?: boolean }) {
    const query = new URLSearchParams(
      params as Record<string, string>
    ).toString();

    return this.request<{
      success: boolean;
      schedules: ProgramFeeSchedule[];
    }>(`/fees/schedules${query ? `?${query}` : ''}`);
  }

  getNewFeeSchedule(id: string) {
    return this.request<{
      success: boolean;
      schedule?: ProgramFeeSchedule;
      items?: ProgramFeeScheduleItem[];
      [key: string]: unknown;
    }>(`/fees/schedules/${encodeURIComponent(id)}`);
  }

  createNewFeeSchedule(payload: {
    programmeId: string;
    session: string;
    level: string;
  }) {
    return this.request<{
      success: boolean;
      schedule?: ProgramFeeSchedule;
      [key: string]: unknown;
    }>('/fees/schedules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateNewFeeSchedule(
    id: string,
    payload: {
      programmeId: string;
      session: string;
      level: string;
    }
  ) {
    return this.request<{
      success: boolean;
      schedule?: ProgramFeeSchedule;
      [key: string]: unknown;
    }>(`/fees/schedules/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }
  addNewFeeScheduleItem(
    scheduleId: string,
    payload: {
      feeCatalogItemId: string;
      amountOverride?: number | null;
      allocationPriority?: number;
    }
  ) {
    return this.request<{
      success: boolean;
      [key: string]: unknown;
    }>(`/fees/schedules/${encodeURIComponent(scheduleId)}/items`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateNewFeeScheduleItem(
    scheduleId: string,
    itemId: string,
    payload: {
      amountOverride?: number | null;
      allocationPriority?: number;
    }
  ) {
    return this.request<{
      success: boolean;
      [key: string]: unknown;
    }>(
      `/fees/schedules/${encodeURIComponent(scheduleId)}/items/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
  }

  removeNewFeeScheduleItem(scheduleId: string, itemId: string) {
    return this.request<{
      success: boolean;
      [key: string]: unknown;
    }>(
      `/fees/schedules/${encodeURIComponent(scheduleId)}/items/${encodeURIComponent(itemId)}`,
      { method: 'DELETE' }
    );
  }

  cloneNewFeeSchedule(
    id: string,
    payload?: {
      programmeId?: string;
      session?: string;
      level?: string;
    }
  ) {
    return this.request<{
      success: boolean;
      [key: string]: unknown;
    }>(`/fees/schedules/${encodeURIComponent(id)}/clone`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    });
  }

  publishNewFeeSchedule(id: string) {
    return this.request<{
      success: boolean;
      [key: string]: unknown;
    }>(`/fees/schedules/${encodeURIComponent(id)}/publish`, {
      method: 'POST',
    });
  }

  unpublishNewFeeSchedule(id: string) {
    return this.request<{
      success: boolean;
      [key: string]: unknown;
    }>(`/fees/schedules/${encodeURIComponent(id)}/unpublish`, {
      method: 'POST',
    });
  }

  setNewFeeScheduleActive(id: string, active: boolean) {
    return this.request<{
      success: boolean;
      [key: string]: unknown;
    }>(`/fees/schedules/${encodeURIComponent(id)}/active`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    });
  }

  deleteNewFeeSchedule(id: string) {
    return this.request<{
      success: boolean;
      id: string;
      deleted: boolean;
      permanentlyDeleted: boolean;
      detachedScheduleItems: number;
    }>(`/fees/schedules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }
  getMyFeeObligations() {
    return this.request<{
      success: boolean;
      studentId: string;
      obligations: StudentFeeObligation[];
    }>('/fees/students/me/fees');
  }

  getStudentFeeObligations(studentId: string) {
    return this.request<{
      success: boolean;
      studentId: string;
      obligations: StudentFeeObligation[];
    }>(`/fees/students/${encodeURIComponent(studentId)}/fees`);
  }

  recordNewFeePayment(
    payload: {
      studentId: string;
      amount: number;
      method: string;
      notes?: string;
      session?: string;
      allocationCategory?: 'COMPULSORY' | 'OPTIONAL';
      feeCatalogItemId?: string;
    },
    idempotencyKey: string
  ) {
    return this.request<{
      success: boolean;
      payment: FeePaymentRecord;
    }>('/fees/payments', {
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
  }

  getMyNewFeePaymentHistory() {
    return this.request<{
      success: boolean;
      studentId: string;
      payments: FeePaymentRecord[];
      allocations: FeePaymentAllocation[];
    }>('/fees/students/me/payments');
  }

  getStudentNewFeePaymentHistory(studentId: string) {
    return this.request<{
      success: boolean;
      studentId: string;
      payments: FeePaymentRecord[];
      allocations: FeePaymentAllocation[];
    }>(`/fees/students/${encodeURIComponent(studentId)}/payments`);
  }
  // Finance
  getFeeSchedules() {
    return this.request<{ success: boolean; feeSchedules: any[] }>('/finance/fee-schedules');
  }

  createFeeSchedule(payload: any) {
    return this.request<{ success: boolean; feeSchedule: any }>('/finance/fee-schedules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateFeeSchedule(id: string, payload: any) {
    return this.request<{ success: boolean; feeSchedule: any }>(`/finance/fee-schedules/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteFeeSchedule(id: string) {
    return this.request<{ success: boolean; message: string }>(`/finance/fee-schedules/${id}`, {
      method: 'DELETE',
    });
  }

  getInvoices(params?: any) {
    const q = new URLSearchParams(params).toString();
    return this.request<{ success: boolean; invoices: any[] }>(`/finance/invoices${q ? `?${q}` : ''}`);
  }

  createInvoice(payload: any) {
    return this.request<{ success: boolean; invoice: any }>('/finance/invoices', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  initializePaystackPayment(target: { invoiceId?: string; feeItemId?: string; obligationId?: string }) {
    const idempotencyKey = globalThis.crypto?.randomUUID?.() ||
      `edocasti-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return this.request<{
      success: boolean;
      authorizationUrl?: string;
      simulation?: boolean;
      reference: string;
      amount: number;
      currency: 'NGN';
      mode: 'test' | 'live' | 'simulation';
      message?: string;
      reusedPendingAttempt?: boolean;
    }>('/paystack/initialize', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(target),
    });
  }

  completeSimulatedPayment(reference: string) {
    return this.request<{
      success: boolean;
      status: string;
      paymentRecorded: boolean;
      reference: string;
      payment?: any;
      message?: string;
    }>(`/paystack/simulate/complete/${encodeURIComponent(reference)}`, {
      method: 'POST',
    });
  }

  verifyPaystackPayment(reference: string) {
    return this.request<{
      success: boolean;
      status: string;
      paymentRecorded: boolean;
      reference: string;
      payment?: any;
      message?: string;
    }>(`/paystack/verify/${encodeURIComponent(reference)}`);
  }

  getClearanceEligibility() {
    return this.request<{ success: boolean; eligibility: any }>(
      '/student/clearance/eligibility'
    );
  }

  initiateClearance() {
    return this.request<{ success: boolean; eligibility: any; clearance: any }>(
      '/student/clearance/initiate',
      { method: 'POST' }
    );
  }

  initializeClearancePayment() {
    const idempotencyKey =
      globalThis.crypto?.randomUUID?.() ||
      `clearance-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    return this.request<{
      success: boolean;
      authorizationUrl?: string;
      reference: string;
      amount: number;
      currency: 'NGN';
      mode: 'test' | 'live';
      reusedPendingAttempt?: boolean;
    }>('/student/clearance/paystack/initialize', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
    });
  }

  getClearanceFormData() {
    return this.request<{ success: boolean; form: any }>(
      '/student/clearance/eligibility-form'
    );
  }

  fetchClearancePdfBlobUrl(download = false) {
    return this.fetchProtectedDocumentBlobUrl(
      `/student/clearance/eligibility-form/pdf${download ? '?download=1' : ''}`
    );
  }

  payInvoice(invoiceId: string, channel?: string) {
    return this.request<{ success: boolean; transaction: any; invoice: any }>('/finance/pay', {
      method: 'POST',
      body: JSON.stringify({ invoiceId, channel }),
    });
  }

  payAcceptanceFee(channel?: string) {
    return this.request<{
      success: boolean;
      message: string;
      alreadyPaid?: boolean;
      student: any;
      invoice: any;
      transaction: any;
    }>('/finance/pay-acceptance', {
      method: 'POST',
      body: JSON.stringify({ channel }),
    });
  }

  getMyFeeSummary() {
    return this.request<{ success: boolean; summary: any }>('/finance/my-fee-summary');
  }

  getStudentFeeSummary(studentId: string) {
    return this.request<{ success: boolean; summary: any }>(
      `/finance/students/${encodeURIComponent(studentId)}/fee-summary`
    );
  }

  payFeeItem(feeItemId: string, channel?: string) {
    return this.request<{ success: boolean; message: string; payment: any; summary: any }>(
      '/finance/pay-item',
      {
        method: 'POST',
        body: JSON.stringify({ feeItemId, channel }),
      }
    );
  }

  payConsolidatedFees(includeOptional = true, channel?: string) {
    return this.request<{
      success: boolean;
      message: string;
      totalPaidNow: number;
      paidItemCount: number;
      payments: any[];
      summary: any;
    }>('/finance/pay-consolidated', {
      method: 'POST',
      body: JSON.stringify({ includeOptional, channel }),
    });
  }

  getFeeWaivers(studentId?: string) {
    const q = studentId ? `?studentId=${encodeURIComponent(studentId)}` : '';
    return this.request<{ success: boolean; waivers: any[] }>(`/finance/waivers${q}`);
  }

    correctStudentFeeStatus(
    studentId: string,
    feeItemId: string,
    status: 'PAID' | 'UNPAID',
    reason: string,
    obligationId?: string
  ) {
    return this.request<{ success: boolean; correction: any; summary?: any; obligation?: any; summaryRefreshRequired?: boolean }>(
      `/finance/students/${encodeURIComponent(studentId)}/fee-items/${encodeURIComponent(feeItemId)}/status-correction`,
      {
        method: 'PUT',
        body: JSON.stringify({ status, reason, obligationId }),
      }
    );
  }
createFeeWaiver(payload: { studentId: string; feeItemId: string; amount: number; reason: string }) {
    return this.request<{ success: boolean; waiver: any; summary: any }>('/finance/waivers', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  deleteFeeWaiver(waiverId: string) {
    return this.request<{ success: boolean; message: string }>(
      `/finance/waivers/${encodeURIComponent(waiverId)}`,
      { method: 'DELETE' }
    );
  }

  getPayments() {
    return this.request<{ success: boolean; payments: any[] }>('/finance/payments');
  }

  updateInvoice(id: string, payload: any) {
    return this.request<{ success: boolean; invoice: any }>(`/finance/invoices/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteInvoice(id: string) {
    return this.request<{ success: boolean; message: string }>(`/finance/invoices/${id}`, {
      method: 'DELETE',
    });
  }

  updatePaymentReceiptDetails(
    id: string,
    payload: {
      studentName: string;
      matricNumber: string;
      feeDescription: string;
      payerName: string;
      reason: string;
    }
  ) {
    return this.request<{ success: boolean; message: string; payment: any }>(
      `/finance/payments/${encodeURIComponent(id)}/receipt-details`,
      {
        method: 'PUT',
        body: JSON.stringify(payload),
      }
    );
  }
  deletePayment(id: string) {
    return this.request<{ success: boolean; message: string }>(`/finance/payments/${id}`, {
      method: 'DELETE',
    });
  }

  // Attendance
  getAttendance(params?: any) {
    const q = new URLSearchParams(params).toString();
    return this.request<{ success: boolean; attendance: any[] }>(`/attendance${q ? `?${q}` : ''}`);
  }

  recordAttendance(payload: any) {
    return this.request<{ success: boolean; session: any }>('/attendance', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateAttendanceSession(id: string, payload: any) {
    return this.request<{ success: boolean; session: any }>(`/attendance/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteAttendanceSession(id: string) {
    return this.request<{ success: boolean; message: string }>(`/attendance/${id}`, {
      method: 'DELETE',
    });
  }

  // Support
  getSupportTickets() {
    return this.request<{ success: boolean; tickets: any[] }>('/support');
  }

  createSupportTicket(payload: any) {
    return this.request<{ success: boolean; ticket: any }>('/support', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  replySupportTicket(id: string, message: string) {
    return this.request<{ success: boolean; ticket: any }>(`/support/${id}/reply`, {
      method: 'POST',
      body: JSON.stringify({ message }),
    });
  }

  updateSupportTicket(id: string, payload: any) {
    return this.request<{ success: boolean; ticket: any }>(`/support/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  }

  deleteSupportTicket(id: string) {
    return this.request<{ success: boolean; message: string }>(`/support/${id}`, {
      method: 'DELETE',
    });
  }

  // Audit
  getAuditLogs(params?: any) {
    const q = new URLSearchParams(params).toString();
    return this.request<{ success: boolean; logs: any[] }>(`/audit${q ? `?${q}` : ''}`);
  }

  // Dashboard Stats
  getDashboardStats() {
    return this.request<{ success: boolean; stats: any }>('/dashboard/stats');
  }

  // Global Search
  globalSearch(q: string) {
    return this.request<{
      success: boolean;
      query: string;
      results: {
        students: any[];
        applicants: any[];
        courses: any[];
        documents: any[];
        sections: any[];
      };
    }>(`/search?q=${encodeURIComponent(q)}`);
  }

  // Content Management System (CMS) - News
  getNews(params?: { category?: string; status?: string; sliderOnly?: boolean; search?: string }) {
    const q = new URLSearchParams(params as any).toString();
    return this.request<{ success: boolean; articles: any[] }>(`/cms/news${q ? `?${q}` : ''}`);
  }

  getNewsArticle(id: string) {
    return this.request<{ success: boolean; article: any }>(`/cms/news/${id}`);
  }

  createNewsArticle(payload: any) {
    return this.request<{ success: boolean; article: any }>('/cms/news', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateNewsArticle(id: string, payload: any) {
    return this.request<{ success: boolean; article: any }>(`/cms/news/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteNewsArticle(id: string) {
    return this.request<{ success: boolean; message: string }>(`/cms/news/${id}`, {
      method: 'DELETE',
    });
  }

  toggleNewsSlider(id: string) {
    return this.request<{ success: boolean; isFeaturedInSlider: boolean }>(`/cms/news/${id}/toggle-slider`, {
      method: 'PATCH',
    });
  }

  // Content Management System (CMS) - Slides
  getSlides(params?: { activeOnly?: boolean }) {
    const q = new URLSearchParams(params as any).toString();
    return this.request<{ success: boolean; slides: any[] }>(`/cms/slides${q ? `?${q}` : ''}`);
  }

  createSlide(payload: any) {
    return this.request<{ success: boolean; slide: any }>('/cms/slides', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  updateSlide(id: string, payload: any) {
    return this.request<{ success: boolean; slide: any }>(`/cms/slides/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  deleteSlide(id: string) {
    return this.request<{ success: boolean; message: string }>(`/cms/slides/${id}`, {
      method: 'DELETE',
    });
  }

  // Page Builder Content
  getPageContent() {
    return this.request<{ success: boolean; pageContent: any }>('/cms/page-content');
  }

  updatePageContent(payload: any) {
    return this.request<{ success: boolean; pageContent: any }>('/cms/page-content', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  }

  getRetryableAdmissionFeeActivations(limit = 50) {
    const safeLimit = Math.min(Math.max(Math.floor(limit) || 50, 1), 200);

    return this.request<{
      success: boolean;
      items: Array<{
        applicationId: string;
        studentId: string;
        programmeId: string;
        academicSession: string;
        level: string;
        status: 'PENDING' | 'FAILED';
        attempts: number;
        lastError: string | null;
        activatedAt: string;
      }>;
    }>(`/admissions/fee-activation-retries?limit=${safeLimit}`);
  }

  retryAdmissionFeeActivation(applicationId: string) {
    return this.request<{
      success: boolean;
      feeActivationPending?: boolean;
      message: string;
      applicationId?: string;
      studentId?: string;
    }>(`/admissions/${encodeURIComponent(applicationId)}/retry-fee-activation`, {
      method: 'POST',
    });
  }
}

export const api = new ApiService();


