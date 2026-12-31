import { base, http } from './http';
import type { Appointment } from './appointment';
import type { PatientInfo } from './patient';

export const ACTIVE_THREAD_STORAGE_KEY = 'nano_clinic_ai_agent_thread_id';

export type AiEventRegistrationItem = {
  id?: number;
  userEventId?: number;
  eventId?: number;
  userId?: number;
  status?: string;
  registeredAt?: string | null;
  title?: string;
  eventName?: string;
  location?: string | null;
  startDate?: string | null;
};

export type AiSpecialtyItem = {
  id: number;
  name: string;
  description: string;
  imageUrl?: string | null;
};

export type AiDoctorItem = {
  id: number;
  fullName: string;
  degree: string;
  specialtyId: number | null;
  specialtyName: string;
  consultationFee: number;
  experience: string;
  description: string;
  avatarUrl?: string | null;
};

export type AiSlotItem = {
  shiftId: number;
  slotId: number;
  slotNumber?: number;
  date: string;
  startTime: string;
  endTime: string;
  shiftType?: string;
  doctorId: number;
  doctorName: string;
  specialtyId: number | null;
  specialtyName?: string;
};

export type AiEventItem = {
  id: number;
  title: string;
  description?: string;
  location?: string;
  startDate?: string | null;
  endDate?: string | null;
  voucherCode?: string | null;
  voucherName?: string | null;
  capacity?: number | null;
  registeredCount?: number;
  registrationStatus?: string;
};

export type AiVoucherItem = {
  id: number;
  voucherId?: number;
  code: string;
  name: string;
  discountValue: number | null;
  type: 'DISCOUNT' | 'SERVICE_TICKET' | string;
  expiryDate?: string | null;
};

export type AiConfirmItem = {
  actionType:
    | 'CREATE_APPOINTMENT'
    | 'CANCEL_APPOINTMENT'
    | 'RESCHEDULE_APPOINTMENT'
    | 'CREATE_PATIENT_PROFILE'
    | 'REGISTER_EVENT'
    | 'APPLY_VOUCHER';
  toolName: string;
  title: string;
  summary: Record<string, unknown>;
  args: Record<string, unknown>;
};

export type AiUiCard =
  | { type: 'REQUIRE_LOGIN'; message: string }
  | { type: 'SPECIALTY_LIST'; items: AiSpecialtyItem[] }
  | { type: 'DOCTOR_LIST'; specialtyId?: number | null; items: AiDoctorItem[] }
  | {
      type: 'CLINIC_INFO';
      clinicName: string;
      address: string;
      hotline: string;
      openHours: string;
      checkinEarlyMinutes?: number;
      parkingInfo?: string;
      minFee: number;
      maxFee: number;
      currency: string;
      bySpecialty?: Array<{
        specialtyId: number;
        specialtyName: string;
        minFee: number;
        maxFee: number;
        doctorCount: number;
      }>;
    }
  | {
      type: 'EVENTS_VOUCHERS';
      events: AiEventItem[];
      publicVouchers: AiVoucherItem[];
      myVouchers: AiVoucherItem[];
    }
  | { type: 'SLOT_LIST'; slots: AiSlotItem[] }
  | {
      type: 'PATIENT_PROFILES';
      profiles: PatientInfo[];
      accountOwnerHint?: {
        fullName?: string;
        email?: string;
        phoneNumber?: string | null;
        gender?: string;
      };
    }
  | { type: 'MY_APPOINTMENTS'; filter?: string; appointments: Appointment[] }
  | { type: 'PROFILE_CREATED'; profile: PatientInfo }
  | { type: 'APPOINTMENT_BOOKED'; appointment: Appointment }
  | { type: 'APPOINTMENT_CANCELLED'; appointment: Appointment }
  | { type: 'APPOINTMENT_RESCHEDULED'; appointment: Appointment }
  | { type: 'VOUCHER_APPLIED'; appointment: Appointment }
  | { type: 'EVENT_REGISTERED'; registration: AiEventRegistrationItem }
  | {
      type: 'PDF_REPORT_CARD';
      visitCount: number;
      profileId?: number | null;
      profileName?: string | null;
      fromDate?: string | null;
      toDate?: string | null;
      downloadToken?: string;
      downloadUrl?: string;
      tokenRedacted?: boolean;
      expiresAt: string;
      ttlSeconds: number;
    }
  | {
      type: 'CONFIRM_REQUIRED'; confirmationId: string;
      items: AiConfirmItem[];
      settledStatus?: 'APPROVED' | 'CANCELLED' | 'SUPERSEDED';
    }
  | {
      type: 'EMERGENCY_ALERT';
      actions?: Array<{ type: string; label: string; value: string }>;
    };

export type AiAgentTurnResponse = {
  threadId: string;
  provider?: 'openai' | 'gemini' | 'mock' | null;
  model?: string | null;
  text: string;
  urgency: 'normal' | 'emergency';
  uiPayload: AiUiCard[];
  interruptState: { type: 'CONFIRM_REQUIRED'; confirmationId: string; items: AiConfirmItem[] } | null;
  approved?: boolean;
};

export type AiThreadSummary = {
  threadId: string;
  title: string;
  lastMessagePreview: string;
  messageCount: number;
  hasPendingInterrupt: boolean;
  updatedAt: string | null;
  createdAt: string | null;
};

export type AiThreadTurn = {
  turnId: string;
  role: 'user' | 'assistant';
  text: string;
  uiPayload: AiUiCard[] | null;
  urgency: 'normal' | 'emergency';
  createdAt: string | null;
};

export type AiThreadDetail = {
  threadId: string;
  title: string;
  hasPendingInterrupt: boolean;
  pendingInterrupt: { type: 'CONFIRM_REQUIRED'; confirmationId: string; items: AiConfirmItem[] } | null;
  turns: AiThreadTurn[];
  updatedAt: string | null;
};

export function resolveBackendAssetUrl(url?: string | null): string | null {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  const apiOrigin = base.replace(/\/api\/?$/i, '');
  if (url.startsWith('/')) {
    return `${apiOrigin}${url}`;
  }
  return `${apiOrigin}/${url}`;
}

type PreviewHandler = (preview: { text: string; cards: AiUiCard[] }) => void;

async function requestTurn(path: string, payload: object, preview?: PreviewHandler): Promise<AiAgentTurnResponse> {
  if (!preview || typeof ReadableStream === 'undefined' || typeof TextDecoder === 'undefined') {
    const res = await http.post(path, payload);
    return res.data.data;
  }

  // Keep the same session, authentication and 401 refresh interceptors for both transports.
  const res = await http.post<ReadableStream<Uint8Array>>(path, payload, {
    adapter: 'fetch',
    responseType: 'stream',
    headers: { Accept: 'text/event-stream' },
  }).catch(async (err) => {
    const response = err?.response;
    if (response?.data instanceof ReadableStream) {
      response.data = await new Response(response.data).json().catch(() => null);
    }
    throw err;
  });
  if (!String(res.headers['content-type']).includes('text/event-stream')) {
    return (await new Response(res.data).json()).data;
  }

  const reader = res.data.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let cards: AiUiCard[] = [];
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer = (buffer + decoder.decode(chunk.value, { stream: true })).replace(/\r\n/g, '\n');
      let end;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const event = /^event: (.+)$/m.exec(frame)?.[1];
        const data = /^data: (.+)$/m.exec(frame)?.[1];
        if (!data) continue;
        const value = JSON.parse(data);
        if (event === 'done') return value;
        if (event === 'failure') throw new Error('Không thể hoàn tất phản hồi.');
        if (event === 'cards') cards = value;
        else if (event === 'delta') text += value;
        else if (event === 'reset') text = '';
        else continue;
        preview({ text, cards });
      }
    }
    throw new Error('Kết nối bị gián đoạn.');
  } finally {
    reader.releaseLock();
  }
}

export async function sendAiAgentChat(payload: {
  confirmationId?: string;
  threadId?: string | null;
  message: string;
  displayMessage?: string | null;
}, preview?: PreviewHandler): Promise<AiAgentTurnResponse> {
  return requestTurn('/ai-agent/chat', payload, preview);
}

export async function resumeAiAgentAction(payload: {
  confirmationId: string;
  threadId: string;
  approved: boolean;
}, preview?: PreviewHandler): Promise<AiAgentTurnResponse> {
  return requestTurn('/ai-agent/resume', payload, preview);
}

export async function fetchAiAgentThreads(): Promise<AiThreadSummary[]> {
  const res = await http.get('/ai-agent/threads');
  return Array.isArray(res.data?.data) ? (res.data.data as AiThreadSummary[]) : [];
}

export async function openAiAgentThread(threadId: string): Promise<AiThreadDetail> {
  const res = await http.post(`/ai-agent/threads/${encodeURIComponent(threadId)}/open`);
  return res.data.data;
}

export async function fetchAiAgentThreadDetail(threadId: string): Promise<AiThreadDetail> {
  const res = await http.get(`/ai-agent/threads/${encodeURIComponent(threadId)}`);
  return res.data?.data as AiThreadDetail;
}

export async function deleteAiAgentThread(threadId: string): Promise<void> {
  await http.delete(`/ai-agent/threads/${encodeURIComponent(threadId)}`);
}

export async function downloadAiMedicalReportPdf(downloadToken: string): Promise<void> {
  const res = await http.get(`/ai-agent/reports/${encodeURIComponent(downloadToken)}`, {
    responseType: 'blob',
  });

  const contentDisposition = String(res.headers?.['content-disposition'] || '');
  const filenameMatch = contentDisposition.match(/filename="?([^";]+)"?/i);
  const filename = filenameMatch?.[1] || `lich-su-kham-nano-clinic.pdf`;

  const blob = new Blob([res.data], { type: 'application/pdf' });
  const blobUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = blobUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => window.URL.revokeObjectURL(blobUrl), 5000);
}

export type AiVoiceTranscribeResponse = {
  text: string;
  provider?: string;
  model?: string;
  durationMs?: number;
};

function getExtensionForAudioMime(mimeType: string): string {
  const baseMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  if (baseMime.includes('mp4') || baseMime.includes('m4a')) return 'mp4';
  if (baseMime.includes('ogg')) return 'ogg';
  if (baseMime.includes('mpeg') || baseMime.includes('mp3')) return 'mp3';
  if (baseMime.includes('wav')) return 'wav';
  return 'webm';
}

export async function transcribeAiVoice(audioBlob: Blob): Promise<AiVoiceTranscribeResponse> {
  const form = new FormData();
  const ext = getExtensionForAudioMime(audioBlob.type);
  form.append('audio', audioBlob, `voice-command.${ext}`);

  const res = await http.post('/ai-agent/transcribe', form, {
    timeout: 22000,
  });
  return (res.data?.data ?? { text: '' }) as AiVoiceTranscribeResponse;
}

export async function synthesizeAiVoice(text: string, signal?: AbortSignal): Promise<Blob> {
  const res = await http.post(
    '/ai-agent/tts',
    { text },
    {
      responseType: 'blob',
      timeout: 22000,
      signal,
    },
  );
  const contentType = String(res.headers?.['content-type'] || 'audio/wav');
  return res.data instanceof Blob ? res.data : new Blob([res.data], { type: contentType });
}
