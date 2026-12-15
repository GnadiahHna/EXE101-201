import { http } from './http';

export interface PendingActionPreview {
  appointmentNo?: string;
  fromDate?: string;
  fromTime?: string;
  toDate?: string;
  toTime?: string;
  appointmentDate?: string;
  appointmentTime?: string;
  doctorName?: string;
  specialtyName?: string;
  patientCount?: number;
  rescheduleCount?: number;
  maxReschedules?: number;
  projectedCancelledCount?: number;
  lockThreshold?: number;
  willLockAfterCancel?: boolean;
  summaryText?: string;
}

export interface PendingChatAction {
  pendingActionId: string;
  type: 'RESCHEDULE' | 'CANCEL';
  status: 'PENDING' | 'PROCESSING' | 'EXECUTED' | 'EXPIRED' | 'CANCELLED';
  idempotencyKey: string;
  expiresAt: string;
  preview: PendingActionPreview;
  warnings?: string[];
}

export interface HandoffTicketSummary {
  id?: number;
  code: string;
  reason: 'EMERGENCY' | 'COMPLEX' | 'NO_ANSWER' | 'HUMAN_REQUEST' | 'POLICY_EXCEPTION' | 'COMPLAINT';
  urgency: string;
  status: 'NEW' | 'ACKED' | 'RESOLVED';
  summary?: string;
  lastMessages?: Array<{ role: string; text: string; timestamp?: string }>;
  contact?: { phone?: string | null; name?: string | null; note?: string | null };
  waitingMinutes?: number;
  resolutionNote?: string | null;
  repliedToPatient?: boolean;
  hasContact?: boolean;
  createdAt?: string;
}

export interface KnowledgeEntryItem {
  id: number;
  title: string;
  answer: string;
  renderedAnswer?: string;
  tags: string[];
  specialtyId: number | null;
  specialtyName?: string;
  isActive: boolean;
  requiresApproval: boolean;
  version: number;
  updatedAt?: string;
}

export interface UnansweredQuestionItem {
  id: number;
  normalizedQuestion: string;
  sampleQuestion: string;
  count: number;
  status: 'OPEN' | 'RESOLVED' | 'IGNORED';
  linkedKnowledgeId?: number | null;
  lastAskedAt: string;
}

export interface AiReceptionistAnalyticsData {
  totalChatSessions: number;
  resolvedWithoutHandoffCount: number;
  resolvedWithoutHandoffRatePercent: number;
  chatRescheduleCount: number;
  chatCancelCount: number;
  handoffsByReason: Array<{ reason: string; count: number }>;
  resolvedHandoffsCount: number;
  avgHandoffResolutionMinutes: number;
  topUnansweredQuestions: Array<{ id: number; sampleQuestion: string; count: number; lastAskedAt: string }>;
  waitlistSlotsFilledAfterChatReschedule: number;
  waitlistBookedAfterChatReschedule: number;
}

export async function proposeRescheduleSelection(payload: {
  sessionId: string;
  appointmentIndex: number;
  optionId: string;
  reason?: string;
}) {
  const res = await http.post('/chat/actions/propose-reschedule', payload);
  return res.data?.data as {
    pendingAction?: PendingChatAction | null;
    handoffTicket?: HandoffTicketSummary | null;
    toolResult?: Record<string, unknown>;
  };
}

export async function confirmChatAction(pendingActionId: string, idempotencyKey?: string) {
  const res = await http.post(
    `/chat/actions/${encodeURIComponent(pendingActionId)}/confirm`,
    { idempotencyKey },
    idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : undefined,
  );
  return res.data?.data as {
    idempotent: boolean;
    pendingActionId: string;
    type: string;
    status: string;
    message: string;
    result?: Record<string, unknown>;
  };
}

export async function dismissChatAction(pendingActionId: string) {
  const res = await http.post(`/chat/actions/${encodeURIComponent(pendingActionId)}/dismiss`);
  return res.data?.data as { pendingActionId: string; status: string; message: string };
}

export async function submitHandoffContact(
  code: string,
  payload: { sessionId: string; phone: string; name?: string; note?: string },
) {
  const res = await http.post(`/chat/handoffs/${encodeURIComponent(code)}/contact`, payload);
  return res.data?.data as { code: string; status: string; contactSaved: boolean };
}

export async function fetchHandoffTickets(params: { status?: string; reason?: string } = {}) {
  const res = await http.get('/receptionist/handoffs', { params });
  return res.data?.data as {
    tickets: HandoffTicketSummary[];
    counts: { newCount: number; emergencyNewCount: number };
  };
}

export async function ackHandoffTicket(id: number) {
  const res = await http.patch(`/receptionist/handoffs/${id}/ack`);
  return res.data?.data as HandoffTicketSummary;
}

export async function resolveHandoffTicket(
  id: number,
  payload: { resolutionNote: string; replyToPatient?: boolean },
) {
  const res = await http.patch(`/receptionist/handoffs/${id}/resolve`, payload);
  return res.data?.data as HandoffTicketSummary;
}

export async function fetchKnowledgeEntries(params: { search?: string; specialtyId?: string; isActive?: string } = {}) {
  const res = await http.get('/admin/knowledge', { params });
  return (res.data?.data || []) as KnowledgeEntryItem[];
}

export async function createKnowledgeEntry(payload: {
  title: string;
  answer: string;
  tags?: string[] | string;
  specialtyId?: number | null;
  isActive?: boolean;
  unansweredId?: number;
}) {
  const res = await http.post('/admin/knowledge', payload);
  return res.data?.data as KnowledgeEntryItem;
}

export async function updateKnowledgeEntry(
  id: number,
  payload: Partial<{
    title: string;
    answer: string;
    tags: string[] | string;
    specialtyId: number | null;
    isActive: boolean;
  }>,
) {
  const res = await http.put(`/admin/knowledge/${id}`, payload);
  return res.data?.data as KnowledgeEntryItem;
}

export async function deleteKnowledgeEntry(id: number) {
  const res = await http.delete(`/admin/knowledge/${id}`);
  return res.data?.data;
}

export async function fetchUnansweredQuestions(params: { status?: string } = {}) {
  const res = await http.get('/admin/unanswered-questions', { params });
  return (res.data?.data || []) as UnansweredQuestionItem[];
}

export async function updateUnansweredQuestionStatus(id: number, status: 'OPEN' | 'RESOLVED' | 'IGNORED') {
  const res = await http.patch(`/admin/unanswered-questions/${id}`, { status });
  return res.data?.data as UnansweredQuestionItem;
}

export async function fetchAiReceptionistAnalytics() {
  const res = await http.get('/admin/analytics/ai-receptionist');
  return res.data?.data as AiReceptionistAnalyticsData;
}

export interface AiUsagePurposeItem {
  purpose: string;
  label: string;
  count: number;
  budget: number;
  remaining: number;
  totalTokens: number;
  usagePercent: number;
  exhausted: boolean;
  budgetExhausted?: boolean;
  budgetRejectedCount?: number;
  googleQuotaDailyCount?: number;
  googleQuotaRpmCount?: number;
  googleDailyQuotaExhausted?: boolean;
  lastFailureSource?: string | null;
  lastFailureAt?: string | null;
  lastRetryAfterText?: string | null;
}

export interface AiUsageAdminAlert {
  type: 'app_budget' | 'google_quota_daily';
  severity: 'warning' | 'danger';
  title: string;
  message: string;
  recommendation: string;
  purposes: string[];
}

export interface AdminAiUsageData {
  date: string;
  clinicTimeZone: string;
  namespace?: string;
  aiProcessingEnabled: boolean;
  featureAiReceptionist: boolean;
  maxCallsPerMessage: number;
  modelsConfigured: string[];
  purposes: AiUsagePurposeItem[];
  totals: {
    count: number;
    budget: number;
    remaining: number;
    totalTokens: number;
    usagePercent: number;
    budgetRejectedCount?: number;
    googleQuotaDailyCount?: number;
    googleQuotaRpmCount?: number;
  };
  appBudgetExhausted?: boolean;
  exhaustedAppPurposes?: Array<{
    purpose: string;
    label: string;
    count: number;
    budget: number;
    budgetRejectedCount: number;
  }>;
  googleDailyQuotaExhausted?: boolean;
  exhaustedGooglePurposes?: Array<{
    purpose: string;
    label: string;
    googleQuotaDailyCount: number;
    lastRetryAfterText: string | null;
    lastFailureAt: string | null;
  }>;
  adminAlerts?: AiUsageAdminAlert[];
  friendlyNotice?: string | null;
}

export async function fetchAdminAiUsage() {
  const res = await http.get('/admin/ai-usage');
  return res.data?.data as AdminAiUsageData;
}

export interface ScopeMissItem {
  _id: string;
  questionHash: string;
  redactedText: string;
  layer: string;
  scope: 'OFF_TOPIC' | 'UNCLEAR';
  intent: string;
  confidence: number | null;
  count: number;
  reviewedStatus: 'NEW' | 'LABELED' | 'IGNORED';
  suggestedLabel?: { scope?: string; intent?: string } | null;
  lastSeenAt: string;
}

export interface CustomScopeExampleItem {
  id: number;
  text: string;
  scope: 'IN_SCOPE' | 'UNCLEAR' | 'OFF_TOPIC';
  intent?: string | null;
  createdAt?: string;
}

export interface ScopeMissListResponse {
  misses: ScopeMissItem[];
  customExamples: CustomScopeExampleItem[];
  customCount: number;
  maxCustomExamples: number;
  maxExampleLength: number;
}

export async function fetchScopeMisses(params: { reviewedStatus?: string; scope?: string; search?: string } = {}) {
  const res = await http.get('/admin/scope-misses', { params });
  return res.data?.data as ScopeMissListResponse;
}

export async function updateScopeMissReview(
  id: string,
  payload: { reviewedStatus?: 'NEW' | 'LABELED' | 'IGNORED'; suggestedLabel?: { scope: string; intent?: string } },
) {
  const res = await http.patch(`/admin/scope-misses/${id}`, payload);
  return res.data?.data as ScopeMissItem;
}

export async function promoteScopeMissToExample(
  id: string,
  payload: { scope: 'IN_SCOPE' | 'UNCLEAR' | 'OFF_TOPIC'; intent?: string; text?: string },
) {
  const res = await http.post(`/admin/scope-misses/${id}/promote`, payload);
  return res.data?.data as CustomScopeExampleItem;
}

export async function deleteCustomScopeExample(id: number) {
  const res = await http.delete(`/admin/scope-examples/${id}`);
  return res.data?.data;
}

export async function exportScopeExamplesJson() {
  const res = await http.get('/admin/scope-examples/export');
  return res.data?.data as {
    exportedAt: string;
    customCount: number;
    baseCount: number;
    totalCount: number;
    examples: Array<{ id: string; text: string; scope: string; intent: string | null; source: string }>;
  };
}

export interface ImprovementDraftSourceRef {
  sourceType: string;
  refId: string;
  text: string;
}

export interface ImprovementDraftItem {
  id: number;
  clusterKey: string;
  sourceTypes: string[];
  sourceRefs: ImprovementDraftSourceRef[];
  sampleTexts: string[];
  totalOccurrences: number;
  similarityMethod: 'embedding' | 'token_jaccard';
  targetType: 'SCOPE_EXAMPLE' | 'KNOWLEDGE_ENTRY';
  draftLabel: {
    scope: 'IN_SCOPE' | 'UNCLEAR' | 'OFF_TOPIC';
    intent: string;
  };
  draftKb: {
    title: string;
    answer: string;
    tags: string[];
    specialtyId?: number | null;
  };
  aiGenerated: boolean;
  draftTag: string;
  status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';
  appliedTargetType?: 'SCOPE_EXAMPLE' | 'KNOWLEDGE_ENTRY' | null;
  appliedTargetId?: number | null;
  reviewNote?: string;
  reviewedAt?: string;
  createdAt?: string;
}

export interface ImprovementDraftListResponse {
  drafts: ImprovementDraftItem[];
  counts: {
    pending: number;
    approved: number;
    rejected: number;
  };
}

export async function fetchImprovementDrafts(status: 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'ALL' = 'PENDING_REVIEW') {
  const res = await http.get('/admin/ai-improvements', { params: { status } });
  return res.data?.data as ImprovementDraftListResponse;
}

export async function generateImprovementDrafts(maxClusters = 10) {
  const res = await http.post('/admin/ai-improvements/generate', { maxClusters });
  return res.data?.data as {
    createdCount: number;
    signalCount?: number;
    clusterCount?: number;
    drafts: ImprovementDraftItem[];
    message?: string;
  };
}

export async function approveImprovementDraft(
  id: number,
  payload: {
    targetType: 'SCOPE_EXAMPLE' | 'KNOWLEDGE_ENTRY';
    scope?: 'IN_SCOPE' | 'UNCLEAR' | 'OFF_TOPIC';
    intent?: string;
    text?: string;
    title?: string;
    answer?: string;
    tags?: string[];
    specialtyId?: number | null;
    note?: string;
  },
) {
  const res = await http.post(`/admin/ai-improvements/${id}/approve`, payload);
  return res.data?.data as ImprovementDraftItem;
}

export async function rejectImprovementDraft(id: number, payload: { note?: string; ignoreSources?: boolean } = {}) {
  const res = await http.post(`/admin/ai-improvements/${id}/reject`, payload);
  return res.data?.data as ImprovementDraftItem;
}
