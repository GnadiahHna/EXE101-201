import type { ChatMessage, ListedChatAppointment } from '../../api/chatbot';

export const RESCHEDULE_SLOT_INTENTS = new Set([
  'reschedule_request',
  'reschedule_slot_options',
  'propose_reschedule',
]);

const NON_RESCHEDULE_SLOT_INTENTS = new Set([
  'symptom_triage',
  'booking_help',
  'clinic_booking_guide',
  'clinic_specialties',
  'clinic_info',
  'clinic_pricing',
  'clinic_hours',
  'clinic_address',
]);

function stripViTones(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

export function isRescheduleUserText(text: string): boolean {
  const norm = stripViTones(text).replace(/\s+/g, ' ').trim();
  if (!norm) return false;
  return (
    norm.includes('doi lich') ||
    norm.includes('doi gio') ||
    norm.includes('doi ngay') ||
    norm.includes('chuyen lich') ||
    norm.includes('reschedule')
  );
}

export function resolveAppointmentIndexFromText(
  text: string,
  appointments: ListedChatAppointment[],
): number | null {
  if (!Array.isArray(appointments) || appointments.length === 0) return null;
  const raw = String(text || '');

  for (const appt of appointments) {
    if (!appt.appointmentNo) continue;
    const tag = `#${appt.appointmentNo}`.toLowerCase();
    if (raw.toLowerCase().includes(tag)) {
      return appt.index;
    }
  }

  const norm = stripViTones(raw);
  const idxMatch = /(?:lich(?:\s+hen)?\s*(?:so|#)|so)\s*(\d+)/i.exec(norm);
  if (idxMatch) {
    const parsed = Number(idxMatch[1]);
    if (appointments.some((a) => a.index === parsed)) {
      return parsed;
    }
  }

  return null;
}

export function inferRescheduleContextForReply({
  userText,
  replyIntent,
  listedAppointments,
  overrideAppointmentIndex = null,
}: {
  userText: string;
  replyIntent?: string;
  listedAppointments: ListedChatAppointment[];
  overrideAppointmentIndex?: number | null;
}): boolean {
  if (!Array.isArray(listedAppointments) || listedAppointments.length === 0) {
    return false;
  }
  if (replyIntent && RESCHEDULE_SLOT_INTENTS.has(replyIntent)) {
    return true;
  }
  if (replyIntent && NON_RESCHEDULE_SLOT_INTENTS.has(replyIntent)) {
    return false;
  }
  return overrideAppointmentIndex != null || isRescheduleUserText(userText);
}

export function isRescheduleSlotMessage(
  message: Pick<ChatMessage, 'intent' | 'isRescheduleContext'>,
  listedAppointmentsCount: number,
): boolean {
  if (listedAppointmentsCount <= 0) return false;
  return Boolean(
    message.isRescheduleContext || (message.intent && RESCHEDULE_SLOT_INTENTS.has(message.intent)),
  );
}

export function getEffectiveRescheduleIndex(
  preferredIndex: number | null | undefined,
  listedAppointments: ListedChatAppointment[],
): number {
  if (!Array.isArray(listedAppointments) || listedAppointments.length === 0) {
    return 1;
  }
  if (
    typeof preferredIndex === 'number' &&
    listedAppointments.some((a) => a.index === preferredIndex)
  ) {
    return preferredIndex;
  }
  return listedAppointments[0].index;
}

export function resolveActiveRescheduleIndex(
  manualAppointmentIndex: number | null | undefined,
  messageAppointmentIndex: number | null | undefined,
  selectedAppointmentIndex: number | null | undefined,
  listedAppointments: ListedChatAppointment[],
): number {
  if (!Array.isArray(listedAppointments) || listedAppointments.length === 0) {
    return 1;
  }
  for (const candidate of [
    manualAppointmentIndex,
    messageAppointmentIndex,
    selectedAppointmentIndex,
  ]) {
    if (typeof candidate === 'number' && listedAppointments.some((a) => a.index === candidate)) {
      return candidate;
    }
  }
  return listedAppointments[0].index;
}
