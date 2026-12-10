import { http } from './http';
import type { HandoffTicketSummary, PendingChatAction } from './aiReceptionist';

export type UrgencyLevel = 'emergency' | 'urgent' | 'routine' | 'info';

export interface SuggestedSlot {
  optionId?: string;
  shiftId?: number;
  slotId?: number;
  slotNumber?: number;
  date: string;
  startTime: string;
  endTime: string;
  shiftType?: string;
  doctorId?: number;
  doctorName: string;
  specialtyId?: number | null;
  specialtyName?: string;
  consultationFee?: number;
}

export interface ListedChatAppointment {
  index: number;
  appointmentNo: string;
  date: string;
  time: string;
  doctorName: string;
  specialtyName?: string;
  status: string;
  type?: string;
  patientCount?: number;
  rescheduleCount?: number;
  finalAmount?: number;
}

export interface QuickReplyItem {
  label: string;
  query?: string;
  type?: string;
  specialtyId?: number;
  value?: string;
}

export interface ChatAction {
  type: string;
  label: string;
  value?: string;
}

export interface ChatResponseData {
  sessionId?: string;
  answer: string;
  intent: string;
  urgency: UrgencyLevel;
  specialtyId?: number | null;
  requiresLogin?: boolean;
  appointments?: ListedChatAppointment[];
  slotOptions?: SuggestedSlot[];
  suggestedSlots?: SuggestedSlot[];
  pendingAction?: PendingChatAction | null;
  handoffTicket?: HandoffTicketSummary | null;
  quickReplies?: QuickReplyItem[];
  actions?: ChatAction[];
  redFlags?: string[];
  needsMoreInfo?: boolean;
  demoMode?: boolean;
}

export interface ChatMessage {
  id: string;
  text: string;
  isUser: boolean;
  timestamp: Date;
  isError?: boolean;
  retryText?: string;
  intent?: string;
  isRescheduleContext?: boolean;
  rescheduleAppointmentIndex?: number | null;
  urgency?: UrgencyLevel;
  specialtyId?: number | null;
  requiresLogin?: boolean;
  appointments?: ListedChatAppointment[];
  slotOptions?: SuggestedSlot[];
  suggestedSlots?: SuggestedSlot[];
  pendingAction?: PendingChatAction | null;
  handoffTicket?: HandoffTicketSummary | null;
  quickReplies?: QuickReplyItem[];
  actions?: ChatAction[];
}

export async function askChatbot(
  message: string,
  history: Array<{ role: string; text: string }> = [],
  sessionId?: string
): Promise<ChatResponseData> {
  try {
    const response = await http.post<{ success: boolean; data: ChatResponseData }>('/chat/ask', {
      message,
      history,
      sessionId,
    });
    return response.data.data;
  } catch (error) {
    console.error('Chatbot API error:', error);
    throw error;
  }
}
