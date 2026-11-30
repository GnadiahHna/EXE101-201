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
