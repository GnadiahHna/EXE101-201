// src/pages/doctor/DoctorAppointment.tsx
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import {
  Button,
  Col,
  Form,
  InputGroup,
  Modal,
  Row,
  Stack,
  Table,
} from "react-bootstrap";

import {
  toISODateInput,
  paginate,
  type Appointment,
  fetchByShifts,
  fetchDetail,
  formatIntakeSummaryNarrative,
  startAppointment as apiStartAppointment,
  completeAppointment as apiCompleteAppointment,
  cancelAppointment,
  rescheduleAppointment,
} from "../../api/appointment";
import { getPrescriptionsByAppointment, type Prescription as PrescriptionType } from "../../api/prescription";
import { getEmrByAppointment, type MedicalRecord } from "../../api/emr";
import EmrRecordModal from "../../components/emr/EmrRecordModal";
import PrescriptionPrintModal from "../../components/prescription/PrescriptionPrintModal";

import AppointmentStatus from "../../components/appointment/AppointmentStatus";
import type { UiStatus } from "../../components/appointment/AppointmentStatus";
import { normStatus, STATUS_OPTIONS, statusLabel, statusTone } from "../../components/appointment/AppointmentStatus";

import { fetchMyShifts, fetchShiftsByDoctorAndDate, type DoctorShift, type DoctorShiftSlot } from "../../api/shift";
import { extractAppointmentAllergies } from "../../utils/appointmentAllergies";
import "../../styles/appointmentlist.css";
import Paging from "../../components/common/Paging";

/* ============================== Component ============================== */
export default function DoctorAppointment() {
  const navigate = useNavigate();
  
  // Filters
  const [date, setDate] = useState<string>(() => toISODateInput(new Date()));
  const [status, setStatus] = useState<UiStatus | "ALL">("ALL");
  const [search, setSearch] = useState<string>("");

  // Data
  const [shifts, setShifts] = useState<DoctorShift[]>([]);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>("");

  // Modal
  const [viewItem, setViewItem] = useState<Appointment | null>(null);
  const [rxState, setRxState] = useState<{
    appointmentId: number | null;
    loading: boolean;
    loaded: boolean;
    records: PrescriptionType[];
  }>({ appointmentId: null, loading: false, loaded: false, records: [] });
  const [emrState, setEmrState] = useState<{
    appointmentId: number | null;
    loading: boolean;
    loaded: boolean;
    error: string | null;
    records: MedicalRecord[];
  }>({ appointmentId: null, loading: false, loaded: false, error: null, records: [] });
  const [detailReloadNonce, setDetailReloadNonce] = useState<number>(0);
  const activeViewItemIdRef = useRef<number | null>(null);
  const detailLoadReqRef = useRef<number>(0);
  const [showEmrModal, setShowEmrModal] = useState<boolean>(false);
  const [showPrintModal, setShowPrintModal] = useState<boolean>(false);
  const [printPatientIndex, setPrintPatientIndex] = useState<number>(0);
  const [loadingSummary, setLoadingSummary] = useState<boolean>(false);
  const [showRawIntake, setShowRawIntake] = useState<boolean>(false);
  const [staleSummaryNotice, setStaleSummaryNotice] = useState<boolean>(false);
  const [intakeSummary, setIntakeSummary] = useState<{ summary?: string; bullets?: string[]; verifiedDisclaimer?: string; source?: string; generatedAt?: string } | null>(null);

  // Reschedule Modal
  type DoctorShiftWithSlots = DoctorShift & { availableSlotsCount?: number };
  const [showRescheduleModal, setShowRescheduleModal] = useState<boolean>(false);
  const [rescheduleAppointmentId, setRescheduleAppointmentId] = useState<number | null>(null);
  const [rescheduleDoctorId, setRescheduleDoctorId] = useState<number | null>(null);
  const [availableShifts, setAvailableShifts] = useState<DoctorShiftWithSlots[]>([]);
  const [selectedShiftId, setSelectedShiftId] = useState<number | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState<string>(() => toISODateInput(new Date()));
  const [loadingShifts, setLoadingShifts] = useState<boolean>(false);
  const [rescheduleReason, setRescheduleReason] = useState<string>("Bác sĩ điều chỉnh lịch hẹn");

  // Cancel Modal
  const [showCancelModal, setShowCancelModal] = useState<boolean>(false);
  const [cancelAppointmentId, setCancelAppointmentId] = useState<number | null>(null);
  const [cancelReason, setCancelReason] = useState<string>("Bác sĩ bận lịch đột xuất");

  // Paging (nếu muốn hiển thị nhiều trang, bạn có thể bật Paging bên dưới)
  const [page, setPage] = useState<number>(1);
  const pageSize = 10;

  /* ---- Load shifts theo ngày ---- */
  useEffect(() => {
    (async () => {
      try {
        const list = await fetchMyShifts(undefined, date);
        setShifts(list || []);
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : "Failed to load shifts";
        setError(message);
        setShifts([]);
      }
    })();
  }, [date]);

  /* ---- Load appointments theo shifts trong ngày ---- */
  useEffect(() => {
    (async () => {
      setLoading(true);
      setError("");
      try {
        if (!shifts || shifts.length === 0) {
          setAppointments([]);
          setLoading(false);
          return;
        }
        const shiftIds = shifts.map((s) => s.id);
        const res = await fetchByShifts(shiftIds);
        if (res.ok && res.data) {
          setAppointments(res.data);
          setPage(1);
        } else {
          setError(res.error || "Failed to load appointments");
          setAppointments([]);
        }
      } catch (e: unknown) {
        const message =
          e instanceof Error ? e.message : "Failed to load appointments";
        setError(message);
        setAppointments([]);
      } finally {
        setLoading(false);
      }
    })();
  }, [shifts]);

  const viewItemId = viewItem?.id ?? null;

  const selectViewItem = (item: Appointment | null) => {
    detailLoadReqRef.current += 1;
    activeViewItemIdRef.current = item?.id ?? null;
    setViewItem(item);
    setShowEmrModal(false);
    setShowPrintModal(false);
    if (!item) {
      setRxState({ appointmentId: null, loading: false, loaded: false, records: [] });
      setEmrState({ appointmentId: null, loading: false, loaded: false, error: null, records: [] });
    } else {
      setRxState({ appointmentId: item.id, loading: true, loaded: false, records: [] });
      setEmrState({ appointmentId: item.id, loading: true, loaded: false, error: null, records: [] });
    }
  };

  useEffect(() => {
    activeViewItemIdRef.current = viewItemId;
  }, [viewItemId]);

  const currentPrescriptions = rxState.appointmentId === viewItemId ? rxState.records : [];
  const addedPrescription =
    viewItemId !== null &&
    rxState.appointmentId === viewItemId &&
    rxState.loaded &&
    rxState.records.length > 0;
  const currentEmrRecords = emrState.appointmentId === viewItemId ? emrState.records : [];
  const emrLoading =
    viewItemId !== null && (emrState.appointmentId !== viewItemId || emrState.loading);
  const emrLoadError = emrState.appointmentId === viewItemId ? emrState.error : null;
  const emrReady =
    viewItemId !== null &&
    emrState.appointmentId === viewItemId &&
    emrState.loaded &&
    !emrState.loading &&
    !emrState.error;

  /* ---- Reload prescriptions & EMR when viewItem modal is opened ---- */
  useEffect(() => {
    if (viewItemId === null) return;
    let cancelled = false;
    const reqId = ++detailLoadReqRef.current;
    (async () => {
      setRxState({ appointmentId: viewItemId, loading: true, loaded: false, records: [] });
      setEmrState({
        appointmentId: viewItemId,
        loading: true,
        loaded: false,
        error: null,
        records: [],
      });
      try {
        const [presRes, emrRes] = await Promise.all([
          getPrescriptionsByAppointment(viewItemId),
          getEmrByAppointment(viewItemId),
        ]);
        if (
          cancelled ||
          reqId !== detailLoadReqRef.current ||
          activeViewItemIdRef.current !== viewItemId
        ) {
          return;
        }
        if (presRes.ok && presRes.data) {
          setRxState({
            appointmentId: viewItemId,
            loading: false,
            loaded: true,
            records: presRes.data,
          });
        } else {
          setRxState({ appointmentId: viewItemId, loading: false, loaded: false, records: [] });
        }
        if (emrRes.ok && emrRes.data) {
          setEmrState({
            appointmentId: viewItemId,
            loading: false,
            loaded: true,
            error: null,
            records: emrRes.data,
          });
        } else {
          setEmrState({
            appointmentId: viewItemId,
            loading: false,
            loaded: false,
            error: emrRes.error || "Không thể tải hồ sơ bệnh án (EMR).",
            records: [],
          });
        }
      } catch (err) {
        if (
          cancelled ||
          reqId !== detailLoadReqRef.current ||
          activeViewItemIdRef.current !== viewItemId
        ) {
          return;
        }
        setRxState({ appointmentId: viewItemId, loading: false, loaded: false, records: [] });
        setEmrState({
          appointmentId: viewItemId,
          loading: false,
          loaded: false,
          error:
            err instanceof Error ? err.message : "Không thể tải hồ sơ bệnh án (EMR).",
          records: [],
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [viewItemId, detailReloadNonce]);

  /* ---- Client filters ---- */
  const filtered = useMemo(() => {
    let list = [...appointments];

    if (status !== "ALL") {
      list = list.filter((x) => normStatus(x.status) === status);
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter((x) => (x.patientName || "").toLowerCase().includes(q));
    }
    return list;
  }, [appointments, status, search]);

  const paged = useMemo(() => paginate(filtered, page, pageSize), [filtered, page]);

  /* ---- Actions in modal ---- */
  const startAppointment = async (id: number) => {
    setLoading(true);
    setError("");
    try {
      const res = await apiStartAppointment(id);
      if (res.ok) {
        if (res.data) {
          activeViewItemIdRef.current = res.data.id;
          setViewItem(res.data);
          setAppointments((current) => current.map((item) => item.id === id ? res.data! : item));
        }
        await reloadAfterAction();
        setDetailReloadNonce((n) => n + 1);
      } else {
        setError(res.error || "Failed to start appointment");
      }
    } catch (e: unknown) {
      const message =
        e instanceof Error ? e.message : "Failed to start appointment";
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const openPrescriptionModal = (mode: boolean | "amend" = false, patientIndex = 0) => {
    if (!viewItem) return;
    const params = new URLSearchParams();
    if (mode === "amend") params.set("amend", "true");
    else if (mode) params.set("edit", "true");
    if (patientIndex > 0) params.set("patientIndex", String(patientIndex));
    const qs = params.toString();
    navigate(`/doctor/appointment/${viewItem.id}/prescription${qs ? `?${qs}` : ""}`);
  };

  const hasCompletableEmr =
    emrReady &&
    currentEmrRecords.some(
      (rec) => Boolean(rec.noPrescriptionNeeded) || Boolean(rec.diagnosis?.trim())
    );

  const completeAppointment = async (id: number) => {
    setLoading(true);
    setError("");
    try {
      const res = await apiCompleteAppointment(id);
      if (res.ok) {
        await reloadAfterAction();
        selectViewItem(null);
      } else {
        setError(res.error || "Failed to complete appointment");
      }
    } catch (e: unknown) {
      const message =
        e instanceof Error ? e.message : "Failed to complete appointment";
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const reloadAfterAction = async () => {
    // reload toàn bộ danh sách theo ngày hiện tại
    if (!shifts || shifts.length === 0) return;
    setLoading(true);
    try {
      const shiftIds = shifts.map((s) => s.id);
      const res = await fetchByShifts(shiftIds);
      if (res.ok && res.data) {
        setAppointments(res.data);
      }
    } finally {
      setLoading(false);
    }
  };

  /* ---- Cancel appointment by Doctor ---- */
  const handleOpenCancelModal = (id: number) => {
    setCancelAppointmentId(id);
    setCancelReason("Bác sĩ bận lịch đột xuất");
    setShowCancelModal(true);
  };

  const handleConfirmCancel = async () => {
    if (!cancelAppointmentId) return;
    if (!cancelReason.trim()) {
      setError("Vui lòng nhập lý do hủy lịch hẹn.");
      return;
    }
    setLoading(true);
    const res = await cancelAppointment(cancelAppointmentId, cancelReason.trim());
    if (res.ok) {
      await reloadAfterAction();
      setShowCancelModal(false);
      setCancelAppointmentId(null);
      selectViewItem(null);
    } else {
      setError(res.error || "Hủy lịch hẹn thất bại.");
    }
    setLoading(false);
  };

  /* ---- Reschedule appointment by Doctor ---- */
  const loadAvailableShifts = async (targetDate: string, docId?: number) => {
    setLoadingShifts(true);
    setError("");
    try {
      const list = docId
        ? await fetchShiftsByDoctorAndDate(docId, targetDate)
        : await fetchMyShifts(undefined, targetDate);

      const mapped = (list || []).map((s) => {
        const rawSlots = Array.isArray(s.slots) ? (s.slots as DoctorShiftSlot[]) : [];
        const availableCount = rawSlots.filter((slot) => {
          const st = (slot.status ?? slot.slotStatus ?? "").toUpperCase();
          return st === "AVAILABLE" || st === "FREE";
        }).length;
        return {
          ...s,
          slots: rawSlots,
          availableSlotsCount: availableCount,
        };
      });
      setAvailableShifts(mapped);
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Failed to load available shifts";
      setError(message);
      setAvailableShifts([]);
    } finally {
      setLoadingShifts(false);
    }
  };

  const handleOpenReschedule = async (id: number) => {
    setError("");
    setRescheduleAppointmentId(id);
    setSelectedShiftId(null);
    setRescheduleDate(date);
    setRescheduleReason("Bác sĩ điều chỉnh lịch hẹn");
    setShowRescheduleModal(true);
    setLoading(true);

    try {
      const detailRes = await fetchDetail(id);
      let docId = detailRes.data?.doctorId;
      if (!docId) {
        const appt = appointments.find((a) => a.id === id);
        docId = appt?.doctorId;
      }
      if (docId) {
        setRescheduleDoctorId(docId);
        await loadAvailableShifts(date, docId);
      } else {
        await loadAvailableShifts(date);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Không thể tải thông tin appointment";
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  const handleReschedule = async () => {
    if (!rescheduleAppointmentId || !selectedShiftId) {
      setError("Vui lòng chọn ca trực mới để dời lịch");
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await rescheduleAppointment(rescheduleAppointmentId, selectedShiftId, undefined, rescheduleReason);
      if (res.ok) {
        await reloadAfterAction();
        setShowRescheduleModal(false);
        selectViewItem(null);
        setRescheduleAppointmentId(null);
        setSelectedShiftId(null);
        setRescheduleDoctorId(null);
      } else {
        setError(res.error || "Điều chỉnh lịch hẹn thất bại");
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Điều chỉnh lịch hẹn thất bại";
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  /* ============================== Render ============================== */
  return (
    <div className="recep-wrap">
      {/* ---- Filter Bar ---- */}
      <Row className="filters g-2">
        <Col lg={3} md={6}>
          <Form.Label>Status</Form.Label>
          <Form.Select
            value={status}
            onChange={(e) => setStatus(e.target.value as UiStatus | "ALL")}
          >
            <option value="ALL">All</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {statusLabel[s]}
              </option>
            ))}
          </Form.Select>
        </Col>

        <Col lg={3} md={6}>
          <Form.Label>Date</Form.Label>
          <Form.Control type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Col>

        <Col lg={6} md={12}>
          <Form.Label>Search</Form.Label>
          <InputGroup>
            <Form.Control
              placeholder="Search by patient name…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Button variant="outline-secondary" onClick={() => setSearch("")}>
              Clear
            </Button>
          </InputGroup>
        </Col>
      </Row>

      {error && <div className="text-danger mt-2 mb-2">{error}</div>}

      {/* ---- Legend ---- */}
      <div className="legend justify-content-end mt-2">
        {STATUS_OPTIONS.map((s) => (
          <LegendDot key={s} tone={statusTone[s]} label={statusLabel[s]} />
        ))}
      </div>

      {/* ---- Table ---- */}
      <div className="table-card">
        <div className="table-title">
          <h6>My Appointments</h6>
        </div>

        <Table responsive hover className="appt-table align-middle">
          <thead>
            <tr>
              <th>DATE</th>
              <th>TIME</th>
              <th>PATIENT</th>
              <th>STATUS</th>
              <th>ACTION</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={5}>Loading...</td>
              </tr>
            )}
            {!loading && paged.length === 0 && (
              <tr>
                <td colSpan={5}>No appointments</td>
              </tr>
            )}
            {paged.map((a) => (
              <tr key={a.id} className="row-item">
                <td>{a.appointmentDate}</td>
                <td>{a.appointmentTime}</td>
                <td>{a.patientName || "N/A"}</td>
                <td>
                  <AppointmentStatus status={normStatus(a.status)} withBadge />
                </td>
                <td>
                  <Button
                    size="sm"
                    variant="outline-primary"
                    onClick={() => {
                      if (a.intakeSummaryDoc?.stale) {
                        // Do not hide fresh profile allergies behind an outdated cached summary
                        setIntakeSummary(null);
                        setStaleSummaryNotice(true);
                        setShowRawIntake(true);
                      } else if (
                        a.intakeSummaryDoc &&
                        ((a.intakeSummaryDoc.bullets?.length ?? 0) > 0 || a.intakeSummaryDoc.narrative)
                      ) {
                        setIntakeSummary({
                          summary:
                            formatIntakeSummaryNarrative(a.intakeSummaryDoc.narrative) ??
                            a.intakeSummary ??
                            undefined,
                          bullets: a.intakeSummaryDoc.bullets,
                          source: a.intakeSummaryDoc.source,
                          generatedAt: a.intakeSummaryDoc.generatedAt ?? undefined,
                        });
                        setStaleSummaryNotice(false);
                        setShowRawIntake(false);
                      } else if (a.intakeSummary) {
                        setIntakeSummary({ summary: a.intakeSummary });
                        setStaleSummaryNotice(false);
                        setShowRawIntake(false);
                      } else {
                        setIntakeSummary(null);
                        setStaleSummaryNotice(false);
                        setShowRawIntake(false);
                      }
                      selectViewItem(a);
                    }}
                  >
                    View
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </Table>

        <Paging total={filtered.length} page={page} pageSize={pageSize} onChange={setPage} />
       
      </div>

      {/* ---- Modal (Detail + Actions) ---- */}
      <Modal show={!!viewItem} onHide={() => selectViewItem(null)} centered size="lg">
        <Modal.Header closeButton>
          <Modal.Title>Chi tiết lịch hẹn #{viewItem?.appointmentNo || viewItem?.id}</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {viewItem && (() => {
            const allergySummary = extractAppointmentAllergies(viewItem);
            const primaryIntake = viewItem.intake ?? viewItem.patients?.[0]?.intake ?? null;
            const patientsList = Array.isArray(viewItem.patients) ? viewItem.patients : [];

            return (
            <div className="detail-grid">
              <Detail label="Ngày khám">{viewItem.appointmentDate}</Detail>
              <Detail label="Giờ khám">{viewItem.appointmentTime}</Detail>
              <Detail label="Bệnh nhân">
                <div>
                  <strong>{viewItem.patientName}</strong>
                  {patientsList.length > 1 && (
                    <span className="badge bg-primary-subtle text-primary ms-2">
                      {patientsList.length} người khám
                    </span>
                  )}
                </div>
              </Detail>
              {patientsList.length > 1 && (
                <div className="col-12 mt-2 p-2 rounded bg-light border">
                  <div className="small fw-bold text-secondary mb-1">Danh sách người khám:</div>
                  <div className="d-flex flex-column gap-1">
                    {patientsList.map((p, idx) => (
                      <div key={idx} className="small d-flex justify-content-between align-items-center py-1 border-bottom border-light">
                        <span>
                          <strong>{idx + 1}. {p.fullName}</strong> ({p.gender === 'Male' ? 'Nam' : p.gender === 'Female' ? 'Nữ' : 'Khác'})
                          {p.relationship ? ` - Mối quan hệ: ${p.relationship}` : ''}
                        </span>
                        <span className="text-muted">{p.phoneNumber || ''}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <Detail label="Hình thức">
                {viewItem.type ? (
                  <span className={`badge ${viewItem.type === "ONLINE" ? "bg-info" : "bg-secondary"}`}>
                    {viewItem.type === "ONLINE" ? "Online" : "Offline"}
                  </span>
                ) : (
                  "—"
                )}
              </Detail>
              <Detail label="Trạng thái">
                <AppointmentStatus status={normStatus(viewItem.status)} withBadge={false} />
              </Detail>
              {viewItem.reason && <Detail label="Lý do khám">{viewItem.reason}</Detail>}

              {/* Patient Intake Information Card */}
              <div className="mt-3 p-3 border rounded-3 bg-light shadow-sm">
                <div className="d-flex justify-content-between align-items-center mb-2 pb-2 border-bottom">
                  <div className="d-flex align-items-center gap-2 flex-wrap">
                    <h6 className="mb-0 fw-bold text-dark">📋 Thông tin Tiền khám</h6>
                    {/* Cảnh báo dị ứng nổi bật ngay tiêu đề nếu bất kỳ người khám nào có dị ứng */}
                    {allergySummary.hasAnyAllergy && (
                      <span className="badge bg-danger-subtle text-danger border border-danger small px-2 py-1">
                        ⚠️ Dị ứng: {allergySummary.allAllergies.join(", ")}
                      </span>
                    )}
                  </div>
                  <div className="d-flex align-items-center gap-2">
                    <Button
                      size="sm"
                      variant={intakeSummary ? "outline-secondary" : "primary"}
                      disabled={loadingSummary}
                      className="py-1 px-2.5 fw-medium d-flex align-items-center gap-1"
                      onClick={async () => {
                        if (!viewItem) return;
                        setLoadingSummary(true);
                        try {
                          const regenerateParam = intakeSummary || staleSummaryNotice ? "?regenerate=true" : "";
                          const res = await (await import("../../api/http")).http.post(
                            `/doctor/appointments/${viewItem.id}/intake-summary${regenerateParam}`
                          );
                          const payload = res.data?.data || res.data;
                          setIntakeSummary({
                            summary:
                              formatIntakeSummaryNarrative(payload?.narrative) ??
                              (typeof payload?.summary === "string" ? payload.summary : undefined),
                            bullets: Array.isArray(payload?.bullets) ? payload.bullets : undefined,
                            source: typeof payload?.source === "string" ? payload.source : undefined,
                            generatedAt: typeof payload?.generatedAt === "string" ? payload.generatedAt : undefined,
                          });
                          setStaleSummaryNotice(false);
                        } catch (err: any) {
                          alert(err.response?.data?.message || "Không thể tạo tóm tắt AI.");
                        } finally {
                          setLoadingSummary(false);
                        }
                      }}
                    >
                      {loadingSummary ? (
                        "Đang xử lý..."
                      ) : intakeSummary ? (
                        <>🔄 Tóm tắt lại</>
                      ) : (
                        <>✨ Tóm tắt tiền khám AI</>
                      )}
                    </Button>
                  </div>
                </div>

                {/* Cảnh báo nếu tóm tắt cũ không còn khớp dữ liệu dị ứng/hồ sơ mới nhất */}
                {staleSummaryNotice && !intakeSummary && (
                  <div className="alert alert-warning py-2 px-3 mb-2 small" role="alert">
                    Hồ sơ/dị ứng của bệnh nhân đã thay đổi sau lần tóm tắt trước. Đang hiển thị dữ liệu tiền khám mới nhất bên dưới — nhấn <strong>“Tóm tắt tiền khám AI”</strong> để tạo lại bản tóm tắt.
                  </div>
                )}

                {/* Khung Tóm tắt AI */}
                {intakeSummary ? (
                  <div>
                    <div className="alert alert-info py-2 px-3 mb-2 border-0 bg-info-subtle rounded-2">
                      <div className="d-flex justify-content-between align-items-center mb-2">
                        <span className="badge bg-primary text-white px-2 py-1">
                          {intakeSummary.source === "ai" ? "🤖 Tóm tắt AI" : "📋 Phân tích Quy tắc"}
                        </span>
                        <span className="text-secondary small fst-italic" style={{ fontSize: "12px" }}>
                          Bác sĩ cần xác minh trước khi khám
                        </span>
                      </div>
                      {intakeSummary.bullets && intakeSummary.bullets.length > 0 ? (
                        <ul className="mb-0 ps-3 small text-dark d-flex flex-column gap-1">
                          {intakeSummary.bullets.map((b: string, i: number) => (
                            <li key={i} className="line-height-base">{b}</li>
                          ))}
                        </ul>
                      ) : (
                        <div className="small text-dark">{intakeSummary.summary}</div>
                      )}
                    </div>
                    {/* Toggle đối chiếu văn bản gốc */}
                    <div className="text-end">
                      <Button
                        variant="link"
                        size="sm"
                        className="text-muted p-0 text-decoration-none small"
                        style={{ fontSize: "12px" }}
                        onClick={() => setShowRawIntake(!showRawIntake)}
                      >
                        {showRawIntake ? "▲ Thu gọn thông tin gốc" : "▼ Xem thông tin bệnh nhân nhập ban đầu"}
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* Thông tin tiền khám gốc (Hiển thị khi chưa có tóm tắt hoặc khi bác sĩ chủ động bấm xem) */}
                {(!intakeSummary || showRawIntake) && (
                  <div className={`small text-secondary ${intakeSummary ? "mt-2 pt-2 border-top" : ""}`}>
                    {patientsList.length > 1 ? (
                      <div className="d-flex flex-column gap-3">
                        {patientsList.map((p, idx) => {
                          const pIntake = p.intake ?? null;
                          const pAllergies = allergySummary.perPatient[idx]?.allergies ?? [];
                          return (
                            <div key={idx} className="p-2 border rounded bg-white">
                              <div className="d-flex justify-content-between align-items-center mb-1">
                                <span className="fw-bold text-dark">
                                  #{idx + 1}. {p.fullName} ({p.gender === "Male" ? "Nam" : p.gender === "Female" ? "Nữ" : "Khác"} - {p.relationship || "Chính chủ"})
                                </span>
                                {pAllergies.length > 0 && (
                                  <span className="badge bg-danger-subtle text-danger border border-danger px-1 py-0.5" style={{ fontSize: "11px" }}>
                                    ⚠️ {pAllergies.join(", ")}
                                  </span>
                                )}
                              </div>
                              <div className="row g-1 text-muted" style={{ fontSize: "12px" }}>
                                <div className="col-12">
                                  <strong>Triệu chứng:</strong> {pIntake?.symptoms || (idx === 0 ? viewItem.intake?.symptoms || viewItem.reason : "—")}
                                  {pIntake?.duration ? ` (${pIntake.duration})` : ""}
                                </div>
                                <div className="col-md-6">
                                  <strong>Dị ứng:</strong>{" "}
                                  <span className={pAllergies.length > 0 ? "text-danger fw-semibold" : ""}>
                                    {pAllergies.length > 0 ? pAllergies.join(", ") : "Chưa ghi nhận"}
                                  </span>
                                </div>
                                <div className="col-md-6">
                                  <strong>Bệnh lý:</strong>{" "}
                                  {pIntake?.medicalHistory && pIntake.medicalHistory.length > 0
                                    ? pIntake.medicalHistory.join(", ")
                                    : "—"}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="row g-2">
                        <div className="col-md-6">
                          <strong>Triệu chứng:</strong> {primaryIntake?.symptoms || viewItem.reason || "Chưa ghi nhận"}
                        </div>
                        <div className="col-md-6">
                          <strong>Thời gian xuất hiện:</strong> {primaryIntake?.duration || "—"}
                        </div>
                        <div className="col-md-6">
                          <strong>Dị ứng thuốc/thực phẩm:</strong>{" "}
                          <span className="text-danger fw-semibold">
                            {allergySummary.allAllergies.length > 0
                              ? allergySummary.allAllergies.join(", ")
                              : "Không có / Chưa ghi nhận"}
                          </span>
                        </div>
                        <div className="col-md-6">
                          <strong>Tiền sử bệnh lý:</strong>{" "}
                          {primaryIntake?.medicalHistory && primaryIntake.medicalHistory.length > 0
                            ? primaryIntake.medicalHistory.join(", ")
                            : "—"}
                        </div>
                        <div className="col-md-6">
                          <strong>Thuốc đang dùng:</strong> {primaryIntake?.currentMedications || "—"}
                        </div>
                        {(primaryIntake?.heightCm || primaryIntake?.weightKg) && (
                          <div className="col-md-6">
                            <strong>Thể trạng:</strong> Chiều cao: {primaryIntake?.heightCm || "—"} cm, Cân nặng: {primaryIntake?.weightKg || "—"} kg
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
              
              {/* EMR Summary */}
              <div className="mt-3 p-3 border rounded-3 bg-white">
                <div className="d-flex justify-content-between align-items-center mb-2">
                  <h6 className="mb-0 fw-bold">🩺 Hồ sơ bệnh án (EMR / ICD-10)</h6>
                  <Button
                    size="sm"
                    variant="outline-primary"
                    disabled={!emrReady}
                    onClick={() => setShowEmrModal(true)}
                  >
                    {normStatus(viewItem.status) === "COMPLETED"
                      ? "Xem / Bổ sung (Addendum)"
                      : currentEmrRecords.length > 0
                        ? "Sửa bệnh án (EMR)"
                        : "Ghi bệnh án (EMR)"}
                  </Button>
                </div>
                {emrLoading ? (
                  <div className="small text-muted">Đang tải hồ sơ bệnh án...</div>
                ) : emrLoadError ? (
                  <div className="alert alert-warning py-2 px-3 mb-0 small d-flex justify-content-between align-items-center gap-2">
                    <span>{emrLoadError}</span>
                    <Button
                      size="sm"
                      variant="outline-warning"
                      onClick={() => setDetailReloadNonce((n) => n + 1)}
                    >
                      Thử lại
                    </Button>
                  </div>
                ) : currentEmrRecords.length === 0 ? (
                  <div className="small text-muted">
                    Chưa có ghi nhận chẩn đoán / sinh hiệu. Bác sĩ có thể lưu bệnh án (hoặc chọn &ldquo;Khám tư vấn không cần kê thuốc&rdquo; để hoàn tất khám không đơn).
                  </div>
                ) : (
                  currentEmrRecords.map((rec) => (
                    <div key={rec.id} className="small border-top pt-2 mt-2">
                      {patientsList.length > 1 && (
                        <div className="fw-bold text-primary">
                          #{rec.patientIndex + 1}. {rec.patientName || "Bệnh nhân"}
                        </div>
                      )}
                      <div>
                        <strong>Chẩn đoán:</strong>{" "}
                        {rec.icd10Code ? `[${rec.icd10Code}] ` : ""}
                        {rec.diagnosis || rec.icd10Name || "Chưa ghi nhận"}
                      </div>
                      {rec.noPrescriptionNeeded && (
                        <div className="text-success fw-semibold">
                          ✓ Khám tư vấn không cần kê thuốc{rec.noPrescriptionReason ? `: ${rec.noPrescriptionReason}` : ""}
                        </div>
                      )}
                      {rec.followUpDate && (
                        <div><strong>Tái khám:</strong> {rec.followUpDate}</div>
                      )}
                      {rec.addenda?.length > 0 && (
                        <div className="text-muted">
                          Có {rec.addenda.length} ghi chú bổ sung sau hoàn tất (addendum).
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Display prescriptions if any */}
              {currentPrescriptions.length > 0 && (
                <div className="mt-3">
                  <div className="d-flex justify-content-between align-items-center mb-2">
                    <h6 className="mb-0">Đơn thuốc:</h6>
                    <Button
                      size="sm"
                      variant="outline-info"
                      onClick={() => {
                        setPrintPatientIndex(currentPrescriptions[0]?.patientIndex ?? 0);
                        setShowPrintModal(true);
                      }}
                    >
                      In / Tải PDF (TT 52)
                    </Button>
                  </div>
                  {currentPrescriptions.map((prescription, idx) => (
                    <div key={prescription.id || idx} className="border rounded p-3 mb-2">
                      <div className="d-flex justify-content-between align-items-center mb-1">
                        <div>
                          <strong>Tên thuốc:</strong> {prescription.medicineName || "-"}
                          {prescription.strength ? ` (${prescription.strength})` : ""}
                        </div>
                        <div className="d-flex gap-1 align-items-center">
                          {patientsList.length > 1 && (
                            <span className="badge bg-primary-subtle text-primary">
                              #{((prescription.patientIndex ?? 0) + 1)} {prescription.patientName || ""}
                            </span>
                          )}
                          <span className="badge bg-secondary">v{prescription.version ?? 1}</span>
                          {prescription.isAmendment && (
                            <span className="badge bg-warning text-dark">Bổ sung</span>
                          )}
                        </div>
                      </div>
                      {prescription.activeIngredient && (
                        <div className="small text-muted">
                          <strong>Hoạt chất:</strong> {prescription.activeIngredient}
                          {prescription.dosageForm ? ` · ${prescription.dosageForm}` : ""}
                        </div>
                      )}
                      {prescription.dosage && (
                        <div>
                          <strong>Liều lượng:</strong> {prescription.dose || prescription.dosage}
                          {prescription.frequency ? ` (${prescription.frequency})` : ""}
                          {prescription.route ? ` · ${prescription.route}` : ""}
                        </div>
                      )}
                      {prescription.duration && (
                        <div>
                          <strong>Thời gian dùng:</strong> {prescription.duration}
                          {prescription.quantity ? ` · Tổng SL: ${prescription.quantity}` : ""}
                        </div>
                      )}
                      {prescription.instructions && (
                        <div><strong>Hướng dẫn:</strong> {prescription.instructions}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
            );
          })()}
        </Modal.Body>
        <Modal.Footer>
          <Stack direction="horizontal" gap={2} className="ms-auto">
            {/* Action buttons based on status */}
            {viewItem && normStatus(viewItem.status) !== "COMPLETED" && (
              <>
                {/* CONFIRMED or RESCHEDULED: Doctor can Reschedule or Cancel */}
                {(normStatus(viewItem.status) === "CONFIRMED" || normStatus(viewItem.status) === "RESCHEDULED") && (
                  <>
                    <Button
                      variant="outline-secondary"
                      onClick={() => handleOpenReschedule(viewItem.id)}
                    >
                      Đổi lịch hẹn
                    </Button>
                    <Button
                      variant="outline-danger"
                      onClick={() => handleOpenCancelModal(viewItem.id)}
                    >
                      Hủy lịch
                    </Button>
                  </>
                )}

                {/* CHECK_IN -> Start examination or Reschedule/Cancel */}
                {normStatus(viewItem.status) === "CHECK_IN" && (
                  <>
                    <Button onClick={() => startAppointment(viewItem.id)}>Bắt đầu khám</Button>
                    <Button
                      variant="outline-secondary"
                      onClick={() => handleOpenReschedule(viewItem.id)}
                    >
                      Đổi lịch hẹn
                    </Button>
                    <Button
                      variant="outline-danger"
                      onClick={() => handleOpenCancelModal(viewItem.id)}
                    >
                      Hủy lịch
                    </Button>
                  </>
                )}

                {/* IN_PROGRESS -> EMR / Add/Edit Prescription -> Complete */}
                {normStatus(viewItem.status) === "IN_PROGRESS" && (
                  <>
                    <Button
                      variant="outline-dark"
                      disabled={!emrReady}
                      onClick={() => setShowEmrModal(true)}
                    >
                      Bệnh án (EMR)
                    </Button>
                    {addedPrescription ? (
                      <Button
                        variant="outline-primary"
                        onClick={() => openPrescriptionModal(true)}
                      >
                        Sửa đơn thuốc
                      </Button>
                    ) : (
                      <Button
                        variant="outline-secondary"
                        onClick={() => openPrescriptionModal(false)}
                      >
                        Thêm đơn thuốc
                      </Button>
                    )}
                    <Button
                      variant="success"
                      onClick={() => completeAppointment(viewItem.id)}
                      disabled={!addedPrescription && !hasCompletableEmr}
                    >
                      Hoàn thành khám
                    </Button>
                  </>
                )}
              </>
            )}
            
            {/* If completed, allow post-completion addendum / prescription amendment / TT52 print */}
            {viewItem && normStatus(viewItem.status) === "COMPLETED" && (
              <>
                <Button
                  variant="outline-dark"
                  size="sm"
                  disabled={!emrReady}
                  onClick={() => setShowEmrModal(true)}
                >
                  Bổ sung bệnh án
                </Button>
                <Button
                  variant="outline-warning"
                  size="sm"
                  onClick={() => openPrescriptionModal("amend")}
                >
                  Bổ sung đơn thuốc
                </Button>
                {currentPrescriptions.length > 0 && (
                  <Button
                    variant="outline-info"
                    size="sm"
                    onClick={() => {
                      setPrintPatientIndex(currentPrescriptions[0]?.patientIndex ?? 0);
                      setShowPrintModal(true);
                    }}
                  >
                    In / Tải PDF (TT 52)
                  </Button>
                )}
              </>
            )}
            <Button variant="secondary" onClick={() => selectViewItem(null)}>
              Đóng
            </Button>
          </Stack>
        </Modal.Footer>
      </Modal>

      {/* ---------- RESCHEDULE MODAL (Bác sĩ điều chỉnh lịch hẹn) ---------- */}
      <Modal
        show={showRescheduleModal}
        onHide={() => {
          setShowRescheduleModal(false);
          setSelectedShiftId(null);
          setRescheduleAppointmentId(null);
          setRescheduleDoctorId(null);
        }}
        centered
        size="lg"
      >
        <Modal.Header closeButton>
          <Modal.Title>Điều chỉnh lịch hẹn (Bác sĩ)</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {error && (
            <div className="alert alert-danger mb-3" role="alert">
              {error}
            </div>
          )}
          <div className="mb-3">
            <Form.Group className="mb-3">
              <Form.Label>
                <strong>Lý do điều chỉnh lịch hẹn (bắt buộc):</strong>
              </Form.Label>
              <Form.Control
                type="text"
                value={rescheduleReason}
                onChange={(e) => setRescheduleReason(e.target.value)}
                placeholder="Nhập lý do điều chỉnh..."
              />
            </Form.Group>

            <Form.Group className="mb-3">
              <Form.Label>
                <strong>Chọn ngày cho ca trực mới:</strong>
              </Form.Label>
              <Form.Control
                type="date"
                value={rescheduleDate}
                min={toISODateInput(new Date())}
                onChange={(e) => {
                  const newDate = e.target.value;
                  setRescheduleDate(newDate);
                  setSelectedShiftId(null);
                  if (rescheduleDoctorId) {
                    loadAvailableShifts(newDate, rescheduleDoctorId);
                  } else {
                    loadAvailableShifts(newDate);
                  }
                }}
              />
            </Form.Group>

            <Form.Group className="mb-3">
              <Form.Label>
                <strong>Chọn ca trực mới của bác sĩ:</strong>
              </Form.Label>
              {loadingShifts && <div>Đang tải danh sách ca trực...</div>}
              {!loadingShifts && availableShifts.length === 0 && (
                <div className="text-warning">
                  Không tìm thấy ca trực nào của bác sĩ trong ngày {rescheduleDate}. Vui lòng chọn ngày khác.
                </div>
              )}
              {!loadingShifts && availableShifts.length > 0 && (
                <Form.Select
                  value={selectedShiftId || ""}
                  onChange={(e) => setSelectedShiftId(Number(e.target.value) || null)}
                >
                  <option value="">-- Chọn ca trực --</option>
                  {availableShifts.map((shift) => (
                    <option key={shift.id} value={shift.id}>
                      {shift.doctorName || "Bác sĩ"} - {shift.shift} ({shift.startTime} - {shift.endTime})
                      {shift.availableSlotsCount !== undefined && shift.availableSlotsCount > 0 
                        ? ` - còn ${shift.availableSlotsCount} khung giờ trống`
                        : ""}
                    </option>
                  ))}
                </Form.Select>
              )}
            </Form.Group>
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Stack direction="horizontal" gap={2} className="ms-auto">
            <Button
              variant="outline-secondary"
              onClick={() => {
                setShowRescheduleModal(false);
                setSelectedShiftId(null);
                setRescheduleAppointmentId(null);
                setRescheduleDoctorId(null);
              }}
            >
              Hủy
            </Button>
            <Button
              variant="primary"
              onClick={handleReschedule}
              disabled={!selectedShiftId || loading || !rescheduleReason.trim()}
            >
              {loading ? "Đang xử lý..." : "Xác nhận đổi lịch"}
            </Button>
          </Stack>
        </Modal.Footer>
      </Modal>

      {/* ---------- CANCEL MODAL (Bác sĩ hủy lịch hẹn) ---------- */}
      <Modal
        show={showCancelModal}
        onHide={() => !loading && setShowCancelModal(false)}
        centered
      >
        <Modal.Header closeButton={!loading}>
          <Modal.Title>Xác nhận hủy lịch hẹn (Bác sĩ)</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p className="mb-2">
            Vui lòng nhập lý do hủy lịch hẹn (thông báo sẽ được gửi tới Lễ tân, Quản trị viên và Bệnh nhân):
          </p>
          <Form.Group className="mb-3">
            <Form.Label>Lý do hủy:</Form.Label>
            <Form.Control
              as="textarea"
              rows={3}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Nhập lý do hủy..."
              disabled={loading}
            />
          </Form.Group>
          <div className="d-flex flex-wrap gap-2">
            {[
              "Bác sĩ bận lịch đột xuất",
              "Bác sĩ tham gia hội chẩn khẩn",
              "Bệnh nhân yêu cầu đổi thời gian",
              "Bệnh nhân không đủ điều kiện thực hiện khám",
            ].map((sug) => (
              <Button
                key={sug}
                variant="outline-secondary"
                size="sm"
                onClick={() => setCancelReason(sug)}
                disabled={loading}
              >
                {sug}
              </Button>
            ))}
          </div>
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="secondary"
            onClick={() => setShowCancelModal(false)}
            disabled={loading}
          >
            Đóng
          </Button>
          <Button
            variant="danger"
            onClick={handleConfirmCancel}
            disabled={loading || !cancelReason.trim()}
          >
            {loading ? "Đang xử lý..." : "Xác nhận hủy lịch"}
          </Button>
        </Modal.Footer>
      </Modal>

      <EmrRecordModal
        show={showEmrModal && emrReady}
        onHide={() => setShowEmrModal(false)}
        appointment={viewItem}
        records={currentEmrRecords}
        readOnlyCompleted={viewItem ? normStatus(viewItem.status) === "COMPLETED" : false}
        onSaved={(saved) => {
          if (!saved || saved.appointmentId !== activeViewItemIdRef.current) return;
          setEmrState((prev) => {
            if (prev.appointmentId !== saved.appointmentId) return prev;
            const idx = prev.records.findIndex((r) => r.patientIndex === saved.patientIndex);
            if (idx !== -1 && (saved.version ?? 0) < (prev.records[idx].version ?? 0)) {
              return prev;
            }
            const nextRecords =
              idx === -1
                ? [...prev.records, saved]
                : prev.records.map((r, i) => (i === idx ? saved : r));
            return { ...prev, loaded: true, error: null, records: nextRecords };
          });
        }}
      />

      <PrescriptionPrintModal
        show={showPrintModal}
        onHide={() => setShowPrintModal(false)}
        appointmentId={viewItem?.id ?? null}
        patientIndex={printPatientIndex}
      />

    </div>
  );
}

/* ============================== Small Presentational ============================== */
function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="detail-item">
      <div className="detail-label">{label}</div>
      <div className="detail-value">{children}</div>
    </div>
  );
}

function LegendDot({
  tone,
  label,
}: {
  tone: "green" | "blue" | "purple" | "teal" | "red" | "gray";
  label: string;
}) {
  return (
    <div className="legend-item">
      <span className={`status-dot ${tone}`} />
      <span className="legend-text">{label}</span>
    </div>
  );
}
