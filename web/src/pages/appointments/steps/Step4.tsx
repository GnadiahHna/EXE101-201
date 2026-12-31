import { useEffect, useMemo, useState } from "react";
import { Alert, Badge, Card, Col, Form, Row, Spinner } from "react-bootstrap";
import { Link } from "react-router-dom";
import { useAppt, type SelectedVoucherInfo } from "../../../contexts/AppointmentContext";
import { bookAppointment, type Appointment } from "../../../api/appointment";
import {
  fetchMyVouchers,
  fetchPublicVouchers,
  type UserVoucher,
  type VoucherItem,
} from "../../../api/voucher";
import { getDoctorImagePathWithFallback } from "../../../utils/doctorImage";
import AppointmentStatus from "../../../components/appointment/AppointmentStatus";
import { clearPatientDrafts } from "../../../utils/patientDraft";

const formatCurrency = (value: number) =>
  value.toLocaleString("vi-VN", { style: "currency", currency: "VND" });

function formatDate(dateISO?: string | null) {
  if (!dateISO) return "";
  const date = new Date(dateISO);
  return date.toLocaleDateString("vi-VN", {
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

export default function Step4Review() {
  const { state, dispatch } = useAppt();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bookedAppointment, setBookedAppointment] = useState<Appointment | null>(null);

  const [myVouchers, setMyVouchers] = useState<UserVoucher[]>([]);
  const [publicVouchers, setPublicVouchers] = useState<VoucherItem[]>([]);
  const [loadingVouchers, setLoadingVouchers] = useState(false);

  useEffect(() => {
    let mounted = true;
    setLoadingVouchers(true);
    Promise.all([
      fetchMyVouchers().catch(() => [] as UserVoucher[]),
      fetchPublicVouchers().catch(() => [] as VoucherItem[]),
    ])
      .then(([mine, pub]) => {
        if (!mounted) return;
        const now = Date.now();
        const active = (v: UserVoucher | VoucherItem) => !v.expiryDate || new Date(v.expiryDate).getTime() > now;
        setMyVouchers(mine.filter(active));
        setPublicVouchers(pub.filter(active));
      })
      .finally(() => {
        if (mounted) setLoadingVouchers(false);
      });
    return () => {
      mounted = false;
    };
  }, []);

  const availableVoucherChoices = useMemo<SelectedVoucherInfo[]>(() => {
    const usedIds = new Set(
      myVouchers.filter((uv) => uv.used).map((uv) => uv.voucherId)
    );
    const map = new Map<number, SelectedVoucherInfo>();

    for (const uv of myVouchers) {
      if (!uv.used) {
        map.set(uv.voucherId, {
          voucherId: uv.voucherId,
          code: uv.voucherCode,
          name: uv.voucherName,
          type: uv.type,
          discountValue: uv.discountValue,
          expiryDate: uv.expiryDate,
        });
      }
    }

    for (const pv of publicVouchers) {
      if (pv.enable && !usedIds.has(pv.id) && !map.has(pv.id)) {
        map.set(pv.id, {
          voucherId: pv.id,
          code: pv.code,
          name: pv.name,
          type: pv.type,
          discountValue: pv.discountValue,
          expiryDate: pv.expiryDate,
        });
      }
    }

    return Array.from(map.values());
  }, [myVouchers, publicVouchers]);

  const patientCount = state.patientSelections.length;
  const billedPatients = Math.max(1, patientCount);
  const baseFeePerPatient = 200_000;
  const originalTotalAmount = baseFeePerPatient * billedPatients;

  const discount = state.selectedVouchers.find((v) => v.type === "DISCOUNT");
  const ticket = state.selectedVouchers.find((v) => v.type === "SERVICE_TICKET");
  const percentage = Math.min(100, Math.max(0, Number(discount?.discountValue) || 0));
  const percentAmount = Math.round(originalTotalAmount * percentage / 100);
  const value = Math.max(0, Number(ticket?.discountValue) || 0);
  const ticketAmount = Math.min(originalTotalAmount - percentAmount, Math.round(value < 1000 ? value * 1000 : value));
  const totalAmount = originalTotalAmount - percentAmount - ticketAmount;
  const totalLabel = useMemo(
    () => (totalAmount > 0 ? formatCurrency(totalAmount) : "Miễn phí"),
    [totalAmount]
  );

  const canSubmit =
    !submitting &&
    !bookedAppointment &&
    state.specialtyId &&
    state.doctorId &&
    state.shiftId &&
    state.dateISO &&
    patientCount > 0;

  const handleBooking = async () => {
    if (!state.specialtyId || !state.doctorId) {
      setError("Thiếu thông tin bác sĩ hoặc chuyên khoa. Vui lòng quay lại bước 1.");
      return;
    }
    if (!state.dateISO) {
      setError("Vui lòng chọn ngày khám.");
      return;
    }
    if (!state.shiftId) {
      setError("Vui lòng chọn ca khám.");
      return;
    }
    if (patientCount === 0) {
      setError("Hãy thêm ít nhất một bệnh nhân vào danh sách.");
      return;
    }

    setError(null);
    setSubmitting(true);

    const appointmentReason =
      state.patientSelections
        .map((p) => p.reason?.trim())
        .filter(Boolean)
        .join("; ") || undefined;

    const patientsPayload = state.patientSelections.map((p) => {
      const pIntake = {
        symptoms: p.symptoms || p.reason || undefined,
        duration: p.duration || undefined,
        allergies: p.allergies && p.allergies.length > 0 ? p.allergies : undefined,
        medicalHistory: p.medicalHistory && p.medicalHistory.length > 0 ? p.medicalHistory : undefined,
        currentMedications: p.currentMedications || undefined,
        weightKg: p.weightKg ?? undefined,
        heightCm: p.heightCm ?? undefined,
      };

      return p.patientInfoId
        ? { id: p.patientInfoId, intake: pIntake }
        : {
            fullName: p.fullName,
            gender: p.gender,
            phoneNumber: p.phoneNumber,
            dob: p.dob,
            relationship: p.relationship,
            intake: pIntake,
          };
    });

    const primaryPatient = state.patientSelections[0];
    const intakePayload = primaryPatient
      ? {
          symptoms: primaryPatient.symptoms || primaryPatient.reason,
          duration: primaryPatient.duration,
          allergies: primaryPatient.allergies,
          medicalHistory: primaryPatient.medicalHistory,
          currentMedications: primaryPatient.currentMedications,
          weightKg: primaryPatient.weightKg,
          heightCm: primaryPatient.heightCm,
        }
      : undefined;

    try {
      const res = await bookAppointment(
        {
          appointment: {
            reason: appointmentReason,
            type: "OFFLINE",
          },
          intake: intakePayload,
          shiftId: state.shiftId ?? undefined,
          slotId: state.slotId ?? undefined,
          appointmentTime: state.slotStartTime ?? undefined,
          patients: patientsPayload,
          voucherCodes: state.selectedVouchers.map((v) => v.code),
        },
        {
          specialtyId: state.specialtyId,
          doctorId: state.doctorId,
        }
      );

      if (!res.ok || !res.data) {
        throw new Error(res.error || "Đặt lịch thất bại");
      }

      const appointmentNo = res.data.appointmentNo;
      if (!appointmentNo) {
        throw new Error("Không nhận được mã lịch hẹn từ server");
      }

      // Kích hoạt cập nhật chuông thông báo ngay sau khi tạo lịch hẹn
      window.dispatchEvent(new Event("notification-refresh"));

      setBookedAppointment(res.data);
      clearPatientDrafts();
      setSubmitting(false);
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : "Không thể hoàn tất đặt lịch. Vui lòng thử lại.";
      setError(message);
      setSubmitting(false);
    }
  };

  return (
    <div className="appt-card p-4">
      {/* ================= THÔNG BÁO THÀNH CÔNG NỔI BẬT ================= */}
      {bookedAppointment ? (
        <Card className="border-0 shadow-sm p-4 text-center mb-4 bg-light">
          <div className="text-success mb-2" style={{ fontSize: 52 }}>
            <svg width="64" height="64" viewBox="0 0 24 24" fill="#198754">
              <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z" />
            </svg>
          </div>
          <Badge bg="success" className="px-3 py-2 fs-6 mx-auto mb-2">
            ĐÃ GHI NHẬN YÊU CẦU ĐẶT LỊCH
          </Badge>
          <h3 className="fw-bold text-success mt-2 mb-3">
            Giờ khám dự kiến{" "}
            {bookedAppointment.appointmentTime || state.shiftLabel || "Chưa cập nhật"},{" "}
            {formatDate(bookedAppointment.appointmentDate || state.dateISO)}!
          </h3>

          <div
            className="alert alert-light border text-start mx-auto p-4 shadow-sm"
            style={{ maxWidth: 650, borderRadius: 16 }}
          >
            <div className="row g-2">
              <div className="col-sm-4 text-muted">Mã lịch hẹn:</div>
              <div className="col-sm-8 fw-bold text-primary">
                {bookedAppointment.appointmentNo}
              </div>

              <div className="col-sm-4 text-muted">Bác sĩ khám:</div>
              <div className="col-sm-8 fw-semibold">
                {bookedAppointment.doctorName || state.doctorFullName}
              </div>

              <div className="col-sm-4 text-muted">Chuyên khoa:</div>
              <div className="col-sm-8">
                {bookedAppointment.specialtyName || state.specialtyName || "—"}
              </div>

              <div className="col-sm-4 text-muted">Thời gian khám:</div>
              <div className="col-sm-8 text-danger fw-bold">
                {bookedAppointment.appointmentTime || state.shiftLabel || "Chưa cập nhật"},{" "}
                {formatDate(bookedAppointment.appointmentDate || state.dateISO)}
              </div>

              <div className="col-sm-4 text-muted">Bệnh nhân:</div>
              <div className="col-sm-8">
                {state.patientSelections.map((p, i) => (
                  <span key={i} className="badge bg-secondary me-1">
                    {p.fullName}
                  </span>
                ))}
              </div>

              <div className="col-sm-4 text-muted">Trạng thái:</div>
              <div className="col-sm-8">
                <AppointmentStatus status={bookedAppointment.status} />
              </div>
            </div>

          </div>

          <div className="d-flex flex-wrap justify-content-center gap-3 mt-4">
            <Link to="/ai-assistant" className="btn btn-primary px-4 py-2 fw-semibold">
              ✨ Mở Trợ lý AI
            </Link>
            <Link to="/patient/appointments" className="btn btn-outline-primary px-4 py-2 fw-semibold">
              Xem lịch hẹn của tôi
            </Link>
            <Link to="/" className="btn btn-outline-secondary px-4 py-2">
              Về trang chủ
            </Link>
          </div>
        </Card>
      ) : (
        /* ================= GIAO DIỆN XÁC NHẬN BƯỚC 4 ================= */
        <div className="mb-4">
          <Card className="p-3 mb-3">
            <Row className="g-3 align-items-center">
              <Col md={4} className="text-center">
                <div
                  className="rounded-circle overflow-hidden bg-light mx-auto"
                  style={{ width: 88, height: 88 }}
                >
                  {getDoctorImagePathWithFallback(state.doctorFullName) ? (
                    <img
                      src={getDoctorImagePathWithFallback(state.doctorFullName) ?? undefined}
                      alt={state.doctorFullName}
                      className="w-100 h-100 object-fit-cover"
                    />
                  ) : (
                    <div className="d-flex align-items-center justify-content-center h-100 text-muted">
                      BS
                    </div>
                  )}
                </div>
              </Col>
              <Col md={8}>
                <h5 className="mb-1">{state.doctorFullName}</h5>
                <div className="text-muted small mb-2">
                  {state.doctorDegree} · {state.specialtyName}
                </div>
                <div className="d-flex flex-wrap gap-2 text-muted small">
                  <div>
                    <strong>Ngày:</strong> {formatDate(state.dateISO)}
                  </div>
                  <div>
                    <strong>Ca:</strong> {state.shiftLabel ?? "—"}
                  </div>
                  {state.slotStartTime && (
                    <div>
                      <strong>Giờ khám dự kiến:</strong>{" "}
                      <span className="text-primary fw-bold">
                        {state.slotStartTime} - {state.slotEndTime || ""}
                        {state.queueOrder ? ` (Lượt #${state.queueOrder})` : ""}
                      </span>
                    </div>
                  )}
                  <div>
                    <strong>Hình thức:</strong>{" "}
                    Tại phòng khám
                  </div>
                </div>
              </Col>
            </Row>
          </Card>

          <Card className="p-3 mb-3">
            <h6 className="mb-2">Danh sách bệnh nhân ({patientCount})</h6>
            <div className="patient-scroll">
              {state.patientSelections.map((p, index) => (
                <div
                  key={index}
                  className="border rounded p-2 bg-white"
                  style={{ minWidth: 220 }}
                >
                  <div className="fw-semibold">{p.fullName}</div>
                  <div className="text-muted small">
                    {p.gender === "Male" ? "Nam" : p.gender === "Female" ? "Nữ" : "Khác"} ·{" "}
                    {p.dob ? new Date(p.dob).toLocaleDateString("vi-VN") : "—"}
                  </div>
                  <div className="text-muted small">{p.phoneNumber}</div>
                </div>
              ))}
            </div>
          </Card>

          {/* VOUCHER SELECTION */}
          <Card className="p-3 mb-3">
            <h6 className="mb-2">Voucher ưu đãi</h6>
            {loadingVouchers ? (
              <div className="text-muted small py-2">
                <Spinner animation="border" size="sm" className="me-2" /> Đang tải voucher...
              </div>
            ) : availableVoucherChoices.length === 0 ? (
              <div className="text-muted small">Bạn chưa có voucher nào khả dụng.</div>
            ) : (
              <div className="vstack gap-2">
                {(["DISCOUNT", "SERVICE_TICKET"] as const).map((kind) => {
                  const label = kind === "DISCOUNT" ? "Mã giảm giá" : "Vé dịch vụ";
                  const options = availableVoucherChoices.filter((v) => v.type === kind);
                  const selected = state.selectedVouchers.find((v) => v.type === kind);
                  return (
                    <Form.Group key={kind} controlId={`offer-${kind}`}>
                      <Form.Label>{label}</Form.Label>
                      <Form.Select
                        value={selected?.voucherId ?? 0}
                        onChange={(e) => dispatch({
                          type: "SET_VOUCHER", kind,
                          value: options.find((v) => v.voucherId === Number(e.target.value)) ?? null,
                        })}
                        disabled={submitting}
                      >
                        <option value={0}>Không dùng {label.toLowerCase()}</option>
                        {options.map((v) => {
                          const amount = v.discountValue || 0;
                          return (
                            <option key={v.voucherId} value={v.voucherId}>
                              {v.code} • {v.name || label} ({kind === "DISCOUNT" ? `${amount}%` :
                                formatCurrency(amount < 1000 ? amount * 1000 : amount)})
                            </option>
                          );
                        })}
                      </Form.Select>
                    </Form.Group>
                  );
                })}
                <small className="text-muted">Có thể dùng cả hai. Phòng khám giảm theo % trước, sau đó trừ giá trị vé.</small>
              </div>
            )}
          </Card>

          {/* THÔNG TIN THANH TOÁN VÀ ĐẶT CỌC */}
          <Card className="p-3 mb-3">
            <h5 className="mb-3">Chi phí dự kiến</h5>
            <div className="payment-summary mb-3">
              <div className="payment-summary__row">
                <span>Phí khám cơ bản</span>
                <span>
                  {formatCurrency(baseFeePerPatient)} x {billedPatients}
                </span>
              </div>
              {[discount, ticket].map((v) => v && (
                <div key={v.type} className="payment-summary__row text-success">
                  <span>{v.type === "DISCOUNT" ? "Mã giảm giá" : "Vé dịch vụ"} ({v.code})</span>
                  <span>-{formatCurrency(v.type === "DISCOUNT" ? percentAmount : ticketAmount)}</span>
                </div>
              ))}
              <div className="payment-summary__total">
                <span>Tổng chi phí dự kiến tại phòng khám</span>
                <span>{totalLabel}</span>
              </div>
            </div>

            <Alert variant="info" className="mb-0 small">
              Phòng khám sẽ xác nhận yêu cầu sau khi bạn gửi. Theo dõi trạng thái trong mục Lịch hẹn của tôi.
            </Alert>
          </Card>

          {error && (
            <Alert variant="danger" className="mb-3">
              {error}
            </Alert>
          )}

          <div className="appt-bottom">
            <button
              className="btn-back"
              onClick={() => dispatch({ type: "SET_STEP", step: 3 })}
              disabled={submitting}
            >
              Quay lại
            </button>
            <button
              className="btn-next"
              onClick={handleBooking}
              disabled={!canSubmit}
            >
              {submitting ? (
                <span className="d-inline-flex align-items-center gap-2">
                  <Spinner animation="border" size="sm" /> Đang tạo lịch hẹn...
                </span>
              ) : (
                "Gửi yêu cầu đặt lịch"
              )}
            </button>
          </div>
        </div>
      )}

    </div>
  );
}
