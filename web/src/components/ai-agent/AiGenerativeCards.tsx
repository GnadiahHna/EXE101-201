import { useEffect, useState } from 'react';
import { Badge, Button, Form, Row, Col, Spinner } from 'react-bootstrap';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Building2,
  Calendar,
  CalendarCheck,
  CalendarPlus,
  Car,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Clock,
  CreditCard,
  Download,
  FileText,
  Gift,
  Lock,
  MapPin,
  PartyPopper,
  Pencil,
  Phone,
  PhoneCall,
  QrCode,
  RefreshCw,
  Ruler,
  ShieldCheck,
  Stethoscope,
  Tag,
  Ticket,
  UserPlus,
  Users,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import {
  downloadAiMedicalReportPdf,
  resolveBackendAssetUrl,
  type AiConfirmItem,
  type AiSlotItem,
  type AiUiCard,
} from '../../api/aiAgent';
import {
  createPatientInfo,
  deletePatientInfo,
  updatePatientInfo,
  type CreatePatientInfoPayload,
  type PatientInfo,
} from '../../api/patient';
import { fetchMyVouchers, fetchPublicVouchers } from '../../api/voucher';
import type { Appointment } from '../../api/appointment';
import { normStatus } from '../appointment/AppointmentStatus';
import { getDoctorImagePathWithFallback } from '../../utils/doctorImage';

export type QrCheckinTarget = {
  appointment: Appointment;
  patientIndex: number;
  patientName: string;
  patientRelationship?: string;
  slotLabel: string;
};

interface AiGenerativeCardsProps {
  cards: AiUiCard[];
  disabled?: boolean;
  isLatestMessage?: boolean;
  onSendPrompt: (prompt: string, displayText?: string) => void;
  onResumeConfirm: (approved: boolean, confirmationId: string) => void;
  onOpenQrCheckin: (target: QrCheckinTarget) => void;
}

const STATUS_DISPLAY: Record<string, { label: string; bg: string }> = {
  PENDING_CONFIRMATION: { label: 'Chờ xác nhận', bg: 'warning' },
  PENDING_CONFIRM: { label: 'Chờ xác nhận', bg: 'warning' },
  PENDING_PAYMENT: { label: 'Chờ thanh toán', bg: 'info' },
  CONFIRMED: { label: 'Đã xác nhận', bg: 'success' },
  CHECKED_IN: { label: 'Đã check-in', bg: 'primary' },
  CHECK_IN: { label: 'Đã check-in', bg: 'primary' },
  IN_PROGRESS: { label: 'Đang khám', bg: 'primary' },
  COMPLETED: { label: 'Đã khám xong', bg: 'success' },
  CANCELLED: { label: 'Đã hủy', bg: 'danger' },
  EXPIRED: { label: 'Quá hạn', bg: 'secondary' },
  NO_SHOW: { label: 'Không đến khám', bg: 'dark' },
};

function formatVnd(amount?: number | null): string {
  if (amount === undefined || amount === null || Number.isNaN(Number(amount))) {
    return '200.000 VNĐ';
  }
  return `${Number(amount).toLocaleString('vi-VN')} VNĐ`;
}

function getVoucherDisplayMeta(type?: string | null, discountValue?: number | null) {
  const isServiceTicket = String(type || '').toUpperCase() === 'SERVICE_TICKET';
  const rawVal = Number(discountValue);
  const hasPositiveVal = Number.isFinite(rawVal) && rawVal > 0;

  let shortLabel = '';
  let detailLabel = isServiceTicket ? 'Vé dịch vụ ưu đãi' : 'Ưu đãi giảm giá';

  if (hasPositiveVal) {
    if (isServiceTicket) {
      const monetary = rawVal < 1000 ? rawVal * 1000 : rawVal;
      const formatted = `${Math.round(monetary).toLocaleString('vi-VN')}đ`;
      shortLabel = `-${formatted}`;
      detailLabel = `Trị giá ${formatted}`;
    } else {
      shortLabel = `-${rawVal}%`;
      detailLabel = `Giảm ${rawVal}%`;
    }
  }

  return {
    isServiceTicket,
    badgeLabel: isServiceTicket ? 'Vé dịch vụ' : 'Mã giảm giá',
    shortLabel,
    detailLabel,
  };
}

function formatDateVi(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(dateStr);
  if (!Number.isNaN(d.getTime())) return d.toLocaleDateString('vi-VN');
  return String(dateStr);
}

function formatDateTimeVi(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return String(dateStr);
  return d.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getClinicTodayString(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatClinicTime(iso?: string | null): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

function formatShortTime(value?: string | null): string {
  if (!value) return '—';
  return value.length > 5 ? value.slice(0, 5) : value;
}

function formatGenderVi(value?: string | null): string {
  const upper = String(value || '').toUpperCase();
  if (upper === 'MALE') return 'Nam';
  if (upper === 'FEMALE') return 'Nữ';
  if (upper === 'OTHER') return 'Khác';
  return '—';
}

function normalizeGenderSelect(value?: string | null): string {
  const upper = String(value || '').toUpperCase();
  if (upper === 'MALE') return 'Male';
  if (upper === 'FEMALE') return 'Female';
  return 'Other';
}

function parseMedicalList(raw: string): string[] {
  return raw
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function DoctorAvatar({ avatarUrl, fullName }: { avatarUrl?: string | null; fullName: string }) {
  const [failed, setFailed] = useState(false);
  const resolvedSrc = resolveBackendAssetUrl(avatarUrl) || getDoctorImagePathWithFallback(fullName);

  if (!resolvedSrc || failed) {
    const initial = fullName?.trim().split(/\s+/).slice(-1)[0]?.[0]?.toUpperCase() || 'BS';
    return <div className="ai-doctor-avatar">{initial}</div>;
  }

  return (
    <img
      src={resolvedSrc}
      alt={fullName}
      className="ai-doctor-avatar"
      onError={() => setFailed(true)}
    />
  );
}

function InlinePatientProfileForm({
  title,
  submitLabel,
  initialValues,
  disabled,
  onSubmitPayload,
  onCancel,
}: {
  title: string;
  submitLabel: string;
  initialValues?: {
    fullName?: string;
    phoneNumber?: string | null;
    dob?: string;
    gender?: string;
    relationship?: string;
    allergies?: string[];
    medicalHistory?: string[];
    heightCm?: number | null;
    weightKg?: number | null;
  };
  disabled?: boolean;
  onSubmitPayload: (payload: CreatePatientInfoPayload) => Promise<void>;
  onCancel?: () => void;
}) {
  const todayClinic = getClinicTodayString();
  const hasInitialMedical = Boolean(
    (initialValues?.allergies && initialValues.allergies.length > 0) ||
      (initialValues?.medicalHistory && initialValues.medicalHistory.length > 0) ||
      initialValues?.heightCm ||
      initialValues?.weightKg,
  );

  const [fullName, setFullName] = useState(initialValues?.fullName || '');
  const [phoneNumber, setPhoneNumber] = useState(initialValues?.phoneNumber || '');
  const [dob, setDob] = useState(initialValues?.dob || '');
  const [gender, setGender] = useState(normalizeGenderSelect(initialValues?.gender));
  const [relationship, setRelationship] = useState(initialValues?.relationship || 'Bản thân');
  const [showMedical, setShowMedical] = useState(hasInitialMedical);
  const [allergiesText, setAllergiesText] = useState(
    initialValues?.allergies?.join(', ') || '',
  );
  const [medicalHistoryText, setMedicalHistoryText] = useState(
    initialValues?.medicalHistory?.join(', ') || '',
  );
  const [heightCm, setHeightCm] = useState(
    initialValues?.heightCm != null ? String(initialValues.heightCm) : '',
  );
  const [weightKg, setWeightKg] = useState(
    initialValues?.weightKg != null ? String(initialValues.weightKg) : '',
  );
  const [saving, setSaving] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fullName.trim()) {
      setFormErr('Vui lòng nhập họ và tên người khám.');
      return;
    }
    if (dob && dob > todayClinic) {
      setFormErr('Ngày sinh không được lớn hơn ngày hiện tại.');
      return;
    }

    const parsedHeight = heightCm.trim() ? Number(heightCm) : null;
    const parsedWeight = weightKg.trim() ? Number(weightKg) : null;
    if (parsedHeight !== null && (!Number.isFinite(parsedHeight) || parsedHeight < 30 || parsedHeight > 250)) {
      setFormErr('Chiều cao phải nằm trong khoảng 30 – 250 cm.');
      return;
    }
    if (parsedWeight !== null && (!Number.isFinite(parsedWeight) || parsedWeight < 1 || parsedWeight > 300)) {
      setFormErr('Cân nặng phải nằm trong khoảng 1 – 300 kg.');
      return;
    }

    setSaving(true);
    setFormErr(null);
    try {
      await onSubmitPayload({
        fullName: fullName.trim(),
        phoneNumber: phoneNumber.trim() || undefined,
        dob: dob || undefined,
        gender,
        relationship: relationship.trim() || 'Bản thân',
        allergies: parseMedicalList(allergiesText),
        medicalHistory: parseMedicalList(medicalHistoryText),
        heightCm: parsedHeight,
        weightKg: parsedWeight,
      });
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      setFormErr(status === 400 || status === 422
        ? 'Vui lòng kiểm tra họ tên, ngày sinh và số điện thoại của người khám.'
        : 'Chưa thể lưu hồ sơ. Vui lòng thử lại sau.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Form onSubmit={handleSubmit} className="p-3 rounded border bg-white mt-2">
      <div className="d-flex justify-content-between align-items-center mb-2">
        <div className="fw-semibold small">{title}</div>
        {onCancel && (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="p-0 text-muted text-decoration-none"
            disabled={saving}
            onClick={onCancel}
          >
            Đóng
          </Button>
        )}
      </div>

      {formErr && <div className="small text-danger mb-2">{formErr}</div>}

      <Row className="g-2">
        <Col sm={6}>
          <Form.Label className="small fw-semibold mb-1">Họ và tên *</Form.Label>
          <Form.Control
            size="sm"
            placeholder="Ví dụ: Nguyễn Văn A"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            required
          />
        </Col>
        <Col sm={6}>
          <Form.Label className="small fw-semibold mb-1">Số điện thoại</Form.Label>
          <Form.Control
            size="sm"
            type="tel"
            placeholder="0901234567 (10 số)"
            value={phoneNumber}
            onChange={(e) => setPhoneNumber(e.target.value)}
          />
        </Col>
        <Col sm={4}>
          <Form.Label className="small fw-semibold mb-1">Ngày sinh</Form.Label>
          <Form.Control
            size="sm"
            type="date"
            max={todayClinic}
            value={dob}
            onChange={(e) => setDob(e.target.value)}
          />
        </Col>
        <Col sm={4}>
          <Form.Label className="small fw-semibold mb-1">Giới tính</Form.Label>
          <Form.Select
            size="sm"
            value={gender}
            onChange={(e) => setGender(e.target.value)}
          >
            <option value="Male">Nam</option>
            <option value="Female">Nữ</option>
            <option value="Other">Khác</option>
          </Form.Select>
        </Col>
        <Col sm={4}>
          <Form.Label className="small fw-semibold mb-1">Mối quan hệ</Form.Label>
          <Form.Control
            size="sm"
            placeholder="Bản thân, Con, Mẹ..."
            value={relationship}
            onChange={(e) => setRelationship(e.target.value)}
          />
        </Col>
      </Row>

      <div className="mt-2 pt-2 border-top">
        <button
          type="button"
          className="btn btn-link btn-sm p-0 text-decoration-none fw-semibold d-inline-flex align-items-center gap-1"
          onClick={() => setShowMedical((v) => !v)}
        >
          {showMedical ? (
            <ChevronDown size={15} aria-hidden="true" />
          ) : (
            <ChevronRight size={15} aria-hidden="true" />
          )}
          <ClipboardList size={14} aria-hidden="true" />
          <span>Thông tin y tế (Dị ứng, bệnh nền, chiều cao/cân nặng — tùy chọn)</span>
        </button>

        {showMedical && (
          <Row className="g-2 mt-1">
            <Col sm={12}>
              <Form.Label className="small fw-semibold text-danger mb-1 d-inline-flex align-items-center gap-1">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>Dị ứng thuốc / Thực phẩm</span>
              </Form.Label>
              <Form.Control
                size="sm"
                placeholder="Cách nhau bằng dấu phẩy, VD: Penicillin, Aspirin, hải sản"
                value={allergiesText}
                onChange={(e) => setAllergiesText(e.target.value)}
              />
              <Form.Text className="text-muted">
                Bác sĩ sẽ nhận cảnh báo an toàn kê đơn tự động từ danh sách này.
              </Form.Text>
            </Col>
            <Col sm={12}>
              <Form.Label className="small fw-semibold mb-1">Tiền sử bệnh lý nền</Form.Label>
              <Form.Control
                size="sm"
                placeholder="VD: Tăng huyết áp, tiểu đường, hen suyễn"
                value={medicalHistoryText}
                onChange={(e) => setMedicalHistoryText(e.target.value)}
              />
            </Col>
            <Col sm={6}>
              <Form.Label className="small fw-semibold mb-1">Chiều cao (cm)</Form.Label>
              <Form.Control
                size="sm"
                type="number"
                min={30}
                max={250}
                placeholder="165"
                value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)}
              />
            </Col>
            <Col sm={6}>
              <Form.Label className="small fw-semibold mb-1">Cân nặng (kg)</Form.Label>
              <Form.Control
                size="sm"
                type="number"
                min={1}
                max={300}
                placeholder="60"
                value={weightKg}
                onChange={(e) => setWeightKg(e.target.value)}
              />
            </Col>
          </Row>
        )}
      </div>

      <div className="mt-3 d-flex justify-content-end gap-2">
        {onCancel && (
          <Button type="button" size="sm" variant="outline-secondary" disabled={saving} onClick={onCancel}>
            Hủy
          </Button>
        )}
        <Button type="submit" size="sm" variant="primary" disabled={saving || disabled}>
          {saving ? 'Đang lưu...' : submitLabel}
        </Button>
      </div>
    </Form>
  );
}

function PdfReportDownloadCard({
  card,
  onRegenerate,
}: {
  card: Extract<AiUiCard, { type: 'PDF_REPORT_CARD' }>;
  onRegenerate: () => void;
}) {
  const [secondsLeft, setSecondsLeft] = useState<number>(() => {
    const diff = Math.floor((new Date(card.expiresAt).getTime() - Date.now()) / 1000);
    return Math.max(0, diff);
  });
  const [downloading, setDownloading] = useState(false);
  const [consumed, setConsumed] = useState(false);
  const [dlError, setDlError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const diff = Math.floor((new Date(card.expiresAt).getTime() - Date.now()) / 1000);
      setSecondsLeft(Math.max(0, diff));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [card.expiresAt]);

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, '0');
  const secs = String(secondsLeft % 60).padStart(2, '0');
  const hasToken = Boolean(card.downloadToken);
  const isExpired = !hasToken || secondsLeft <= 0;

  const handleDownload = async () => {
    if (!card.downloadToken) return;
    setDownloading(true);
    setDlError(null);
    try {
      await downloadAiMedicalReportPdf(card.downloadToken);
      setConsumed(true);
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      setDlError(status === 404
        ? 'Liên kết đã hết hạn hoặc đã được sử dụng. Vui lòng yêu cầu Trợ lý AI tạo báo cáo mới.'
        : 'Chưa thể tải báo cáo. Vui lòng kiểm tra kết nối và đăng nhập lại nếu cần.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="ai-gen-card">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-3">
        <div>
          <div className="d-flex flex-wrap align-items-center gap-2 mb-1">
            <span className="ai-card-title">
              <FileText size={16} className="text-primary" aria-hidden="true" />
              <span>Báo cáo Lịch sử Khám &amp; Đơn thuốc (PDF)</span>
            </span>
            <Badge bg="info" text="dark">
              Zero-AI Data
            </Badge>
          </div>
          <div className="small text-muted tabular-nums">
            Số lần khám hoàn tất: <strong>{card.visitCount}</strong>
            {card.profileName ? ` • Hồ sơ: ${card.profileName}` : ''}
            {card.fromDate || card.toDate
              ? ` • Khoảng ngày: ${formatDateVi(card.fromDate)} → ${formatDateVi(card.toDate)}`
              : ''}
          </div>
          <div className="small mt-1">
            {consumed ? (
              <span className="text-success fw-semibold d-inline-flex align-items-center gap-1">
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>Đã tải xuống thành công (token dùng 1 lần đã được hủy an toàn).</span>
              </span>
            ) : !hasToken ? (
              <span className="text-muted">
                Liên kết tải 1 lần không được lưu trong lịch sử để bảo mật. Vui lòng tạo liên kết mới.
              </span>
            ) : isExpired ? (
              <span className="text-danger">Liên kết bảo mật 5 phút đã hết hạn.</span>
            ) : (
              <span className="text-muted">
                Liên kết dùng 1 lần, tự hủy sau:{' '}
                <strong className="text-primary tabular-nums">
                  {mins}:{secs}
                </strong>
              </span>
            )}
          </div>
          {dlError && <div className="small text-danger mt-1">{dlError}</div>}
        </div>

        <div>
          {consumed || isExpired ? (
            <Button variant="outline-primary" size="sm" onClick={onRegenerate}>
              <RefreshCw size={14} aria-hidden="true" />
              <span>Tạo liên kết tải mới</span>
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              className="fw-semibold px-3 py-2"
              onClick={handleDownload}
              disabled={downloading}
            >
              {downloading ? (
                <>
                  <Spinner animation="border" size="sm" className="me-1" /> Đang tải...
                </>
              ) : (
                <>
                  <Download size={15} aria-hidden="true" />
                  <span>Tải xuống Báo cáo PDF</span>
                </>
              )}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

function PatientProfilesCard({
  card,
  disabled,
  onSendPrompt,
}: {
  card: Extract<AiUiCard, { type: 'PATIENT_PROFILES' }>;
  disabled?: boolean;
  onSendPrompt: (prompt: string, displayText?: string) => void;
}) {
  const [profiles, setProfiles] = useState<PatientInfo[]>(card.profiles || []);
  const [showCreateForm, setShowCreateForm] = useState(card.profiles.length === 0);
  const [editingProfile, setEditingProfile] = useState<PatientInfo | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [actionNotice, setActionNotice] = useState<{ type: 'success' | 'danger'; text: string } | null>(null);

  const handleQuickCreate = async (payload: CreatePatientInfoPayload) => {
    const created = await createPatientInfo(payload);
    setProfiles((prev) => [...prev, created]);
    setShowCreateForm(false);
    setActionNotice({ type: 'success', text: `Đã tạo hồ sơ "${created.fullName}".` });
    onSendPrompt(
      `Tôi vừa tạo xong hồ sơ bệnh nhân (profileId=${created.id}), hãy dùng hồ sơ này để tiếp tục.`,
      `Tôi vừa tạo xong hồ sơ bệnh nhân "${created.fullName}", hãy dùng hồ sơ này để tiếp tục.`,
    );
  };

  const handleUpdateProfile = async (payload: CreatePatientInfoPayload) => {
    if (!editingProfile) return;
    const updated = await updatePatientInfo(editingProfile.id, payload);
    setProfiles((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
    setEditingProfile(null);
    setActionNotice({ type: 'success', text: `Đã cập nhật hồ sơ "${updated.fullName}".` });
  };

  const handleDeleteProfile = async (profile: PatientInfo) => {
    setDeletingId(profile.id);
    setActionNotice(null);
    try {
      await deletePatientInfo(profile.id);
      setProfiles((prev) => prev.filter((p) => p.id !== profile.id));
      setConfirmDeleteId(null);
      if (editingProfile?.id === profile.id) {
        setEditingProfile(null);
      }
      setActionNotice({ type: 'success', text: `Đã xóa hồ sơ "${profile.fullName}".` });
    } catch {
      setActionNotice({
        type: 'danger',
        text: 'Chưa thể xóa hồ sơ này. Vui lòng tải lại danh sách hồ sơ và thử lại.',
      });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="ai-gen-card">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
        <div className="ai-card-title small">
          <Users size={15} className="text-primary" aria-hidden="true" />
          <span>Hồ sơ bệnh nhân của bạn ({profiles.length})</span>
        </div>
        <Button
          variant="outline-primary"
          size="sm"
          onClick={() => {
            setEditingProfile(null);
            setShowCreateForm((v) => !v);
          }}
          disabled={disabled}
        >
          {showCreateForm ? (
            'Đóng form'
          ) : (
            <>
              <UserPlus size={14} aria-hidden="true" />
              <span>Thêm hồ sơ mới</span>
            </>
          )}
        </Button>
      </div>

      {actionNotice && (
        <div
          className={`small mb-2 px-2 py-1 rounded ${
            actionNotice.type === 'success'
              ? 'bg-success-subtle text-success'
              : 'bg-danger-subtle text-danger'
          }`}
        >
          {actionNotice.text}
        </div>
      )}

      {profiles.length > 0 && (
        <div className="d-flex flex-column gap-2 mb-2">
          {profiles.map((p) => {
            const isDeleting = deletingId === p.id;
            const isConfirmingDelete = confirmDeleteId === p.id;
            return (
              <div
                key={p.id}
                className="p-2 rounded border bg-light d-flex flex-column gap-2"
              >
                <div className="d-flex flex-wrap justify-content-between align-items-start gap-2">
                  <div className="small">
                    <div className="fw-semibold">
                      {p.fullName}{' '}
                      <Badge bg="secondary" className="ms-1">
                        {p.relationship || 'Bản thân'}
                      </Badge>
                    </div>
                    <div className="text-muted tabular-nums">
                      Mã hồ sơ: #{p.id} • Giới tính: {formatGenderVi(p.gender)} • Ngày sinh:{' '}
                      {formatDateVi(p.dob)} • SĐT: {p.phoneNumber || '—'}
                    </div>
                    {((p.allergies && p.allergies.length > 0) ||
                      (p.medicalHistory && p.medicalHistory.length > 0) ||
                      p.heightCm ||
                      p.weightKg) && (
                      <div className="mt-1 d-flex flex-wrap gap-2">
                        {p.allergies && p.allergies.length > 0 && (
                          <span className="text-danger fw-semibold d-inline-flex align-items-center gap-1">
                            <AlertTriangle size={13} aria-hidden="true" />
                            <span>Dị ứng: {p.allergies.join(', ')}</span>
                          </span>
                        )}
                        {p.medicalHistory && p.medicalHistory.length > 0 && (
                          <span className="text-muted d-inline-flex align-items-center gap-1">
                            <Stethoscope size={13} aria-hidden="true" />
                            <span>Bệnh nền: {p.medicalHistory.join(', ')}</span>
                          </span>
                        )}
                        {(p.heightCm || p.weightKg) && (
                          <span className="text-muted d-inline-flex align-items-center gap-1 tabular-nums">
                            <Ruler size={13} aria-hidden="true" />
                            <span>
                              {p.heightCm ? `${p.heightCm} cm` : '—'} /{' '}
                              {p.weightKg ? `${p.weightKg} kg` : '—'}
                            </span>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="d-flex flex-wrap gap-1">
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={disabled || isDeleting}
                      onClick={() =>
                        onSendPrompt(
                          `Chọn hồ sơ bệnh nhân (profileId=${p.id}) để thực hiện.`,
                          `Chọn hồ sơ bệnh nhân "${p.fullName}" để thực hiện.`,
                        )
                      }
                    >
                      Chọn hồ sơ
                    </Button>
                    <Button
                      variant="outline-secondary"
                      size="sm"
                      disabled={disabled || isDeleting}
                      onClick={() => {
                        setShowCreateForm(false);
                        setConfirmDeleteId(null);
                        setEditingProfile(p);
                      }}
                    >
                      <Pencil size={13} aria-hidden="true" />
                      <span>Sửa</span>
                    </Button>
                    <Button
                      variant="outline-danger"
                      size="sm"
                      disabled={disabled || isDeleting}
                      onClick={() => setConfirmDeleteId(isConfirmingDelete ? null : p.id)}
                    >
                      Xóa
                    </Button>
                  </div>
                </div>

                {isConfirmingDelete && (
                  <div className="p-2 rounded bg-white border border-danger-subtle d-flex flex-wrap justify-content-between align-items-center gap-2 small">
                    <span className="text-danger fw-semibold">
                      Xác nhận xóa hồ sơ &ldquo;{p.fullName}&rdquo;?
                    </span>
                    <div className="d-flex gap-1">
                      <Button
                        variant="outline-secondary"
                        size="sm"
                        disabled={isDeleting}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        Hủy
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        disabled={isDeleting}
                        onClick={() => void handleDeleteProfile(p)}
                      >
                        {isDeleting ? 'Đang xóa...' : 'Xác nhận xóa'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editingProfile && (
        <InlinePatientProfileForm
          key={`edit-${editingProfile.id}`}
          title={`Cập nhật hồ sơ: ${editingProfile.fullName}`}
          submitLabel="Lưu thay đổi"
          initialValues={editingProfile}
          disabled={disabled}
          onSubmitPayload={handleUpdateProfile}
          onCancel={() => setEditingProfile(null)}
        />
      )}

      {showCreateForm && !editingProfile && (
        <InlinePatientProfileForm
          key="create-profile"
          title="Điền hồ sơ người khám mới"
          submitLabel="Lưu & Dùng hồ sơ này"
          initialValues={{
            fullName: card.accountOwnerHint?.fullName || '',
            phoneNumber: card.accountOwnerHint?.phoneNumber || '',
            gender: card.accountOwnerHint?.gender || 'Other',
            relationship: profiles.length === 0 ? 'Bản thân' : '',
          }}
          disabled={disabled}
          onSubmitPayload={handleQuickCreate}
          onCancel={profiles.length > 0 ? () => setShowCreateForm(false) : undefined}
        />
      )}
    </div>
  );
}

function renderConfirmSummaryDetails(item: AiConfirmItem) {
  const s = item.summary || {};
  if (item.actionType === 'CREATE_APPOINTMENT') {
    const patients = Array.isArray(s.patients) ? (s.patients as string[]).join(', ') : '—';
    return (
      <Row className="g-2 small">
        <Col sm={6}>
          <span className="text-muted">Chuyên khoa:</span>{' '}
          <strong>{String(s.specialtyName || '—')}</strong>
        </Col>
        <Col sm={6}>
          <span className="text-muted">Bác sĩ:</span>{' '}
          <strong>{String(s.doctorName || '—')}</strong>
        </Col>
        <Col sm={6}>
          <span className="text-muted">Ngày &amp; Giờ:</span>{' '}
          <strong>
            {formatDateVi(String(s.date || ''))} • {String(s.time || '—')}
          </strong>
        </Col>
        <Col sm={6}>
          <span className="text-muted">Người khám:</span> <strong>{patients}</strong>
        </Col>
        <Col sm={6}>
          <span className="text-muted">Hình thức:</span>{' '}
          <strong>{s.appointmentType === 'ONLINE' ? 'Dịch vụ đã ngừng' : 'Tại phòng khám'}</strong>
        </Col>
        <Col sm={6}>
          <span className="text-muted">Chi phí dự kiến:</span>{' '}
          {Number(s.discountAmount || 0) > 0 ? (
            <>
              <span className="text-muted text-decoration-line-through me-1">
                {formatVnd(Number(s.originalFee || 200000))}
              </span>
              <strong className="text-primary">
                {formatVnd(Number(s.finalFee ?? s.estimatedFee ?? 0))}
              </strong>
                  {Boolean(s.voucherCode) && <OfferBreakdown summary={s} />}
            </>
          ) : (
            <>
              <strong className="text-primary">{formatVnd(Number(s.estimatedFee || 200000))}</strong>
                  {Boolean(s.voucherCode) && <OfferBreakdown summary={s} />}
            </>
          )}
        </Col>
        {Boolean(s.symptoms) && (
          <Col sm={12}>
            <span className="text-muted">Triệu chứng / Lý do:</span> {String(s.symptoms)}
          </Col>
        )}
      </Row>
    );
  }

  if (item.actionType === 'CANCEL_APPOINTMENT') {
    return (
      <div className="small">
        <div>
          Mã lịch hủy: <strong>{String(s.appointmentNo || '—')}</strong> • Bác sĩ:{' '}
          <strong>{String(s.doctorName || '—')}</strong>
        </div>
        <div>
          Thời gian: <strong>{formatDateVi(String(s.date || ''))}</strong> lúc{' '}
          <strong>{String(s.time || '—')}</strong>
        </div>
        <div>Lý do: {String(s.reason || '—')}</div>
      </div>
    );
  }

  if (item.actionType === 'RESCHEDULE_APPOINTMENT') {
    return (
      <div className="small">
        <div>
          Mã lịch đổi: <strong>{String(s.appointmentNo || '—')}</strong>
        </div>
        <div>
          Lịch cũ: {formatDateVi(String(s.oldDate || ''))} ({String(s.oldTime || '—')}) → Lịch mới:{' '}
          <strong className="text-primary">
            {formatDateVi(String(s.newDate || ''))} ({String(s.newTime || '—')})
          </strong>
        </div>
      </div>
    );
  }

  if (item.actionType === 'CREATE_PATIENT_PROFILE') {
    return (
      <div className="small">
        Họ tên: <strong>{String(s.fullName || '—')}</strong> • SĐT:{' '}
        <strong>{String(s.phoneNumber || '—')}</strong> • Ngày sinh:{' '}
        <strong>{formatDateVi(String(s.dob || ''))}</strong> • Quan hệ:{' '}
        <strong>{String(s.relationship || 'Bản thân')}</strong>
      </div>
    );
  }

  if (item.actionType === 'APPLY_VOUCHER') {
    return (
      <Row className="g-2 small">
        <Col sm={6}>
          <span className="text-muted">Mã lịch hẹn:</span>{' '}
          <strong>#{String(s.appointmentNo || s.appointmentId || '—')}</strong>
        </Col>
        <Col sm={6}>
          <span className="text-muted">Bác sĩ:</span>{' '}
          <strong>{String(s.doctorName || '—')}</strong>
        </Col>
        <Col sm={6}>
          <span className="text-muted">Ngày &amp; Giờ:</span>{' '}
          <strong>
            {formatDateVi(String(s.date || ''))} • {String(s.time || '—')}
          </strong>
        </Col>
        <Col sm={6}>
          <span className="text-muted">Chuyên khoa:</span>{' '}
          <strong>{String(s.specialtyName || '—')}</strong>
        </Col>
        <Col sm={12}>
          <span className="text-muted">Mã ưu đãi:</span>{' '}
              <OfferBreakdown summary={s} />
        </Col>
        <Col sm={12}>
          <span className="text-muted">Chi phí sau giảm:</span>{' '}
          {Number(s.discountAmount || 0) > 0 ? (
            <>
              <span className="text-muted text-decoration-line-through me-1">
                {formatVnd(Number(s.originalFee || 200000))}
              </span>
              <strong className="text-primary">
                {formatVnd(Number(s.finalFee ?? s.originalFee ?? 0))}
              </strong>
              <span className="text-success fw-semibold ms-2">
                (Tiết kiệm {formatVnd(Number(s.discountAmount))})
              </span>
            </>
          ) : (
            <strong className="text-primary">
              {formatVnd(Number(s.originalFee || 200000))}
            </strong>
          )}
        </Col>
      </Row>
    );
  }

  return (
    <div className="small">
      Sự kiện: <strong>{String(s.eventTitle || '—')}</strong> • Địa điểm:{' '}
      {String(s.location || '—')}
    </div>
  );
}

type QuickVoucherOption = {
  code: string;
  name: string;
  discountLabel: string;
  isServiceTicket: boolean;
  isOwned: boolean;
};

type VoucherSelection = { DISCOUNT: string; SERVICE_TICKET: string };
const emptyOffers: VoucherSelection = { DISCOUNT: '', SERVICE_TICKET: '' };
const offerKinds = ['DISCOUNT', 'SERVICE_TICKET'] as const;
const offerLabels = { DISCOUNT: 'Mã giảm giá', SERVICE_TICKET: 'Vé dịch vụ' };

function selectedCodes(selection: VoucherSelection) {
  return offerKinds.map((kind) => selection[kind].trim().toUpperCase()).filter(Boolean);
}

function offerCodes(appt: Appointment) {
  return appt.appliedVouchers?.map((v) => v.code).join(' + ') || appt.voucherCode || '';
}

function OfferBreakdown({ summary }: { summary: Record<string, unknown> }) {
  const items = summary.appliedVouchers as Appointment['appliedVouchers'];
  if (!items?.length) return <Badge bg="success">{String(summary.voucherCode || '—')}</Badge>;
  return (
    <div className="d-flex flex-wrap gap-1 mt-1">
      {items.map((v) => (
        <Badge key={v.type} bg="success" className="text-wrap">
          {offerLabels[v.type]} {v.code} (−{formatVnd(v.discountAmount)})
        </Badge>
      ))}
    </div>
  );
}

function VoucherPicker({ selection, onChange, disabled, applied }: {
  selection: VoucherSelection;
  onChange: (value: VoucherSelection) => void;
  disabled?: boolean;
  applied?: Appointment['appliedVouchers'];
}) {
  const [availableVouchers, setAvailableVouchers] = useState<QuickVoucherOption[]>([]);

  useEffect(() => {
    let alive = true;
    Promise.allSettled([fetchMyVouchers(), fetchPublicVouchers()]).then(([myRes, pubRes]) => {
      if (!alive) return;
      const seen = new Set<string>();
      const list: QuickVoucherOption[] = [];

      if (myRes.status === 'fulfilled') {
        for (const uv of myRes.value) {
          const code = String(uv.voucherCode || '').trim().toUpperCase();
          if (!code || seen.has(code)) continue;
          seen.add(code);
          if (uv.used || (uv.expiryDate && new Date(uv.expiryDate).getTime() <= Date.now())) continue;
          const meta = getVoucherDisplayMeta(uv.type, uv.discountValue);
          list.push({
            code,
            name: `${meta.badgeLabel}: ${uv.voucherName || 'Ưu đãi'}`,
            discountLabel: meta.shortLabel,
            isServiceTicket: meta.isServiceTicket,
            isOwned: true,
          });
        }
      }

      if (pubRes.status === 'fulfilled') {
        for (const pv of pubRes.value) {
          if (!pv.enable || (pv.expiryDate && new Date(pv.expiryDate).getTime() <= Date.now())) continue;
          const code = String(pv.code || '').trim().toUpperCase();
          if (!code || seen.has(code)) continue;
          seen.add(code);
          const meta = getVoucherDisplayMeta(pv.type, pv.discountValue);
          list.push({
            code,
            name: `${meta.badgeLabel}: ${pv.name || 'Ưu đãi'}`,
            discountLabel: meta.shortLabel,
            isServiceTicket: meta.isServiceTicket,
            isOwned: false,
          });
        }
      }

      setAvailableVouchers(list);
    });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="mb-2">
      <div className="small text-muted mb-2">Tối đa 1 mã giảm giá và 1 vé dịch vụ. Giảm theo % trước, sau đó trừ giá trị vé.</div>
      {offerKinds.map((kind) => {
        const existing = applied?.find((v) => v.type === kind);
        if (existing) return <div className="small mb-2" key={kind}>{offerLabels[kind]} đã dùng <strong>{existing.code}</strong></div>;
        const update = (value: string) => onChange({ ...selection, [kind]: value.toUpperCase() });
        const choices = availableVouchers.filter((v) => v.isServiceTicket === (kind === 'SERVICE_TICKET'));
        return (
          <div className="mb-2" key={kind}>
            <div className="small fw-semibold mb-1">{offerLabels[kind]}</div>
            <div className="d-flex flex-wrap align-items-center gap-2">
              <Form.Control size="sm" style={{ maxWidth: 220 }} maxLength={50} disabled={disabled}
                aria-label={offerLabels[kind]} placeholder={kind === 'DISCOUNT' ? 'Nhập mã giảm giá' : 'Nhập mã vé dịch vụ'}
                value={selection[kind]} onChange={(e) => update(e.target.value)} />
              {choices.slice(0, 8).map((v) => {
                const active = selection[kind].trim() === v.code;
                return (
                  <button key={v.code} type="button" title={v.name} aria-pressed={active}
                    className={`ai-voucher-chip ${active ? 'is-selected' : ''}`}
                    disabled={disabled} onClick={() => update(active ? '' : v.code)}>
                    {v.isServiceTicket ? <Ticket size={13} aria-hidden="true" /> : <Tag size={13} aria-hidden="true" />}
                    <span>{v.code} {v.discountLabel}{v.isOwned ? ' • Ví' : ''}</span>
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ApplyOffers({ appointment, disabled, onSendPrompt }: {
  appointment: Appointment;
  disabled?: boolean;
  onSendPrompt: (prompt: string, displayText?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState(emptyOffers);
  const codes = selectedCodes(selection);
  return (
    <>
      <Button variant="outline-success" size="sm" disabled={disabled} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Ticket size={14} aria-hidden="true" /> {open ? 'Đóng' : appointment.voucherCode ? 'Thêm ưu đãi' : 'Áp mã'}
      </Button>
      {open && (
        <div className="w-100 border rounded p-2 bg-white">
          <VoucherPicker selection={selection} onChange={setSelection} applied={appointment.appliedVouchers} disabled={disabled} />
          <Button size="sm" disabled={disabled || !codes.length} onClick={() => {
            setOpen(false);
            onSendPrompt(
              `Áp ưu đãi cho lịch hẹn (appointmentId=${appointment.id}) (voucherCodes=${JSON.stringify(codes)})`,
              `Áp ${codes.join(' + ')} cho lịch hẹn #${appointment.appointmentNo || appointment.id}`,
            );
          }}>Xem trước ưu đãi</Button>
        </div>
      )}
    </>
  );
}


function CombinedBookingPickerCard({
  profileCard,
  slotCard,
  disabled,
  onSendPrompt,
}: {
  profileCard: Extract<AiUiCard, { type: 'PATIENT_PROFILES' }>;
  slotCard: Extract<AiUiCard, { type: 'SLOT_LIST' }>;
  disabled?: boolean;
  onSendPrompt: (prompt: string, displayText?: string) => void;
}) {
  const MAX_SELECTABLE_PROFILES = 4;
  const initialProfiles = profileCard.profiles || [];

  const [profiles, setProfiles] = useState<PatientInfo[]>(initialProfiles);
  const [selectedProfileIds, setSelectedProfileIds] = useState<number[]>(() =>
    initialProfiles.length === 1 ? [initialProfiles[0].id] : [],
  );
  const [selectedSlot, setSelectedSlot] = useState<AiSlotItem | null>(null);
  const [selection, setSelection] = useState(emptyOffers);
  const [symptoms, setSymptoms] = useState('');
  const [submittedSummary, setSubmittedSummary] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(initialProfiles.length === 0);

  const isLocked = Boolean(disabled || submittedSummary);
  const selectedProfiles = profiles.filter((p) => selectedProfileIds.includes(p.id));
  const canProceed = !isLocked && selectedProfiles.length > 0 && selectedSlot !== null;

  const handleToggleProfile = (profile: PatientInfo) => {
    if (isLocked) return;
    setSelectedProfileIds((prev) => {
      if (prev.includes(profile.id)) {
        return prev.filter((id) => id !== profile.id);
      }
      if (prev.length >= MAX_SELECTABLE_PROFILES) {
        return prev;
      }
      return [...prev, profile.id];
    });
  };

  const handleSelectSlot = (slot: AiSlotItem) => {
    if (isLocked) return;
    setSelectedSlot(slot);
  };

  const handleQuickCreate = async (payload: CreatePatientInfoPayload) => {
    const created = await createPatientInfo(payload);
    setProfiles((prev) => [...prev, created]);
    setSelectedProfileIds((prev) =>
      prev.length < MAX_SELECTABLE_PROFILES ? [...prev, created.id] : prev,
    );
    setShowCreateForm(false);
  };

  const handleConfirmSelection = () => {
    if (!canProceed || !selectedSlot) return;
    const codes = selectedCodes(selection);
    const cleanVoucher = codes.join(' + ');
    const cleanSymptoms = symptoms.trim();
    const profileNames = selectedProfiles.map((p) => p.fullName).join(', ');
    const profileIdsCsv = selectedProfiles.map((p) => p.id).join(', ');

    const summaryText = `${profileNames} • ${formatDateVi(selectedSlot.date)} (${selectedSlot.startTime} - ${selectedSlot.endTime})${
      cleanVoucher ? ` • Mã: ${cleanVoucher}` : ''
    }`;
    setSubmittedSummary(summaryText);

    const voucherClause = cleanVoucher ? `, áp dụng mã voucher ${cleanVoucher}` : '';
    const symptomClause = cleanSymptoms ? `, triệu chứng/lý do khám: ${cleanSymptoms}` : '';
    const specClause = selectedSlot.specialtyId ? `, specialtyId=${selectedSlot.specialtyId}` : '';

    const selectedOffers = codes.length ? ` (voucherCodes=${JSON.stringify(codes)})` : '';
    const llmPrompt = `Đặt lịch khám cho hồ sơ (profileIds=[${profileIdsCsv}]) với ${selectedSlot.doctorName} ngày ${selectedSlot.date} khung giờ ${selectedSlot.startTime} - ${selectedSlot.endTime} (shiftId=${selectedSlot.shiftId}, slotId=${selectedSlot.slotId}${specClause})${symptomClause}${selectedOffers}`;
    const displayText = `Đặt lịch khám cho ${profileNames} với ${selectedSlot.doctorName} ngày ${formatDateVi(selectedSlot.date)} khung giờ ${selectedSlot.startTime} - ${selectedSlot.endTime}${voucherClause}${symptomClause}`;
    onSendPrompt(llmPrompt, displayText);
  };

  const uniqueDoctors = Array.from(new Set(slotCard.slots.map((s) => s.doctorName).filter(Boolean)));
  const singleDoctorName = uniqueDoctors.length === 1 ? uniqueDoctors[0] : null;

  return (
    <div className="ai-gen-card">
      {/* Header */}
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
        <div className="ai-card-title small text-primary">
          <CalendarCheck size={16} aria-hidden="true" />
          <span>Chọn hồ sơ, khung giờ &amp; ưu đãi rồi bấm Tiếp tục xác nhận</span>
        </div>
        {!submittedSummary && (
          <Button
            variant="outline-primary"
            size="sm"
            onClick={() => setShowCreateForm((v) => !v)}
            disabled={isLocked}
          >
            {showCreateForm ? (
              'Đóng form'
            ) : (
              <>
                <UserPlus size={14} aria-hidden="true" />
                <span>Thêm hồ sơ mới</span>
              </>
            )}
          </Button>
        )}
      </div>

      {/* Step 1: Patient Profiles (Multi-select up to 4) */}
      <div className="small fw-semibold mb-2 d-flex flex-wrap align-items-center gap-2">
        <span className="ai-step-badge" aria-hidden="true">1</span>
        <span>
          Chọn hồ sơ người khám ({profiles.length}){' '}
          <span className="text-muted fw-normal">(chọn tối đa {MAX_SELECTABLE_PROFILES} người)</span>
        </span>
        {selectedProfiles.length > 0 && (
          <Badge bg="primary" className="tabular-nums">
            Đã chọn {selectedProfiles.length}/{MAX_SELECTABLE_PROFILES}
          </Badge>
        )}
      </div>

      {profiles.length > 0 && (
        <div className="d-flex flex-column gap-2">
          {profiles.map((p) => {
            const isSelected = selectedProfileIds.includes(p.id);
            const atLimit = !isSelected && selectedProfileIds.length >= MAX_SELECTABLE_PROFILES;
            return (
              <button
                key={p.id}
                type="button"
                className={`ai-picker-option ${isSelected ? 'is-selected' : ''}`}
                disabled={isLocked || atLimit}
                onClick={() => handleToggleProfile(p)}
              >
                <div className="d-flex align-items-center gap-2 min-w-0">
                  <span className="ai-picker-checkbox" aria-hidden="true">
                    {isSelected ? <Check size={13} strokeWidth={3} /> : null}
                  </span>
                  <div className="small min-w-0">
                    <div className="fw-semibold">
                      {p.fullName}{' '}
                      <Badge bg="secondary" className="ms-1">
                        {p.relationship || 'Bản thân'}
                      </Badge>
                    </div>
                    <div className="text-muted tabular-nums">
                      Mã hồ sơ: #{p.id} • Ngày sinh: {formatDateVi(p.dob)} • SĐT:{' '}
                      {p.phoneNumber || '—'}
                    </div>
                  </div>
                </div>
                <span className={`small fw-semibold ${isSelected ? 'text-primary' : 'text-muted'}`}>
                  {isSelected ? 'Đã chọn' : atLimit ? 'Tối đa 4' : 'Chọn'}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {showCreateForm && !submittedSummary && (
        <InlinePatientProfileForm
          key="combined-create-profile"
          title="Điền nhanh hồ sơ người khám mới"
          submitLabel="Lưu & Chọn hồ sơ này"
          initialValues={{
            fullName: profileCard.accountOwnerHint?.fullName || '',
            phoneNumber: profileCard.accountOwnerHint?.phoneNumber || '',
            gender: profileCard.accountOwnerHint?.gender || 'Other',
            relationship: profiles.length === 0 ? 'Bản thân' : '',
          }}
          disabled={isLocked}
          onSubmitPayload={handleQuickCreate}
          onCancel={profiles.length > 0 ? () => setShowCreateForm(false) : undefined}
        />
      )}

      {/* Step 2: Time Slots */}
      <div className="ai-picker-section">
        <div className="small fw-semibold mb-2 d-flex flex-wrap align-items-center gap-2">
          <span className="ai-step-badge" aria-hidden="true">2</span>
          <span>
            Chọn khung giờ khám còn trống ({slotCard.slots.length} khung giờ)
            {singleDoctorName && (
              <span className="text-muted fw-normal"> — {singleDoctorName}</span>
            )}
          </span>
        </div>
        <div className="ai-slot-grid">
          {slotCard.slots.map((sl) => {
            const isSelected =
              selectedSlot?.shiftId === sl.shiftId && selectedSlot?.slotId === sl.slotId;
            return (
              <button
                key={`${sl.shiftId}-${sl.slotId}`}
                type="button"
                className={`ai-slot-chip ${isSelected ? 'is-selected' : ''}`}
                disabled={isLocked}
                onClick={() => handleSelectSlot(sl)}
              >
                <div className="fw-bold small text-primary d-inline-flex align-items-center gap-1 tabular-nums">
                  {isSelected && <Check size={13} strokeWidth={2.5} aria-hidden="true" />}
                  <span>
                    {formatDateVi(sl.date)} • {sl.startTime} - {sl.endTime}
                  </span>
                </div>
                {!singleDoctorName && <div className="small text-muted">{sl.doctorName}</div>}
              </button>
            );
          })}
        </div>
      </div>

      {/* Step 3: Optional Voucher & Symptoms */}
      <div className="ai-picker-section">
        <div className="small fw-semibold mb-2 d-flex flex-wrap align-items-center gap-2">
          <span className="ai-step-badge" aria-hidden="true">3</span>
          <span>
            Mã giảm giá / Vé dịch vụ &amp; Triệu chứng{' '}
            <span className="text-muted fw-normal">(tùy chọn)</span>
          </span>
        </div>
        <VoucherPicker selection={selection} onChange={setSelection} disabled={isLocked} />
        <Form.Control
          size="sm"
          placeholder="Ghi chú triệu chứng hoặc lý do khám (tùy chọn, VD: đau lưng 3 ngày)..."
          value={symptoms}
          maxLength={300}
          disabled={isLocked}
          onChange={(e) => setSymptoms(e.target.value)}
        />
      </div>

      {/* Explicit Submit Footer */}
      {submittedSummary ? (
        <div className="mt-3 p-2 rounded bg-success-subtle text-success small fw-semibold d-flex align-items-center gap-1">
          <CheckCircle2 size={15} aria-hidden="true" />
          <span>Đã gửi lựa chọn: {submittedSummary}</span>
        </div>
      ) : (
        <div className="ai-picker-section d-flex flex-wrap justify-content-between align-items-center gap-2">
          <div className="small text-muted">
            {selectedProfiles.length === 0
              ? 'Vui lòng chọn ít nhất 1 hồ sơ người khám.'
              : !selectedSlot
                ? `Đã chọn ${selectedProfiles.length} hồ sơ — hãy chọn thêm khung giờ khám.`
                : `Sẵn sàng: ${selectedProfiles.map((p) => p.fullName).join(', ')} • ${formatDateVi(selectedSlot.date)} (${selectedSlot.startTime})`}
          </div>
          <Button
            variant="primary"
            size="sm"
            className="fw-semibold px-3 py-2"
            disabled={!canProceed}
            onClick={handleConfirmSelection}
          >
            <CheckCircle2 size={15} aria-hidden="true" />
            <span>Tiếp tục xác nhận đặt lịch</span>
            <ArrowRight size={15} aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  );
}

export default function AiGenerativeCards({
  cards,
  disabled,
  isLatestMessage = true,
  onSendPrompt,
  onResumeConfirm,
  onOpenQrCheckin,
}: AiGenerativeCardsProps) {
  const navigate = useNavigate();

  if (!cards || cards.length === 0) return null;

  const profileCard = cards.find(
    (c): c is Extract<AiUiCard, { type: 'PATIENT_PROFILES' }> => c.type === 'PATIENT_PROFILES',
  );
  const slotCard = cards.find(
    (c): c is Extract<AiUiCard, { type: 'SLOT_LIST' }> =>
      c.type === 'SLOT_LIST' && Array.isArray(c.slots) && c.slots.length > 0,
  );
  const shouldMergeBookingPicker = Boolean(profileCard && slotCard);
  const firstMergedIndex = shouldMergeBookingPicker
    ? cards.findIndex(
        (c) => c.type === 'PATIENT_PROFILES' || (c.type === 'SLOT_LIST' && c.slots.length > 0),
      )
    : -1;

  const todayClinic = getClinicTodayString();

  const openQrForPatient = (
    appt: Appointment,
    patientIndex: number,
    patientName: string,
    patientRelationship: string | undefined,
    slotLabel: string,
  ) => {
    const normalizedAppt: Appointment = {
      ...appt,
      status: normStatus(String(appt.status)),
    };
    onOpenQrCheckin({
      appointment: normalizedAppt,
      patientIndex,
      patientName,
      patientRelationship,
      slotLabel,
    });
  };

  const renderQrCheckinControls = (appt: Appointment, rawStatus: string, compact = false) => {
    const canHaveQrStatus =
      rawStatus === 'CONFIRMED' || rawStatus === 'CHECKED_IN' || rawStatus === 'CHECK_IN';
    if (!canHaveQrStatus) return null;

    if (appt.type === 'ONLINE') return null;

    const isToday = Boolean(appt.appointmentDate && appt.appointmentDate === todayClinic);
    const isFuture = Boolean(appt.appointmentDate && appt.appointmentDate > todayClinic);
    const isLegacyEmpty = !Array.isArray(appt.patients) || appt.patients.length === 0;
    const rowPatients = !isLegacyEmpty
      ? appt.patients!
      : [
          {
            id: appt.id,
            fullName: appt.patientName || 'Bệnh nhân',
            appointmentTime: appt.appointmentTime,
            checkedInAt: appt.checkedInAt ?? null,
          },
        ];

    const patientStatuses = rowPatients.map((p, pIdx) => {
      const effectiveCheckedInAt =
        p.checkedInAt ?? (isLegacyEmpty ? (appt.checkedInAt ?? null) : null);
      const isPatientCheckedIn = Boolean(
        effectiveCheckedInAt ||
          (isLegacyEmpty &&
            (appt.checkedIn || rawStatus === 'CHECKED_IN' || rawStatus === 'CHECK_IN')),
      );
      const pName = p.fullName || appt.patientName || 'Bệnh nhân';
      const pSlotLabel = p.slotStartTime
        ? `${formatShortTime(p.slotStartTime)}${p.slotEndTime ? ` - ${formatShortTime(p.slotEndTime)}` : ''}`
        : formatShortTime(p.appointmentTime || appt.appointmentTime);
      return {
        key: `${appt.id}-qr-${p.id || pIdx}-${pIdx}`,
        pIdx,
        pName,
        relationship: p.relationship,
        pSlotLabel,
        isPatientCheckedIn,
        checkedInTime: formatClinicTime(effectiveCheckedInAt),
      };
    });

    const anyUnchecked = patientStatuses.some((ps) => !ps.isPatientCheckedIn);
    if (!isToday && isFuture && anyUnchecked) {
      return (
        <span className="text-muted small align-self-center">
          Mã QR mở vào ngày khám {formatDateVi(appt.appointmentDate)}
        </span>
      );
    }

    const multiPatient = patientStatuses.length > 1;
    const elements = patientStatuses
      .map((ps) => {
        if (ps.isPatientCheckedIn) {
          return (
            <Badge
              key={ps.key}
              bg="success"
              className="d-inline-flex align-items-center gap-1 py-1 px-2 tabular-nums"
            >
              <Check size={13} strokeWidth={2.5} aria-hidden="true" />
              <span>
                {multiPatient ? `${ps.pName}: ` : ''}Đã check-in
                {ps.checkedInTime ? ` (${ps.checkedInTime})` : ''}
              </span>
            </Badge>
          );
        }
        if (isToday) {
          return (
            <Button
              key={ps.key}
              variant="outline-primary"
              size="sm"
              onClick={() =>
                openQrForPatient(appt, ps.pIdx, ps.pName, ps.relationship, ps.pSlotLabel)
              }
            >
              <QrCode size={14} aria-hidden="true" />
              <span>{multiPatient ? `QR: ${ps.pName}` : compact ? 'QR' : 'Mã QR Check-in'}</span>
            </Button>
          );
        }
        return null;
      })
      .filter(Boolean);

    if (elements.length === 0) return null;
    return <>{elements}</>;
  };

  return (
    <div>
      {cards.map((card, index) => {
        if (card.type === 'REQUIRE_LOGIN') {
          return (
            <div key={index} className="ai-gen-card d-flex flex-wrap justify-content-between align-items-center gap-3">
              <div className="small">
                <div className="ai-card-title mb-1">
                  <Lock size={15} className="text-primary" aria-hidden="true" />
                  <span>Yêu cầu đăng nhập tài khoản Bệnh nhân</span>
                </div>
                <div className="text-muted">{card.message}</div>
              </div>
              <Button
                variant="primary"
                size="sm"
                className="fw-semibold"
                onClick={() => navigate(`/login?returnUrl=${encodeURIComponent('/ai-assistant')}`)}
              >
                <span>Đăng nhập để tiếp tục</span>
                <ArrowRight size={14} aria-hidden="true" />
              </Button>
            </div>
          );
        }

        if (card.type === 'SPECIALTY_LIST') {
          return (
            <div key={index} className="ai-doctor-grid">
              {card.items.map((sp) => (
                <div key={sp.id} className="ai-doctor-card">
                  <div>
                    <div className="ai-card-title text-primary mb-1">
                      <Building2 size={15} aria-hidden="true" />
                      <span>{sp.name}</span>
                    </div>
                    <div className="small text-muted">
                      {sp.description
                        ? sp.description.length > 120
                          ? `${sp.description.slice(0, 120)}...`
                          : sp.description
                        : 'Chuyên khoa khám và tư vấn chuyên sâu.'}
                    </div>
                  </div>
                  <Button
                    variant="outline-primary"
                    size="sm"
                    disabled={disabled}
                    onClick={() =>
                      onSendPrompt(
                        `Cho tôi xem bác sĩ và các khung giờ trống của chuyên khoa ${sp.name} (specialtyId=${sp.id})`,
                        `Cho tôi xem bác sĩ và các khung giờ trống của chuyên khoa ${sp.name}`,
                      )
                    }
                  >
                    <span>Xem bác sĩ &amp; Giờ trống</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </Button>
                </div>
              ))}
            </div>
          );
        }

        if (card.type === 'DOCTOR_LIST') {
          return (
            <div key={index} className="ai-doctor-grid">
              {card.items.map((doc) => (
                <div key={doc.id} className="ai-doctor-card">
                  <div className="d-flex gap-3 align-items-start">
                    <DoctorAvatar avatarUrl={doc.avatarUrl} fullName={doc.fullName} />
                    <div className="min-w-0">
                      <div className="fw-bold small">
                        {doc.degree} {doc.fullName}
                      </div>
                      <Badge bg="light" text="dark" className="border mt-1">
                        {doc.specialtyName}
                      </Badge>
                      <div className="small text-primary fw-semibold mt-1 tabular-nums">
                        Phí khám: {formatVnd(doc.consultationFee)}
                      </div>
                      {doc.experience && (
                        <div className="small text-muted mt-1">
                          {doc.experience.length > 90
                            ? `${doc.experience.slice(0, 90)}...`
                            : doc.experience}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="d-flex gap-2 pt-2 border-top">
                    <Button
                      variant="primary"
                      size="sm"
                      className="w-100"
                      disabled={disabled}
                      onClick={() =>
                        onSendPrompt(
                          `Xem các khung giờ còn trống của ${doc.degree} ${doc.fullName} (doctorId=${doc.id})`,
                          `Xem các khung giờ còn trống của ${doc.degree} ${doc.fullName}`,
                        )
                      }
                    >
                      <Calendar size={14} aria-hidden="true" />
                      <span>Xem giờ trống &amp; Đặt lịch</span>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          );
        }

        if (card.type === 'CLINIC_INFO') {
          const feeRangeText =
            card.minFee === card.maxFee
              ? formatVnd(card.minFee)
              : `${formatVnd(card.minFee)} – ${formatVnd(card.maxFee)}`;
          return (
            <div key={index} className="ai-gen-card small">
              <div className="ai-card-title text-primary mb-2">
                <Building2 size={16} aria-hidden="true" />
                <span>{card.clinicName}</span>
              </div>
              <div className="ai-info-line">
                <MapPin size={14} className="ai-info-line__icon" aria-hidden="true" />
                <span>
                  <strong>Địa chỉ:</strong> {card.address}
                </span>
              </div>
              <div className="ai-info-line">
                <Clock size={14} className="ai-info-line__icon" aria-hidden="true" />
                <span className="tabular-nums">
                  <strong>Giờ mở cửa:</strong> {card.openHours}
                </span>
              </div>
              <div className="ai-info-line">
                <Phone size={14} className="ai-info-line__icon" aria-hidden="true" />
                <span className="tabular-nums">
                  <strong>Hotline:</strong>{' '}
                  <a href={`tel:${card.hotline.replace(/\s+/g, '')}`}>{card.hotline}</a>
                </span>
              </div>
              {typeof card.checkinEarlyMinutes === 'number' && card.checkinEarlyMinutes > 0 && (
                <div className="ai-info-line">
                  <BadgeCheck size={14} className="ai-info-line__icon" aria-hidden="true" />
                  <span className="tabular-nums">
                    <strong>Check-in:</strong> Nên có mặt và check-in sớm trước giờ khám{' '}
                    <strong>{card.checkinEarlyMinutes} phút</strong>
                  </span>
                </div>
              )}
              {card.parkingInfo && (
                <div className="ai-info-line">
                  <Car size={14} className="ai-info-line__icon" aria-hidden="true" />
                  <span>
                    <strong>Gửi xe:</strong> {card.parkingInfo}
                  </span>
                </div>
              )}
              <div className="ai-info-line mb-0">
                <CreditCard size={14} className="ai-info-line__icon" aria-hidden="true" />
                <span className="tabular-nums">
                  <strong>Khung giá khám chung:</strong> {feeRangeText}
                </span>
              </div>

              {card.bySpecialty && card.bySpecialty.length > 0 && (
                <div className="mt-3 pt-2 border-top">
                  <div className="ai-card-title mb-2">
                    <Wallet size={15} className="text-primary" aria-hidden="true" />
                    <span>Bảng giá tham khảo theo chuyên khoa ({card.bySpecialty.length})</span>
                  </div>
                  <div className="table-responsive">
                    <table className="table table-sm align-middle mb-0 ai-fee-table">
                      <thead>
                        <tr>
                          <th>Chuyên khoa</th>
                          <th className="text-nowrap">Bác sĩ</th>
                          <th className="text-end text-nowrap">Phí khám</th>
                          <th className="text-end">Thao tác</th>
                        </tr>
                      </thead>
                      <tbody>
                        {card.bySpecialty.map((sp) => {
                          const spFee =
                            sp.minFee === sp.maxFee
                              ? formatVnd(sp.minFee)
                              : `${formatVnd(sp.minFee)} – ${formatVnd(sp.maxFee)}`;
                          return (
                            <tr key={sp.specialtyId}>
                              <td className="fw-semibold">{sp.specialtyName}</td>
                              <td className="text-muted text-nowrap">{sp.doctorCount} BS</td>
                              <td className="text-end text-primary fw-semibold text-nowrap">
                                {spFee}
                              </td>
                              <td className="text-end text-nowrap">
                                <Button
                                  variant="outline-primary"
                                  size="sm"
                                  className="py-1 px-2"
                                  disabled={disabled}
                                  onClick={() =>
                                    onSendPrompt(
                                      `Cho tôi xem bác sĩ và các khung giờ trống của chuyên khoa ${sp.specialtyName} (specialtyId=${sp.specialtyId})`,
                                      `Cho tôi xem bác sĩ và các khung giờ trống của chuyên khoa ${sp.specialtyName}`,
                                    )
                                  }
                                >
                                  <span>Xem bác sĩ</span>
                                  <ArrowRight size={13} aria-hidden="true" />
                                </Button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          );
        }

        if (shouldMergeBookingPicker && profileCard && slotCard) {
          if (index === firstMergedIndex) {
            return (
              <CombinedBookingPickerCard
                key={`combined-${index}`}
                profileCard={profileCard}
                slotCard={slotCard}
                disabled={disabled}
                onSendPrompt={onSendPrompt}
              />
            );
          }
          if (card.type === 'PATIENT_PROFILES' || card.type === 'SLOT_LIST') {
            return null;
          }
        }

        if (card.type === 'SLOT_LIST') {
          return (
            <div key={index} className="ai-gen-card">
              <div className="ai-card-title small mb-2">
                <Clock size={15} className="text-primary" aria-hidden="true" />
                <span>Chọn khung giờ khám còn trống ({card.slots.length} khung giờ)</span>
              </div>
              {card.slots.length === 0 ? (
                <div className="small text-muted">
                  Hiện chưa có ca trực trống phù hợp. Bạn có thể hỏi ngày khác hoặc bác sĩ khác.
                </div>
              ) : (
                <div className="d-flex flex-wrap gap-2">
                  {card.slots.map((sl) => (
                    <button
                      key={`${sl.shiftId}-${sl.slotId}`}
                      type="button"
                      className="ai-slot-chip"
                      disabled={disabled}
                      onClick={() =>
                        onSendPrompt(
                          `Đặt lịch khám với ${sl.doctorName} ngày ${sl.date} khung giờ ${sl.startTime} - ${sl.endTime} (shiftId=${sl.shiftId}, slotId=${sl.slotId}${sl.specialtyId ? `, specialtyId=${sl.specialtyId}` : ''})`,
                          `Đặt lịch khám với ${sl.doctorName} ngày ${formatDateVi(sl.date)} khung giờ ${sl.startTime} - ${sl.endTime}`,
                        )
                      }
                    >
                      <div className="fw-bold small text-primary">
                        {formatDateVi(sl.date)} • {sl.startTime} - {sl.endTime}
                      </div>
                      <div className="small text-muted">{sl.doctorName}</div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        }

        if (card.type === 'PATIENT_PROFILES') {
          return (
            <PatientProfilesCard
              key={index}
              card={card}
              disabled={disabled}
              onSendPrompt={onSendPrompt}
            />
          );
        }

        if (card.type === 'CONFIRM_REQUIRED') {
          if (!card.confirmationId && !card.settledStatus) {
            return <div key={index} role="alert">Yêu cầu cũ đã hết hiệu lực. Vui lòng gửi lại yêu cầu.</div>;
          }
          if (card.items.some((item) => item.summary.appointmentType === 'ONLINE')) {
            return (
              <div key={index} className="ai-gen-card">
                Dịch vụ này đã ngừng. Vui lòng chọn lịch khám mới tại phòng khám.
              </div>
            );
          }
          const settled = card.settledStatus ?? (!isLatestMessage ? 'SUPERSEDED' : undefined);
          return (
            <div key={index} className="ai-gen-card ai-gen-card--confirm">
              <div className="d-flex justify-content-between align-items-center mb-2 gap-2">
                <div className="ai-card-title text-primary">
                  <ShieldCheck size={17} aria-hidden="true" />
                  <span>{card.items[0]?.title || 'Xác nhận thao tác'}</span>
                </div>
                <Badge
                  bg={
                    settled === 'APPROVED'
                      ? 'success'
                      : settled === 'CANCELLED' || settled === 'SUPERSEDED'
                        ? 'secondary'
                        : 'warning'
                  }
                  text={settled ? 'light' : 'dark'}
                >
                  {settled === 'APPROVED'
                    ? 'Đã xác nhận'
                    : settled === 'SUPERSEDED'
                      ? 'Đã thay thế'
                      : settled === 'CANCELLED'
                        ? 'Đã hủy'
                        : 'Chờ bạn xác nhận'}
                </Badge>
              </div>

              <div className="p-3 rounded border bg-white mb-3 tabular-nums">
                {card.items.map((item, idx) => (
                  <div key={idx}>{renderConfirmSummaryDetails(item)}</div>
                ))}
              </div>

              {!settled && (
                <div className="d-flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    className="fw-semibold px-3 py-2"
                    disabled={disabled}
                    onClick={() => onResumeConfirm(true, card.confirmationId)}
                  >
                    <CheckCircle2 size={15} aria-hidden="true" />
                    <span>Xác nhận thực hiện</span>
                  </Button>
                  <Button
                    variant="outline-secondary"
                    size="sm"
                    className="px-3 py-2"
                    disabled={disabled}
                    onClick={() => onResumeConfirm(false, card.confirmationId)}
                  >
                    <X size={15} aria-hidden="true" />
                    <span>Hủy bỏ</span>
                  </Button>
                </div>
              )}
            </div>
          );
        }

        if (card.type === 'PROFILE_CREATED') {
          const p = card.profile;
          return (
            <div key={index} className="ai-gen-card ai-gen-card--success">
              <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-1">
                <div className="ai-card-title small text-success">
                  <CheckCircle2 size={15} aria-hidden="true" />
                  <span>Đã tạo hồ sơ bệnh nhân: {p.fullName}</span>
                </div>
                <Badge bg="secondary">{p.relationship || 'Bản thân'}</Badge>
              </div>
              <div className="small text-muted tabular-nums">
                Mã hồ sơ: #{p.id} • Giới tính: {formatGenderVi(p.gender)} • Ngày sinh:{' '}
                {formatDateVi(p.dob)} • SĐT: {p.phoneNumber || '—'}
              </div>
              <div className="mt-2 d-flex flex-wrap gap-2">
                <Button
                  variant="primary"
                  size="sm"
                  disabled={disabled}
                  onClick={() =>
                    onSendPrompt(
                      `Tôi muốn đặt lịch khám cho hồ sơ (profileId=${p.id})`,
                      `Tôi muốn đặt lịch khám cho hồ sơ "${p.fullName}"`,
                    )
                  }
                >
                  <CalendarPlus size={14} aria-hidden="true" />
                  <span>Đặt lịch với hồ sơ này</span>
                </Button>
              </div>
            </div>
          );
        }

        if (card.type === 'EVENT_REGISTERED') {
          const reg = card.registration || {};
          const eventTitle = reg.title || reg.eventName || `Sự kiện #${reg.eventId || '—'}`;
          const regId = reg.userEventId || reg.id;
          const isConfirmed = String(reg.status || '').toUpperCase() === 'CONFIRMED';
          return (
            <div key={index} className="ai-gen-card ai-gen-card--success">
              <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-1">
                <div className="ai-card-title small text-success">
                  <PartyPopper size={15} aria-hidden="true" />
                  <span>Đăng ký sự kiện thành công</span>
                </div>
                <Badge bg={isConfirmed ? 'success' : 'primary'}>
                  {isConfirmed ? 'Đã xác nhận tham gia' : 'Đã đăng ký'}
                </Badge>
              </div>
              <div className="small fw-semibold">{eventTitle}</div>
              <div className="small text-muted d-flex flex-wrap align-items-center gap-2 tabular-nums">
                {regId ? <span>Mã đăng ký: #{regId}</span> : null}
                {reg.location ? (
                  <span className="d-inline-flex align-items-center gap-1">
                    <MapPin size={13} aria-hidden="true" />
                    <span>{reg.location}</span>
                  </span>
                ) : null}
                {reg.registeredAt ? (
                  <span>Đăng ký lúc: {formatDateTimeVi(reg.registeredAt)}</span>
                ) : null}
              </div>
              <div className="mt-2 d-flex flex-wrap gap-2">
                <Button
                  variant="outline-primary"
                  size="sm"
                  disabled={disabled}
                  onClick={() =>
                    onSendPrompt('Cho tôi xem lại danh sách sự kiện và mã voucher ưu đãi hiện có')
                  }
                >
                  <Ticket size={14} aria-hidden="true" />
                  <span>Xem sự kiện &amp; Voucher</span>
                </Button>
              </div>
            </div>
          );
        }

        if (
          card.type === 'APPOINTMENT_BOOKED' ||
          card.type === 'APPOINTMENT_RESCHEDULED' ||
          card.type === 'APPOINTMENT_CANCELLED' ||
          card.type === 'VOUCHER_APPLIED'
        ) {
          const appt = card.appointment;
          const isCancel = card.type === 'APPOINTMENT_CANCELLED';
          const isVoucherApplied = card.type === 'VOUCHER_APPLIED';
          const rawStatus = String(appt.status || '');
          const qrControls = !isCancel ? renderQrCheckinControls(appt, rawStatus, false) : null;
          const canApplyVoucher =
            appt.type !== 'ONLINE' &&
            !isCancel &&
            !['SUCCESS', 'PAID'].includes(appt.paymentStatus || '') && (appt.appliedVouchers?.length ?? 0) < 2 &&
            (rawStatus === 'PENDING_CONFIRMATION' ||
              rawStatus === 'PENDING_CONFIRM' ||
              rawStatus === 'CONFIRMED' ||
              rawStatus === 'PENDING_PAYMENT');
          return (
            <div
              key={index}
              className={`ai-gen-card ${isCancel ? '' : 'ai-gen-card--success'}`}
            >
              <div className="fw-bold small mb-1 d-flex flex-wrap align-items-center gap-2">
                <span className="ai-card-title tabular-nums">
                  {card.type === 'APPOINTMENT_BOOKED' ? (
                    <>
                      <CheckCircle2 size={16} className="text-success" aria-hidden="true" />
                      <span>Đặt lịch thành công — Mã lịch: #{appt.appointmentNo || appt.id}</span>
                    </>
                  ) : card.type === 'APPOINTMENT_RESCHEDULED' ? (
                    <>
                      <RefreshCw size={15} className="text-success" aria-hidden="true" />
                      <span>Đổi lịch thành công — Mã lịch mới: #{appt.appointmentNo || appt.id}</span>
                    </>
                  ) : isVoucherApplied ? (
                    <>
                      <Ticket size={15} className="text-success" aria-hidden="true" />
                      <span>
                        Đã áp dụng mã {offerCodes(appt)} cho lịch hẹn #{appt.appointmentNo || appt.id}
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircle size={15} className="text-danger" aria-hidden="true" />
                      <span>Đã hủy lịch hẹn #{appt.appointmentNo || appt.id}</span>
                    </>
                  )}
                </span>
                {appt.type === 'ONLINE' ? (
                  <Badge bg="secondary">Dịch vụ đã ngừng</Badge>
                ) : rawStatus === 'PENDING_CONFIRMATION' && (
                  <Badge bg="warning" text="dark">
                    Chờ lễ tân xác nhận
                  </Badge>
                )}
              </div>
              <div className="small text-muted tabular-nums">
                {appt.doctorName ? `${appt.doctorName} • ` : ''}
                Ngày {formatDateVi(appt.appointmentDate)} lúc {appt.appointmentTime}
              </div>
              {!isCancel && (appt.voucherCode || appt.finalAmount !== undefined) && (
                <div className="small mt-1 tabular-nums">
                  {appt.voucherCode && (
                    <Badge bg="success" className="me-2">
                      Mã: {offerCodes(appt)}
                    </Badge>
                  )}
                  {Number(appt.discountAmount || 0) > 0 && appt.originalAmount ? (
                    <>
                      <span className="text-muted text-decoration-line-through me-1">
                        {formatVnd(appt.originalAmount)}
                      </span>
                      <strong className="text-primary">{formatVnd(appt.finalAmount)}</strong>
                      <span className="text-success ms-1">
                        (Tiết kiệm {formatVnd(appt.discountAmount)})
                      </span>
                    </>
                  ) : appt.finalAmount !== undefined ? (
                    <span>
                      Chi phí dự kiến: <strong>{formatVnd(appt.finalAmount)}</strong>
                    </span>
                  ) : null}
                </div>
              )}
              {!isCancel && (qrControls || canApplyVoucher) && (
                <div className="mt-2 d-flex flex-wrap align-items-center gap-2">
                  {qrControls}
                  {canApplyVoucher && (
                        <ApplyOffers appointment={appt} disabled={disabled} onSendPrompt={onSendPrompt} />
                  )}
                </div>
              )}
            </div>
          );
        }

        if (card.type === 'MY_APPOINTMENTS') {
          return (
            <div key={index} className="ai-gen-card">
              <div className="ai-card-title small mb-2">
                <ClipboardList size={15} className="text-primary" aria-hidden="true" />
                <span>Lịch hẹn &amp; Lịch sử khám ({card.appointments.length})</span>
              </div>
              {card.appointments.length === 0 ? (
                <div className="small text-muted">Bạn chưa có lịch hẹn nào.</div>
              ) : (
                <div className="d-flex flex-column gap-2">
                  {card.appointments.map((appt) => {
                    const rawStatus = String(appt.status);
                    const st = STATUS_DISPLAY[rawStatus] || {
                      label: rawStatus,
                      bg: 'secondary',
                    };
                    const canModify =
                      rawStatus === 'PENDING_CONFIRMATION' ||
                      rawStatus === 'PENDING_CONFIRM' ||
                      rawStatus === 'CONFIRMED';
                    const canApplyVoucher =
                      appt.type !== 'ONLINE' &&
                      !['SUCCESS', 'PAID'].includes(appt.paymentStatus || '') && (appt.appliedVouchers?.length ?? 0) < 2 &&
                      (canModify || rawStatus === 'PENDING_PAYMENT');
                    return (
                      <div
                        key={appt.id}
                        className="p-2 rounded border bg-light d-flex flex-wrap justify-content-between align-items-center gap-2"
                      >
                        <div className="small">
                          <div className="fw-semibold d-flex flex-wrap align-items-center gap-1 tabular-nums">
                            <span>
                              #{appt.appointmentNo || appt.id} • {appt.doctorName || 'Bác sĩ'} (
                              {appt.specialtyName || 'Chuyên khoa'})
                            </span>
                            <Badge bg={st.bg}>{st.label}</Badge>
                            {appt.voucherCode && (
                              <Badge bg="success" className="d-inline-flex align-items-center gap-1">
                                <Ticket size={12} aria-hidden="true" />
                                <span>{offerCodes(appt)}</span>
                              </Badge>
                            )}
                          </div>
                          <div className="text-muted d-inline-flex flex-wrap align-items-center gap-1 tabular-nums mt-1">
                            <Calendar size={13} aria-hidden="true" />
                            <span>
                              {formatDateVi(appt.appointmentDate)} lúc {appt.appointmentTime} •{' '}
                              {appt.type === 'ONLINE' ? 'Dịch vụ đã ngừng' : 'Tại phòng khám'}
                              {Number(appt.discountAmount || 0) > 0 && appt.finalAmount !== undefined
                                ? ` • Còn ${formatVnd(appt.finalAmount)}`
                                : ''}
                            </span>
                          </div>
                        </div>
                        <div className="d-flex flex-wrap align-items-center gap-1">
                          {renderQrCheckinControls(appt, rawStatus, true)}
                          {canApplyVoucher && (
                            <ApplyOffers appointment={appt} disabled={disabled} onSendPrompt={onSendPrompt} />
                          )}
                          {canModify && (
                            <>
                              {appt.type !== 'ONLINE' && (
                                <Button
                                  variant="outline-secondary"
                                  size="sm"
                                  disabled={disabled}
                                  onClick={() =>
                                    onSendPrompt(
                                      `Tôi muốn đổi giờ lịch hẹn mã ${appt.appointmentNo || appt.id} (appointmentId=${appt.id})`,
                                    )
                                  }
                                >
                                  Đổi giờ
                                </Button>
                              )}
                              <Button
                                variant="outline-danger"
                                size="sm"
                                disabled={disabled}
                                onClick={() =>
                                  onSendPrompt(
                                    `Tôi muốn hủy lịch hẹn mã ${appt.appointmentNo || appt.id} (appointmentId=${appt.id})`,
                                  )
                                }
                              >
                                Hủy
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        }

        if (card.type === 'EVENTS_VOUCHERS') {
          const seenCodes = new Set<string>();
          const allVouchers: Array<{
            id: number;
            voucherId?: number;
            code: string;
            name: string;
            discountValue: number | null;
            type: string;
            expiryDate?: string | null;
            isOwned: boolean;
          }> = [];
          for (const mv of card.myVouchers || []) {
            const key = String(mv.code || '').trim().toUpperCase();
            if (!key || seenCodes.has(key)) continue;
            seenCodes.add(key);
            allVouchers.push({ ...mv, isOwned: true });
          }
          for (const pv of card.publicVouchers || []) {
            const key = String(pv.code || '').trim().toUpperCase();
            if (!key || seenCodes.has(key)) continue;
            seenCodes.add(key);
            allVouchers.push({ ...pv, isOwned: false });
          }
          return (
            <div key={index} className="ai-gen-card">
              <Row className="g-3">
                <Col md={6}>
                  <div className="ai-card-title small mb-2">
                    <Calendar size={15} className="text-primary" aria-hidden="true" />
                    <span>Sự kiện đang mở ({card.events.length})</span>
                  </div>
                  {card.events.length === 0 ? (
                    <div className="small text-muted">Hiện chưa có sự kiện mới.</div>
                  ) : (
                    <div className="d-flex flex-column gap-2">
                      {card.events.slice(0, 8).map((ev) => (
                        <div key={ev.id} className="p-2 rounded border bg-light small">
                          <div className="fw-semibold">{ev.title}</div>
                          {ev.location && (
                            <div className="text-muted d-flex align-items-center gap-1 mt-1">
                              <MapPin size={13} className="flex-shrink-0" aria-hidden="true" />
                              <span>{ev.location}</span>
                            </div>
                          )}
                          {(ev.startDate || ev.endDate) && (
                            <div className="text-muted d-flex align-items-center gap-1 tabular-nums">
                              <Calendar size={13} className="flex-shrink-0" aria-hidden="true" />
                              <span>
                                {ev.startDate ? formatDateVi(ev.startDate) : '—'}
                                {ev.endDate ? ` – ${formatDateVi(ev.endDate)}` : ''}
                              </span>
                            </div>
                          )}
                          {ev.voucherCode && (
                            <div className="text-muted d-flex align-items-center gap-1">
                              <Gift size={13} className="flex-shrink-0 text-success" aria-hidden="true" />
                              <span>
                                Tặng kèm mã: <strong>{ev.voucherCode}</strong>
                              </span>
                            </div>
                          )}
                          <div className="mt-2">
                            {ev.registrationStatus ? (
                              <Badge bg="success">Đã đăng ký</Badge>
                            ) : (
                              <Button
                                variant="primary"
                                size="sm"
                                disabled={disabled}
                                onClick={() =>
                                  onSendPrompt(
                                    `Đăng ký tham gia sự kiện "${ev.title}" (eventId=${ev.id})`,
                                    `Đăng ký tham gia sự kiện "${ev.title}"`,
                                  )
                                }
                              >
                                Đăng ký tham gia
                              </Button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Col>
                <Col md={6}>
                  <div className="ai-card-title small mb-2">
                    <Ticket size={15} className="text-primary" aria-hidden="true" />
                    <span>Mã giảm giá &amp; Vé dịch vụ ({allVouchers.length})</span>
                  </div>
                  {allVouchers.length === 0 ? (
                    <div className="small text-muted">Hiện chưa có voucher hay vé dịch vụ khả dụng.</div>
                  ) : (
                    <div className="d-flex flex-column gap-2">
                      {allVouchers.slice(0, 8).map((v) => {
                        const meta = getVoucherDisplayMeta(v.type, v.discountValue);
                        return (
                          <div
                            key={v.code}
                            className="p-2 rounded border bg-light small d-flex justify-content-between align-items-center gap-2"
                          >
                            <div className="min-w-0">
                              <div className="d-flex flex-wrap align-items-center gap-1 mb-1">
                                <Badge
                                  bg={meta.isServiceTicket ? 'warning' : 'primary'}
                                  text={meta.isServiceTicket ? 'dark' : undefined}
                                  className="d-inline-flex align-items-center gap-1"
                                >
                                  {meta.isServiceTicket ? (
                                    <Ticket size={12} aria-hidden="true" />
                                  ) : (
                                    <Tag size={12} aria-hidden="true" />
                                  )}
                                  <span>{meta.badgeLabel}</span>
                                </Badge>
                                {v.isOwned && (
                                  <Badge bg="info" text="dark">
                                    Trong ví
                                  </Badge>
                                )}
                              </div>
                              <div className="fw-semibold">
                                {v.name || (meta.isServiceTicket ? 'Vé dịch vụ ưu đãi' : 'Mã giảm giá')}
                              </div>
                              <div className="text-muted tabular-nums">
                                Mã: <strong>{v.code}</strong> • {meta.detailLabel}
                                {v.expiryDate ? ` • HSD: ${formatDateVi(v.expiryDate)}` : ''}
                              </div>
                            </div>
                            <Button
                              variant="outline-primary"
                              size="sm"
                              className="text-nowrap flex-shrink-0"
                              disabled={disabled}
                              onClick={() =>
                                onSendPrompt(
                                  `Tôi muốn áp dụng mã ${meta.isServiceTicket ? 'vé dịch vụ' : 'voucher'} ${v.code} (áp vào lịch hẹn sắp tới còn thiếu loại ưu đãi này của tôi nếu có, hoặc dùng khi đặt lịch mới)`,
                                  `Tôi muốn áp dụng mã ${v.code}`,
                                )
                              }
                            >
                              Dùng mã
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Col>
              </Row>
            </div>
          );
        }

        if (card.type === 'PDF_REPORT_CARD') {
          return (
            <PdfReportDownloadCard
              key={index}
              card={card}
              onRegenerate={() =>
                onSendPrompt('Tạo lại liên kết tải xuống báo cáo PDF lịch sử khám cho tôi')
              }
            />
          );
        }

        if (card.type === 'EMERGENCY_ALERT') {
          return (
            <div key={index} className="ai-gen-card ai-gen-card--emergency d-flex flex-wrap justify-content-between align-items-center gap-3">
              <div className="small">
                <div className="ai-card-title text-danger mb-1">
                  <AlertTriangle size={17} aria-hidden="true" />
                  <span>TÌNH TRẠNG CẤP CỨU Y TẾ KHẨN CẤP!</span>
                </div>
                <div className="text-dark">
                  Vui lòng gọi ngay <strong className="tabular-nums">115</strong> hoặc đến cơ sở cấp cứu gần nhất, không chờ đặt lịch khám thông thường.
                </div>
              </div>
              <a href="tel:115" className="btn btn-danger btn-sm fw-bold px-3 py-2">
                <PhoneCall size={15} aria-hidden="true" />
                <span>Gọi 115 ngay</span>
              </a>
            </div>
          );
        }

        return null;
      })}
    </div>
  );
}
