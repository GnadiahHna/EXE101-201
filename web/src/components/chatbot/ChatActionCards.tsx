import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ChatMessage, ListedChatAppointment, SuggestedSlot, QuickReplyItem } from '../../api/chatbot';
import {
  confirmChatAction,
  dismissChatAction,
  proposeRescheduleSelection,
  submitHandoffContact,
} from '../../api/aiReceptionist';
import {
  isRescheduleSlotMessage,
  resolveActiveRescheduleIndex,
} from './chatSlotContext';

interface ChatActionCardsProps {
  message: ChatMessage;
  sessionId: string;
  listedAppointments: ListedChatAppointment[];
  selectedAppointmentIndex: number | null;
  onSelectAppointmentIndex: (index: number) => void;
  onChooseRescheduleAppointment?: (appointmentIndex: number, query: string) => void;
  onSelectBookingSlot: (slot: SuggestedSlot) => void;
  onQuickReply: (query: string) => void;
  onAppendBotMessage: (msg: Partial<ChatMessage> & { text: string }) => void;
  onActionSettled?: (pendingActionId: string, nextStatus: 'EXECUTED' | 'CANCELLED') => void;
}

export default function ChatActionCards({
  message,
  sessionId,
  listedAppointments,
  selectedAppointmentIndex,
  onSelectAppointmentIndex,
  onChooseRescheduleAppointment,
  onSelectBookingSlot,
  onQuickReply,
  onAppendBotMessage,
  onActionSettled,
}: ChatActionCardsProps) {
  const navigate = useNavigate();
  const [busyActionId, setBusyActionId] = useState<string | null>(null);
  const [contactPhone, setContactPhone] = useState('');
  const [contactSaved, setContactSaved] = useState(Boolean(message.handoffTicket?.hasContact));
  const [contactError, setContactError] = useState('');
  const [manualAppointmentIndex, setManualAppointmentIndex] = useState<number | null>(null);

  const handleLoginRedirect = () => {
    const currentPath = `${window.location.pathname}${window.location.search}`;
    navigate(`/login?returnUrl=${encodeURIComponent(currentPath)}`);
  };

  const isRescheduleSlots = isRescheduleSlotMessage(message, listedAppointments.length);
  const activeAppointmentIndex = resolveActiveRescheduleIndex(
    manualAppointmentIndex,
    message.rescheduleAppointmentIndex,
    selectedAppointmentIndex,
    listedAppointments,
  );

  const handleChooseRescheduleOption = async (slot: SuggestedSlot) => {
    if (!isRescheduleSlots || !slot.optionId || !sessionId) {
      onSelectBookingSlot(slot);
      return;
    }

    try {
      setBusyActionId(slot.optionId);
      const res = await proposeRescheduleSelection({
        sessionId,
        appointmentIndex: activeAppointmentIndex,
        optionId: slot.optionId,
      });

      if (res.pendingAction) {
        onAppendBotMessage({
          text: res.pendingAction.preview?.summaryText || 'Vui lòng kiểm tra thông tin đổi lịch bên dưới và bấm xác nhận:',
          pendingAction: res.pendingAction,
        });
      } else if (res.handoffTicket) {
        onAppendBotMessage({
          text: String((res.toolResult as Record<string, unknown>)?.reason || 'Không thể tự động đổi lịch theo chính sách. Mình đã chuyển yêu cầu tới lễ tân.'),
          handoffTicket: res.handoffTicket,
        });
      }
    } catch {
      onAppendBotMessage({
        text: 'Không thể tạo đề xuất đổi lịch cho khung giờ này. Vui lòng thử khung giờ khác.',
        isError: true,
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleConfirmPending = async () => {
    if (!message.pendingAction) return;
    const pa = message.pendingAction;
    try {
      setBusyActionId(pa.pendingActionId);
      const res = await confirmChatAction(pa.pendingActionId, pa.idempotencyKey);
      onActionSettled?.(pa.pendingActionId, 'EXECUTED');
      onAppendBotMessage({
        text: res.message || 'Thao tác lịch hẹn đã được thực hiện thành công.',
      });
    } catch (err: unknown) {
      const apiErr = err as { response?: { data?: { message?: string } } };
      onAppendBotMessage({
        text: apiErr?.response?.data?.message || 'Không thể xác nhận thao tác lịch hẹn. Vui lòng thử lại.',
        isError: true,
      });
    } finally {
      setBusyActionId(null);
    }
  };

  const handleDismissPending = async () => {
    if (!message.pendingAction) return;
    const pa = message.pendingAction;
    try {
      setBusyActionId(pa.pendingActionId);
      const res = await dismissChatAction(pa.pendingActionId);
      onActionSettled?.(pa.pendingActionId, 'CANCELLED');
      onAppendBotMessage({
        text: res.message || 'Đã giữ nguyên lịch hẹn hiện tại.',
      });
    } catch {
      onActionSettled?.(pa.pendingActionId, 'CANCELLED');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!message.handoffTicket?.code) return;
    setContactError('');
    try {
      setBusyActionId(message.handoffTicket.code);
      await submitHandoffContact(message.handoffTicket.code, {
        sessionId,
        phone: contactPhone.trim(),
      });
      setContactSaved(true);
    } catch (err: unknown) {
      const apiErr = err as { response?: { data?: { message?: string } } };
      setContactError(apiErr?.response?.data?.message || 'Số điện thoại chưa hợp lệ (ví dụ: 0912345678)');
    } finally {
      setBusyActionId(null);
    }
  };

  const displaySlots = (message.slotOptions && message.slotOptions.length > 0)
    ? message.slotOptions
    : (message.suggestedSlots || []);

  return (
    <div className="d-flex flex-column gap-2 mt-2">
      {/* Login Prompt with returnUrl */}
      {message.requiresLogin && (
        <div className="p-2 rounded border bg-white">
          <div className="small text-muted mb-1">Cần đăng nhập tài khoản bệnh nhân để tiếp tục:</div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={handleLoginRedirect}
            aria-label="Đăng nhập để tiếp tục"
          >
            Đăng nhập ngay
          </button>
        </div>
      )}

      {/* Listed Appointments */}
      {message.appointments && message.appointments.length > 0 && (
        <div className="p-2 bg-light rounded border">
          <div className="small fw-bold text-dark mb-1">📋 Lịch hẹn của bạn:</div>
          <div className="d-flex flex-column gap-1">
            {message.appointments.map((appt) => (
              <div key={appt.index} className="p-2 bg-white rounded border small d-flex justify-content-between align-items-center gap-2">
                <div>
                  <div className="fw-semibold">
                    {appt.index}. #{appt.appointmentNo} • {appt.date} ({appt.time})
                  </div>
                  <div className="text-muted">
                    {appt.doctorName} {appt.specialtyName ? `• ${appt.specialtyName}` : ''} • [{appt.status}]
                  </div>
                </div>
                <div className="d-flex gap-1">
                  <button
                    type="button"
                    className="btn btn-outline-primary btn-sm py-0 px-2"
                    onClick={() => {
                      const query = `Tôi muốn đổi lịch số ${appt.index} (#${appt.appointmentNo})`;
                      if (onChooseRescheduleAppointment) {
                        onChooseRescheduleAppointment(appt.index, query);
                      } else {
                        onQuickReply(query);
                      }
                    }}
                  >
                    Đổi
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline-danger btn-sm py-0 px-2"
                    onClick={() => onQuickReply(`Tôi muốn hủy lịch số ${appt.index} (#${appt.appointmentNo})`)}
                  >
                    Hủy
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Slot Selection Cards (Opaque optionId or Classic booking slot) */}
      {displaySlots.length > 0 && (
        <div className="p-2 bg-light rounded border">
          <div className="small fw-bold text-primary mb-1">
            {isRescheduleSlots ? '📅 Chọn khung giờ muốn đổi sang:' : '📅 Khung giờ khám gợi ý:'}
          </div>
          {isRescheduleSlots && listedAppointments.length >= 2 && (
            <div className="mb-2">
              <select
                className="form-select form-select-sm"
                aria-label="Chọn lịch hẹn cần đổi"
                value={activeAppointmentIndex}
                onChange={(e) => {
                  const nextIdx = Number(e.target.value);
                  setManualAppointmentIndex(nextIdx);
                  onSelectAppointmentIndex(nextIdx);
                }}
              >
                {listedAppointments.map((appt) => (
                  <option key={appt.index} value={appt.index}>
                    Đổi lịch số {appt.index} (#{appt.appointmentNo} • {appt.date} {appt.time})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="d-flex flex-column gap-1">
            {displaySlots.map((slot, idx) => {
              const shiftName =
                slot.shiftType === 'MORNING'
                  ? 'Sáng'
                  : slot.shiftType === 'AFTERNOON'
                  ? 'Chiều'
                  : slot.shiftType === 'EVENING'
                  ? 'Tối'
                  : '';
              const key = slot.optionId || `${slot.shiftId}-${slot.slotId}-${idx}`;
              const isBusy = busyActionId === slot.optionId;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={Boolean(busyActionId)}
                  className="btn btn-outline-primary btn-sm text-start py-1"
                  onClick={() => handleChooseRescheduleOption(slot)}
                >
                  <div className="fw-bold">
                    {isBusy ? 'Đang tạo xác nhận...' : `${slot.date} (${slot.startTime} - ${slot.endTime})`}
                    {shiftName ? ` • Ca ${shiftName}` : ''}
                  </div>
                  <div className="small text-muted">
                    {slot.doctorName}
                    {slot.consultationFee && slot.consultationFee > 0
                      ? ` • ${Number(slot.consultationFee).toLocaleString('vi-VN')} VNĐ`
                      : ''}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Pending Action Confirmation Card (C3) */}
      {message.pendingAction && (
        <div className="p-2 rounded border border-primary bg-white shadow-sm" role="region" aria-label="Xác nhận thao tác lịch hẹn">
          <div className="small fw-bold text-primary mb-1">
            {message.pendingAction.type === 'RESCHEDULE' ? '🔄 Xác nhận đổi lịch khám' : '⚠️ Xác nhận hủy lịch khám'}
          </div>
          {message.pendingAction.preview?.appointmentNo && (
            <div className="small mb-1">
              Mã lịch: <strong>#{message.pendingAction.preview.appointmentNo}</strong>
              {message.pendingAction.type === 'RESCHEDULE' && (
                <div>
                  Từ: {message.pendingAction.preview.fromDate} {message.pendingAction.preview.fromTime} → Sang:{' '}
                  <strong>
                    {message.pendingAction.preview.toDate} ({message.pendingAction.preview.toTime})
                  </strong>
                </div>
              )}
            </div>
          )}
          {(message.pendingAction.warnings || []).map((w, i) => (
            <div key={i} className="small text-warning-emphasis bg-warning-subtle px-2 py-1 rounded mb-2">
              {w}
            </div>
          ))}
          {message.pendingAction.status === 'PENDING' ? (
            <div className="d-flex gap-2">
              <button
                type="button"
                className={`btn btn-sm ${message.pendingAction.type === 'CANCEL' ? 'btn-danger' : 'btn-primary'}`}
                disabled={busyActionId === message.pendingAction.pendingActionId}
                onClick={handleConfirmPending}
              >
                {busyActionId === message.pendingAction.pendingActionId
                  ? 'Đang xử lý...'
                  : message.pendingAction.type === 'RESCHEDULE'
                  ? 'Xác nhận đổi lịch'
                  : 'Xác nhận hủy lịch'}
              </button>
              <button
                type="button"
                className="btn btn-outline-secondary btn-sm"
                disabled={busyActionId === message.pendingAction.pendingActionId}
                onClick={handleDismissPending}
              >
                Giữ nguyên
              </button>
            </div>
          ) : (
            <span className="badge text-bg-secondary">
              {message.pendingAction.status === 'EXECUTED' ? 'Đã xác nhận thực hiện' : 'Đã giữ nguyên lịch cũ'}
            </span>
          )}
        </div>
      )}

      {/* Receptionist Handoff Status Card (C7) */}
      {message.handoffTicket && (
        <div className="p-2 rounded border bg-white shadow-sm" role="region" aria-label="Phiếu chuyển lễ tân">
          <div className="d-flex justify-content-between align-items-center mb-1">
            <span className="small fw-bold text-dark">🎫 Phiếu hỗ trợ Lễ tân</span>
            <span className={`badge ${message.handoffTicket.urgency === 'emergency' ? 'text-bg-danger' : 'text-bg-info'}`}>
              {message.handoffTicket.code} • {message.handoffTicket.status}
            </span>
          </div>
          {!contactSaved ? (
            <form onSubmit={handleSaveContact} className="mt-1">
              <div className="small text-muted mb-1">Để lại SĐT (tùy chọn) nếu bạn muốn lễ tân gọi lại:</div>
              <div className="input-group input-group-sm">
                <input
                  type="tel"
                  className="form-control"
                  placeholder="Số điện thoại (vd: 0912345678)"
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  aria-label="Số điện thoại liên hệ lại"
                />
                <button
                  type="submit"
                  className="btn btn-outline-primary"
                  disabled={!contactPhone.trim() || busyActionId === message.handoffTicket.code}
                >
                  Gửi SĐT
                </button>
              </div>
              {contactError && <div className="small text-danger mt-1">{contactError}</div>}
            </form>
          ) : (
            <div className="small text-success fw-medium">✓ Đã lưu số điện thoại để lễ tân liên hệ lại.</div>
          )}
        </div>
      )}

      {/* Quick Replies */}
      {message.quickReplies && message.quickReplies.length > 0 && (
        <div className="d-flex flex-wrap gap-1">
          {message.quickReplies.map((qr: QuickReplyItem, idx: number) => (
            <button
              key={idx}
              type="button"
              className="btn btn-outline-secondary btn-sm py-0 px-2"
              style={{ fontSize: '12px' }}
              onClick={() => {
                if (qr.type === 'LOGIN') {
                  handleLoginRedirect();
                } else if (qr.type === 'NAVIGATE' && qr.value) {
                  navigate(qr.value);
                } else if (qr.query) {
                  onQuickReply(qr.query);
                } else {
                  onQuickReply(qr.label);
                }
              }}
            >
              {qr.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
