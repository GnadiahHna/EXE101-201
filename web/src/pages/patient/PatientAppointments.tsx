import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Form, Modal, Spinner } from "react-bootstrap";
import { Link, useSearchParams } from "react-router-dom";
import { statusLabel, type UiStatus } from "../../components/appointment/AppointmentStatus";
import AppointmentFilters from "../../components/appointments/AppointmentFilters";
import CheckinQrModal from "../../components/appointments/CheckinQrModal";
import { fetchMyUpcomingAppointments, cancelAppointment, type Appointment } from "../../api/appointment";
import {
  applyAppointmentFilters,
  buildFilterOptions,
  EMPTY_APPOINTMENT_FILTERS,
  sanitizeAppointmentFilters,
  type AppointmentFilterValues,
} from "../../utils/appointmentFilters";

type GroupedAppointments = Record<UiStatus, Appointment[]>;
type ChipTone = "blue" | "green" | "purple" | "red" | "gray";
type QrModalTarget = {
  appointment: Appointment;
  patientIndex: number;
  patientName: string;
  patientRelationship?: string;
  slotLabel: string;
};

function getClinicTodayString(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatDateDDMMYYYY(value?: string): string {
  if (!value) return "—";
  const parts = value.split("-");
  if (parts.length !== 3) return value;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatClinicTime(iso?: string | null): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(dt);
}

const statusOrder: UiStatus[] = ["PENDING_PAYMENT", "PENDING_CONFIRM", "CONFIRMED", "CHECK_IN", "EXPIRED", "COMPLETED", "CANCELLED"];

const STATUS_META: Partial<
  Record<
    UiStatus,
    {
      title: string;
      description?: string;
      tone: ChipTone;
      badge?: string;
      defaultReason?: string;
    }
  >
> = {
  PENDING_PAYMENT: {
    title: "Chờ thanh toán",
    description: "Lịch hẹn đang đợi hoàn tất thanh toán.",
    tone: "blue",
    badge: "Chờ thanh toán",
    defaultReason: "Lịch hẹn chờ thanh toán",
  },
  PENDING_CONFIRM: {
    title: "Chờ xác nhận",
    description: "Lịch hẹn đang đợi phòng khám phê duyệt.",
    tone: "blue",
    badge: "Chờ xác nhận",
    defaultReason: "Khám định kỳ",
  },
  CONFIRMED: {
    title: "Đã xác nhận",
    description: "Phòng khám đã xác nhận thời gian khám.",
    tone: "green",
    badge: "Đã xác nhận",
    defaultReason: "Lịch khám đã xác nhận",
  },
  CHECK_IN: {
    title: "Đã có mặt",
    description: "Bạn đã xác nhận có mặt tại phòng khám.",
    tone: "purple",
    badge: "Đã có mặt",
    defaultReason: "Đang chờ khám",
  },
  CANCELLED: {
    title: "Đã hủy",
    description: "Các lịch hẹn đã được hủy thành công.",
    tone: "red",
    badge: "Đã hủy",
    defaultReason: "Khám định kỳ",
  },
  EXPIRED: {
    title: "Quá hạn",
    description: "Lịch hẹn đã quá thời gian khám.",
    tone: "red",
    badge: "Quá hạn",
    defaultReason: "Lịch hẹn quá hạn",
  },
  COMPLETED: {
    title: "Đã xong",
    description: "Lịch hẹn đã hoàn thành.",
    tone: "green",
    badge: "Đã xong",
    defaultReason: "Đã hoàn thành khám",
  },
};

export default function PatientAppointments() {
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Cancellation State
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const [selectedAppt, setSelectedAppt] = useState<Appointment | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Check-in QR Modal State (strictly per-patient)
  const [qrTarget, setQrTarget] = useState<QrModalTarget | null>(null);
  const [todayClinic] = useState<string>(() => getClinicTodayString());

  const loadAppointments = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetchMyUpcomingAppointments();
      if (res.ok && res.data) {
        setAppointments(res.data);
        setError(null);
      } else {
        setError(res.error || "Không thể tải danh sách lịch hẹn");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Không thể tải danh sách lịch hẹn";
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAppointments();
  }, [loadAppointments]);

  const handleOpenCancel = (appt: Appointment) => {
    setSelectedAppt(appt);
    setCancelReason("");
    setCancelError(null);
    setCancelModalOpen(true);
  };

  const handleConfirmCancel = async () => {
    if (!selectedAppt) return;
    try {
      setCancelling(true);
      setCancelError(null);
      const res = await cancelAppointment(selectedAppt.id, cancelReason.trim() || undefined);
      if (res.ok) {
        setCancelModalOpen(false);
        await loadAppointments();
      } else {
        setCancelError(res.error || "Không thể hủy lịch hẹn");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Đã có lỗi xảy ra khi hủy lịch";
      setCancelError(message);
    } finally {
      setCancelling(false);
    }
  };

  const [searchParams, setSearchParams] = useSearchParams();

  const rawFilters = useMemo<AppointmentFilterValues>(
    () => ({
      status: searchParams.get("status") ?? "",
      date: searchParams.get("date") ?? "",
      doctor: searchParams.get("doctor") ?? "",
      specialty: searchParams.get("specialty") ?? "",
    }),
    [searchParams],
  );

  const filterOptions = useMemo(
    () => buildFilterOptions(appointments, { statusLabels: statusLabel }),
    [appointments],
  );

  const activeFilters = useMemo(
    () => sanitizeAppointmentFilters(rawFilters, filterOptions),
    [rawFilters, filterOptions],
  );

  const updateFilters = useCallback(
    (next: AppointmentFilterValues) => {
      setSearchParams(
        (prev) => {
          const updated = new URLSearchParams(prev);
          if (next.status) updated.set("status", next.status);
          else updated.delete("status");
          if (next.date) updated.set("date", next.date);
          else updated.delete("date");
          if (next.doctor) updated.set("doctor", next.doctor);
          else updated.delete("doctor");
          if (next.specialty) updated.set("specialty", next.specialty);
          else updated.delete("specialty");
          return updated;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  const handleResetFilters = useCallback(() => {
    updateFilters(EMPTY_APPOINTMENT_FILTERS);
  }, [updateFilters]);

  useEffect(() => {
    if (loading || error) return;
    if (
      rawFilters.status !== activeFilters.status ||
      rawFilters.date !== activeFilters.date ||
      rawFilters.doctor !== activeFilters.doctor ||
      rawFilters.specialty !== activeFilters.specialty
    ) {
      updateFilters(activeFilters);
    }
  }, [loading, error, rawFilters, activeFilters, updateFilters]);

  const filteredAppointments = useMemo(
    () => applyAppointmentFilters(appointments, activeFilters),
    [appointments, activeFilters],
  );

  const grouped: GroupedAppointments = useMemo(() => {
    return filteredAppointments.reduce<GroupedAppointments>((acc, item) => {
      const key = item.status;
      if (!acc[key]) acc[key] = [];
      acc[key].push(item);
      return acc;
    }, {} as GroupedAppointments);
  }, [filteredAppointments]);

  const formatStatusInfo = (status: UiStatus) => {
    const meta = STATUS_META[status];
    if (meta) {
      return {
        title: meta.title,
        description: meta.description,
        tone: meta.tone,
        badge: meta.badge ?? statusLabel[status],
        defaultReason: meta.defaultReason,
      };
    }
    return {
      title: statusLabel[status],
      description: undefined,
      tone: "blue" as ChipTone,
      badge: statusLabel[status],
      defaultReason: undefined,
    };
  };

  const getPatientsLabel = (appointment: Appointment) => {
    if (appointment.patients?.length) {
      return appointment.patients.map((p) => p.fullName || "").filter(Boolean).join(", ");
    }
    return appointment.patientName || "—";
  };

  const formatDate = (value?: string) => {
    if (!value) return "—";
    try {
      return new Date(value).toLocaleDateString("vi-VN");
    } catch (err) {
      return value;
    }
  };

  const formatTime = (value?: string) => {
    if (!value) return "—";
    if (value.length > 5) return value.slice(0, 5);
    return value;
  };

  return (
    <div className="patient-page">
      <header className="patient-header">
        <div className="d-flex justify-content-between align-items-start flex-wrap gap-3">
          <div>
            <h1>Lịch hẹn của tôi</h1>
            <p>Theo dõi các cuộc hẹn sắp tới và chuẩn bị cho buổi khám.</p>
          </div>
          <Link to="/ai-assistant" className="btn btn-primary">
            ✨ Đặt lịch qua Trợ lý AI
          </Link>
        </div>
        {error && !loading && (
          <Alert variant="danger" className="mt-3" onClose={() => setError(null)} dismissible>
            {error}
          </Alert>
        )}
      </header>

      <section className="patient-body">
        {!loading && appointments.length > 0 && (
          <AppointmentFilters
            options={filterOptions}
            value={activeFilters}
            totalCount={appointments.length}
            filteredCount={filteredAppointments.length}
            onChange={updateFilters}
            onReset={handleResetFilters}
          />
        )}
        {loading ? (
          <div className="patient-card">
            <div className="patient-loading">
              <Spinner animation="border" size="sm" />
              Đang tải lịch hẹn...
            </div>
          </div>
        ) : appointments.length === 0 ? (
          <div className="patient-card">
            <div className="patient-placeholder">
              <strong>Chưa có lịch hẹn nào.</strong>
              Bạn có thể đặt lịch khám mới để bắt đầu quản lý lịch trình.
            </div>
          </div>
        ) : filteredAppointments.length === 0 ? (
          <div className="patient-card">
            <div className="patient-placeholder">
              <strong>Không có lịch hẹn phù hợp</strong>
              Thử thay đổi hoặc xóa bộ lọc để xem các lịch hẹn khác.
              <div className="mt-3">
                <Button variant="outline-primary" size="sm" onClick={handleResetFilters}>
                  Xóa bộ lọc
                </Button>
              </div>
            </div>
          </div>
        ) : (
          statusOrder.map((status) => {
            const list = grouped[status] ?? [];
            if (!list.length) return null;
            const info = formatStatusInfo(status);
            const active = ["PENDING_PAYMENT", "PENDING_CONFIRM", "CONFIRMED", "CHECK_IN"].includes(status);
            const retiredOnly = active && list.every((item) => item.type === "ONLINE");
            return (
              <div key={status} className="patient-card">
                <div className="patient-card__header">
                  <div>
                    <h2 className="patient-card__title mb-0">{retiredOnly ? "Lịch hẹn cũ" : info.title}</h2>
                    {!retiredOnly && info.description && <p className="patient-card__subtitle">{info.description}</p>}
                  </div>
                  {!retiredOnly && (
                    <div className={`patient-status-chip tone-${info.tone}`}>
                      <span className="patient-status-chip__dot" />
                      {info.badge}
                    </div>
                  )}
                </div>
                <div className="patient-appointment-list">
                  {list.map((item) => (
                    <div key={item.id} className="patient-appointment-item">
                      <div className="d-flex justify-content-between align-items-start mb-2">
                        <div className="patient-appointment-title">
                          {item.reason?.trim() || (item.type === "ONLINE" ? `Lịch hẹn #${item.appointmentNo || item.id}` : info.defaultReason || "Khám định kỳ")}
                        </div>
                        {item.type === "ONLINE" && (
                          <span className="badge bg-secondary">Dịch vụ đã ngừng</span>
                        )}
                      </div>
                      {active && item.type === "ONLINE" && (
                        <Alert variant="secondary" className="small mb-3">
                          Lịch này không còn áp dụng. Vui lòng liên hệ lễ tân để được hỗ trợ
                          về khoản đã thanh toán hoặc đặt lịch mới tại phòng khám.
                        </Alert>
                      )}
                      <div className="patient-appointment-grid">
                        <div className="patient-appointment-field">
                          <span className="patient-appointment-label">Ngày</span>
                          <span className="patient-appointment-value">{formatDate(item.appointmentDate)}</span>
                        </div>
                        <div className="patient-appointment-field">
                          <span className="patient-appointment-label">Giờ</span>
                          <span className="patient-appointment-value">{formatTime(item.appointmentTime)}</span>
                        </div>
                        <div className="patient-appointment-field">
                          <span className="patient-appointment-label">Bác sĩ</span>
                          <span className="patient-appointment-value">{item.doctorName || "—"}</span>
                        </div>
                        <div className="patient-appointment-field">
                          <span className="patient-appointment-label">Bệnh nhân</span>
                          <span className="patient-appointment-value">{getPatientsLabel(item)}</span>
                        </div>
                        <div className="patient-appointment-field">
                          <span className="patient-appointment-label">Chuyên khoa</span>
                          <span className="patient-appointment-value">{item.specialtyName || "—"}</span>
                        </div>
                      </div>

                      {/* Danh sách người khám & check-in QR riêng từng người */}
                      {(() => {
                        const isOnline = item.type === "ONLINE";
                        const isLegacyEmpty = !Array.isArray(item.patients) || item.patients.length === 0;
                        const rowPatients =
                          !isLegacyEmpty
                            ? item.patients!
                            : [
                                {
                                  id: item.id,
                                  fullName: getPatientsLabel(item),
                                  appointmentTime: item.appointmentTime,
                                  checkedInAt: item.checkedInAt ?? null,
                                },
                              ];
                        return (
                          <div className="mt-3 pt-2 border-top">
                            <div className="text-muted small fw-semibold mb-2">
                              {isOnline
                                ? rowPatients.length > 1
                                  ? "Danh sách người khám:"
                                  : "Người khám:"
                                : rowPatients.length > 1
                                  ? "Danh sách người khám & mã QR check-in từng người:"
                                  : "Người khám & mã QR check-in:"}
                            </div>
                            <div className="d-flex flex-column gap-2">
                              {rowPatients.map((p, pIdx) => {
                                const pName = p.fullName || getPatientsLabel(item);
                                const pTime = p.slotStartTime
                                  ? `${formatTime(p.slotStartTime)}${p.slotEndTime ? ` - ${formatTime(p.slotEndTime)}` : ""}`
                                  : formatTime(p.appointmentTime || item.appointmentTime);
                                const effectiveCheckedInAt =
                                  p.checkedInAt ?? (isLegacyEmpty ? (item.checkedInAt ?? null) : null);
                                const isPatientCheckedIn = Boolean(
                                  effectiveCheckedInAt ||
                                    (isLegacyEmpty && (item.checkedIn || status === "CHECK_IN")),
                                );
                                const checkedInTime = formatClinicTime(effectiveCheckedInAt);
                                const canHaveQrStatus = status === "CONFIRMED" || status === "CHECK_IN";
                                const isToday = Boolean(item.appointmentDate && item.appointmentDate === todayClinic);
                                const isFuture = Boolean(item.appointmentDate && item.appointmentDate > todayClinic);

                                return (
                                  <div
                                    key={`${item.id}-pat-${p.id || pIdx}-${pIdx}`}
                                    className="d-flex flex-wrap justify-content-between align-items-center gap-2 p-2 rounded bg-light border"
                                  >
                                    <div>
                                      <strong className="text-dark">{pName}</strong>
                                      {p.relationship && (
                                        <span className="text-muted small ms-2">({p.relationship})</span>
                                      )}
                                    </div>
                                    <div className="d-flex flex-wrap align-items-center gap-2">
                                      <span className="text-muted small">Giờ khám:</span>
                                      <span className="badge bg-primary px-2 py-1 fs-6">
                                        {pTime}
                                      </span>
                                      {isOnline ? null : isPatientCheckedIn ? (
                                        <span className="badge bg-success-subtle text-success border border-success-subtle px-2 py-1">
                                          Đã check-in{checkedInTime ? ` lúc ${checkedInTime}` : ""}
                                        </span>
                                      ) : canHaveQrStatus ? (
                                        isToday ? (
                                          <button
                                            type="button"
                                            className="btn btn-sm btn-outline-primary d-inline-flex align-items-center gap-1 py-0 px-2"
                                            style={{ fontSize: "12px", height: "26px" }}
                                            onClick={() =>
                                              setQrTarget({
                                                appointment: item,
                                                patientIndex: pIdx,
                                                patientName: pName,
                                                patientRelationship: p.relationship,
                                                slotLabel: pTime,
                                              })
                                            }
                                          >
                                            <svg
                                              width="12"
                                              height="12"
                                              viewBox="0 0 24 24"
                                              fill="none"
                                              stroke="currentColor"
                                              strokeWidth="2"
                                              strokeLinecap="round"
                                              strokeLinejoin="round"
                                            >
                                              <rect x="3" y="3" width="7" height="7" />
                                              <rect x="14" y="3" width="7" height="7" />
                                              <rect x="14" y="14" width="7" height="7" />
                                              <rect x="3" y="14" width="7" height="7" />
                                            </svg>
                                            Mã QR
                                          </button>
                                        ) : isFuture ? (
                                          <span className="text-muted small">
                                            Mã QR mở vào ngày khám {formatDateDDMMYYYY(item.appointmentDate)}
                                          </span>
                                        ) : null
                                      ) : status === "PENDING_CONFIRM" ? (
                                        <span className="text-muted small">
                                          Chờ phòng khám xác nhận để mở mã QR
                                        </span>
                                      ) : null}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })()}

                      {/* Nút hủy lịch cho trạng thái PENDING_CONFIRM và CONFIRMED */}
                      {(status === "PENDING_CONFIRM" || status === "CONFIRMED") && (
                        <div className="d-flex justify-content-end mt-3 pt-2 border-top">
                          <Button
                            variant="outline-danger"
                            size="sm"
                            onClick={() => handleOpenCancel(item)}
                          >
                            Hủy lịch hẹn
                          </Button>
                        </div>
                      )}

                      {status === "CANCELLED" && (
                        <div className="mt-2 pt-2 border-top d-flex justify-content-between align-items-center small">
                          <span className="text-danger">
                            <strong>Lý do hủy:</strong>{" "}
                            {item.cancelReason || "Bệnh nhân yêu cầu hủy"}
                          </span>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })
        )}
      </section>

      {/* Modal xác nhận hủy lịch */}
      <Modal show={cancelModalOpen} onHide={() => !cancelling && setCancelModalOpen(false)} centered>
        <Modal.Header closeButton={!cancelling}>
          <Modal.Title>Xác nhận hủy lịch hẹn</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {cancelError && <Alert variant="danger">{cancelError}</Alert>}
          <p>
            Bạn có chắc chắn muốn hủy lịch hẹn với bác sĩ{" "}
            <strong>{selectedAppt?.doctorName || "bác sĩ"}</strong> vào ngày{" "}
            <strong>{selectedAppt ? formatDate(selectedAppt.appointmentDate) : ""}</strong> lúc{" "}
            <strong>{selectedAppt ? formatTime(selectedAppt.appointmentTime) : ""}</strong>?
          </p>
          <div className="alert alert-warning py-2 mb-3" style={{ fontSize: "13px" }}>
            <strong>Lưu ý:</strong> Theo quy định phòng khám, lịch hẹn chỉ có thể hủy trước giờ bắt đầu ca khám tối thiểu <strong>24 giờ</strong>.
          </div>
          <Form.Group className="mb-2">
            <Form.Label>Lý do hủy (tùy chọn):</Form.Label>
            <Form.Control
              as="textarea"
              rows={3}
              placeholder="Nhập lý do hủy lịch của bạn..."
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              disabled={cancelling}
            />
          </Form.Group>
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="secondary"
            onClick={() => setCancelModalOpen(false)}
            disabled={cancelling}
          >
            Đóng
          </Button>
          <Button
            variant="danger"
            onClick={handleConfirmCancel}
            disabled={cancelling}
          >
            {cancelling ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Đang xử lý...
              </>
            ) : (
              "Xác nhận hủy"
            )}
          </Button>
        </Modal.Footer>
      </Modal>

      {/* Modal hiển thị mã QR Check-in riêng từng người */}
      <CheckinQrModal
        show={Boolean(qrTarget)}
        onHide={() => setQrTarget(null)}
        appointment={qrTarget?.appointment ?? null}
        patientIndex={qrTarget?.patientIndex ?? 0}
        patientName={qrTarget?.patientName ?? ""}
        patientRelationship={qrTarget?.patientRelationship}
        slotLabel={qrTarget?.slotLabel ?? "—"}
        onAlreadyCheckedIn={loadAppointments}
      />
    </div>
  );
}

