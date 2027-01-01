import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Badge, Button, Modal, Spinner } from "react-bootstrap";
import { statusLabel, type UiStatus } from "../../components/appointment/AppointmentStatus";
import { fetchMyHistoryAppointments, type Appointment } from "../../api/appointment";
import { getPrescriptionsByAppointment, type Prescription } from "../../api/prescription";
import { getEmrByAppointment, type MedicalRecord } from "../../api/emr";
import PrescriptionPrintModal from "../../components/prescription/PrescriptionPrintModal";

const historyStatusOrder: UiStatus[] = ["COMPLETED"];
type ChipTone = "blue" | "green" | "purple" | "red";

const HISTORY_STATUS_META: Partial<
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
  COMPLETED: {
    title: "Đã hoàn thành",
    description: "Tổng hợp các lịch hẹn đã khám xong.",
    tone: "green",
    badge: "Completed",
    defaultReason: "Khám đã hoàn thành",
  },
};

export default function PatientHistory() {
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showDetail, setShowDetail] = useState(false);
  const [detailAppointment, setDetailAppointment] = useState<Appointment | null>(null);
  const detailRequestRef = useRef(0);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [emrError, setEmrError] = useState<string | null>(null);
  const [emrLoading, setEmrLoading] = useState(false);
  const [prescriptions, setPrescriptions] = useState<Prescription[]>([]);
  const [medicalRecords, setMedicalRecords] = useState<MedicalRecord[]>([]);
  const [showPrint, setShowPrint] = useState(false);
  const [printPatientIndex, setPrintPatientIndex] = useState(0);

  const loadHistory = useCallback(async () => {
    try {
      setLoading(true);
      const res = await fetchMyHistoryAppointments();
      if (res.ok && res.data) {
        setAppointments(res.data);
        setError(null);
      } else {
        setError(res.error || "Không thể tải lịch sử khám");
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Không thể tải lịch sử khám";
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const grouped = useMemo(() => {
    return appointments.reduce<Record<UiStatus, Appointment[]>>((acc, item) => {
      const key = item.status;
      if (!acc[key]) acc[key] = [];
      acc[key].push(item);
      return acc;
    }, {} as Record<UiStatus, Appointment[]>);
  }, [appointments]);

  const formatStatusInfo = (status: UiStatus) => {
    const meta = HISTORY_STATUS_META[status];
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
      tone: "green" as ChipTone,
      badge: statusLabel[status],
      defaultReason: undefined,
    };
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

  const getPatientsLabel = (appointment: Appointment) => {
    if (appointment.patients?.length) {
      return appointment.patients
        .map((p) => `${p.fullName || "—"}${p.relationship ? ` (${p.relationship})` : ""}`)
        .join(", ");
    }
    return appointment.patientName || "—";
  };

  const openDetail = useCallback(
    async (appointment: Appointment) => {
      const requestId = ++detailRequestRef.current;
      setDetailAppointment(appointment);
      setShowDetail(true);
      setDetailLoading(true);
      setDetailError(null);
      setEmrError(null);
      setEmrLoading(false);
      setPrescriptions([]);
      setMedicalRecords([]);
      try {
        const [res, emrRes] = await Promise.all([
          getPrescriptionsByAppointment(appointment.id),
          getEmrByAppointment(appointment.id),
        ]);
        if (requestId !== detailRequestRef.current) return;
        if (res.ok && res.data) {
          setPrescriptions(res.data);
        } else {
          setDetailError(res.error || "Không thể tải đơn thuốc.");
        }
        if (emrRes.ok && emrRes.data) {
          setMedicalRecords(emrRes.data);
        } else {
          setEmrError(emrRes.error || "Không thể tải kết quả khám bệnh (EMR).");
        }
      } catch (err) {
        if (requestId !== detailRequestRef.current) return;
        const message =
          err instanceof Error ? err.message : "Không thể tải đơn thuốc.";
        setDetailError(message);
      } finally {
        if (requestId === detailRequestRef.current) setDetailLoading(false);
      }
    },
    []
  );

  const retryLoadEmr = useCallback(async () => {
    if (!detailAppointment) return;
    const requestId = detailRequestRef.current;
    setEmrLoading(true);
    setEmrError(null);
    try {
      const emrRes = await getEmrByAppointment(detailAppointment.id);
      if (requestId !== detailRequestRef.current) return;
      if (emrRes.ok && emrRes.data) {
        setMedicalRecords(emrRes.data);
      } else {
        setEmrError(emrRes.error || "Không thể tải kết quả khám bệnh (EMR).");
      }
    } catch (err) {
      if (requestId !== detailRequestRef.current) return;
      setEmrError(
        err instanceof Error ? err.message : "Không thể tải kết quả khám bệnh (EMR)."
      );
    } finally {
      if (requestId === detailRequestRef.current) setEmrLoading(false);
    }
  }, [detailAppointment]);

  const closeDetail = () => {
    detailRequestRef.current += 1;
    setShowDetail(false);
    setDetailAppointment(null);
    setDetailError(null);
    setEmrError(null);
    setEmrLoading(false);
    setPrescriptions([]);
    setMedicalRecords([]);
    setDetailLoading(false);
  };

  return (
    <>
      <div className="patient-page">
        <header className="patient-header">
          <h1>Lịch sử khám</h1>
          <p>Tra cứu các lịch hẹn đã hoàn thành hoặc đã hủy.</p>
          {error && !loading && (
            <Alert variant="danger" className="mt-3" onClose={() => setError(null)} dismissible>
              {error}
            </Alert>
          )}
        </header>

        <section className="patient-body">
          {loading ? (
            <div className="patient-card">
              <div className="patient-loading">
                <Spinner animation="border" size="sm" />
                Đang tải lịch sử khám...
              </div>
            </div>
          ) : appointments.length === 0 ? (
            <div className="patient-card">
              <div className="patient-placeholder">
                <strong>Chưa có lịch sử khám.</strong>
                Các lịch hẹn đã hoàn thành hoặc hủy sẽ hiển thị tại đây.
              </div>
            </div>
          ) : (
            historyStatusOrder.map((status) => {
              const list = grouped[status] ?? [];
              if (!list.length) return null;
              const info = formatStatusInfo(status);
              return (
                <div key={status} className="patient-card">
                  <div className="patient-card__header">
                    <div>
                      <h2 className="patient-card__title mb-0">{info.title}</h2>
                      {info.description && <p className="patient-card__subtitle">{info.description}</p>}
                    </div>
                    <div className={`patient-status-chip tone-${info.tone}`}>
                      <span className="patient-status-chip__dot" />
                      {info.badge}
                    </div>
                  </div>
                  <div className="patient-appointment-list">
                    {list.map((item) => (
                      <div key={item.id} className="patient-appointment-item">
                        <div className="patient-appointment-title">
                          {item.reason?.trim() || info.defaultReason || "Lịch hẹn"}
                        </div>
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
                            <span className="patient-appointment-label">Chuyên khoa</span>
                            <span className="patient-appointment-value">{item.specialtyName || "—"}</span>
                          </div>
                        </div>
                        {item.patients?.length ? (
                          <div className="patient-appointment-extra">
                            <strong>Hồ sơ khám:</strong> {getPatientsLabel(item)}
                          </div>
                        ) : null}
                        <div className="patient-appointment-actions">
                          <Button variant="outline-primary" size="sm" onClick={() => openDetail(item)}>
                            Xem chi tiết
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </section>
      </div>

      <Modal show={showDetail} onHide={closeDetail} centered size="lg">
        <Modal.Header closeButton={!detailLoading}>
          <Modal.Title>
            {detailAppointment ? `Chi tiết lịch hẹn #${detailAppointment.appointmentNo || detailAppointment.id}` : "Chi tiết lịch hẹn"}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {detailAppointment ? (
            <>
              <div className="patient-detail-grid mb-3">
                <div>
                  <strong>Ngày:</strong> {formatDate(detailAppointment.appointmentDate)}
                </div>
                <div>
                  <strong>Giờ:</strong> {formatTime(detailAppointment.appointmentTime)}
                </div>
                <div>
                  <strong>Bác sĩ:</strong> {detailAppointment.doctorName || "—"}
                </div>
                <div>
                  <strong>Chuyên khoa:</strong> {detailAppointment.specialtyName || "—"}
                </div>
                <div>
                  <strong>Lý do khám:</strong>{" "}
                  {detailAppointment.reason?.trim() || "Không có"}
                </div>
                <div>
                  <strong>Trạng thái:</strong> {statusLabel[detailAppointment.status]}
                </div>
              </div>

              {detailAppointment.patients?.length ? (
                <div className="patient-appointment-extra mb-3">
                  <strong>Hồ sơ khám:</strong> {getPatientsLabel(detailAppointment)}
                </div>
              ) : null}

              {emrError && !detailLoading && (
                <Alert variant="warning" className="mb-3 d-flex justify-content-between align-items-center gap-2">
                  <span>{emrError}</span>
                  <Button
                    size="sm"
                    variant="outline-warning"
                    disabled={emrLoading}
                    onClick={() => void retryLoadEmr()}
                  >
                    {emrLoading ? "Đang tải..." : "Thử lại"}
                  </Button>
                </Alert>
              )}

              {medicalRecords.length > 0 && (
                <div className="mb-3 p-3 border rounded bg-light">
                  <h6 className="fw-bold mb-2">Kết quả khám bệnh (EMR)</h6>
                  {medicalRecords.map((rec) => (
                    <div key={rec.id} className="small mb-2">
                      {(detailAppointment.patients?.length ?? 0) > 1 && (
                        <div className="fw-bold text-primary">
                          #{rec.patientIndex + 1}. {rec.patientName || "Bệnh nhân"}
                        </div>
                      )}
                      <div>
                        <strong>Chẩn đoán:</strong>{" "}
                        {rec.icd10Code ? `[${rec.icd10Code}] ` : ""}
                        {rec.diagnosis || rec.icd10Name || "—"}
                      </div>
                      {rec.treatmentPlan && (
                        <div>
                          <strong>Hướng xử trí & lời dặn:</strong> {rec.treatmentPlan}
                        </div>
                      )}
                      {rec.noPrescriptionNeeded && (
                        <div className="text-success">
                          Khám tư vấn không cần kê thuốc
                          {rec.noPrescriptionReason ? `: ${rec.noPrescriptionReason}` : ""}
                        </div>
                      )}
                      {rec.followUpDate && (
                        <div>
                          <strong>Ngày tái khám:</strong> {formatDate(rec.followUpDate)}
                          {rec.followUpInstructions ? ` — ${rec.followUpInstructions}` : ""}
                        </div>
                      )}
                      {rec.labAttachments?.length > 0 && (
                        <div className="mt-1">
                          <strong>Tài liệu đính kèm:</strong>{" "}
                          {rec.labAttachments.map((att, idx) => (
                            <a
                              key={idx}
                              href={att.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="me-2"
                            >
                              {att.title}
                            </a>
                          ))}
                        </div>
                      )}
                      {rec.addenda?.length > 0 && (
                        <div className="mt-1">
                          <strong>Bổ sung sau khám:</strong>
                          <ul className="mb-0 ps-3">
                            {rec.addenda.map((ad, idx) => (
                              <li key={idx}>
                                <strong>{ad.reason}:</strong> {ad.content}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div>
                <div className="d-flex justify-content-between align-items-center mb-2">
                  <h5 className="mb-0">Đơn thuốc</h5>
                  {prescriptions.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline-info"
                      onClick={() => {
                        setPrintPatientIndex(prescriptions[0]?.patientIndex ?? 0);
                        setShowPrint(true);
                      }}
                    >
                      Xem & In đơn TT 52 / Tải PDF
                    </Button>
                  )}
                </div>
                {detailLoading ? (
                  <div className="d-flex align-items-center gap-2">
                    <Spinner animation="border" size="sm" />
                    Đang tải đơn thuốc...
                  </div>
                ) : detailError ? (
                  <Alert variant="danger" className="mt-2">
                    {detailError}
                  </Alert>
                ) : prescriptions.length === 0 ? (
                  <div className="text-muted">Không có đơn thuốc.</div>
                ) : (
                  <div className="patient-prescription-list">
                    {prescriptions.map((prescription) => (
                      <div key={prescription.id} className="patient-prescription-item">
                        <div className="d-flex justify-content-between align-items-center">
                          <div>
                            <strong>Thuốc:</strong> {prescription.medicineName || "—"}
                            {prescription.strength ? ` (${prescription.strength})` : ""}
                          </div>
                          <div className="d-flex gap-1">
                            {(detailAppointment.patients?.length ?? 0) > 1 && prescription.patientName && (
                              <Badge bg="primary">{prescription.patientName}</Badge>
                            )}
                            <Badge bg="secondary">v{prescription.version ?? 1}</Badge>
                            {prescription.isAmendment && (
                              <Badge bg="warning" text="dark">Bổ sung</Badge>
                            )}
                          </div>
                        </div>
                        {prescription.activeIngredient && (
                          <div className="small text-muted">
                            <strong>Hoạt chất:</strong> {prescription.activeIngredient}
                            {prescription.dosageForm ? ` · ${prescription.dosageForm}` : ""}
                          </div>
                        )}
                        <div>
                          <strong>Liều lượng:</strong> {prescription.dose || prescription.dosage || "—"}
                          {prescription.frequency ? ` (${prescription.frequency})` : ""}
                          {prescription.route ? ` · Đường dùng: ${prescription.route}` : ""}
                        </div>
                        <div>
                          <strong>Thời gian:</strong>{" "}
                          {prescription.durationDays
                            ? `${prescription.durationDays} ngày`
                            : prescription.duration || "—"}
                          {prescription.quantity ? ` · Tổng SL: ${prescription.quantity}` : ""}
                        </div>
                        {prescription.instructions && (
                          <div>
                            <strong>Hướng dẫn:</strong> {prescription.instructions}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="d-flex align-items-center gap-2">
              <Spinner animation="border" size="sm" />
              Đang tải chi tiết...
            </div>
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" onClick={closeDetail} disabled={detailLoading}>
            Đóng
          </Button>
        </Modal.Footer>
      </Modal>
      <PrescriptionPrintModal
        show={showPrint}
        onHide={() => setShowPrint(false)}
        appointmentId={detailAppointment?.id ?? null}
        patientIndex={printPatientIndex}
      />
    </>
  );
}

