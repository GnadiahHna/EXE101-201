// src/pages/doctor/AddPrescription.tsx
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Button,
  Form,
  Modal,
  Stack,
  Table,
} from "react-bootstrap";
import { fetchDetail } from "../../api/appointment";
import {
  createPrescriptions,
  updatePrescriptions,
  getPrescriptionsByAppointment,
  type AllergyWarningDetail,
  type Prescription,
} from "../../api/prescription";
import {
  checkPrescriptionSafety,
  type CatalogMatchItem,
  type PrescriptionSafetyItemInput,
  type PrescriptionSafetyReport,
} from "../../api/prescriptionSafety";
import type { Appointment } from "../../api/appointment";
import AppointmentStatus from "../../components/appointment/AppointmentStatus";
import { normStatus } from "../../components/appointment/AppointmentStatus";
import PrescriptionSafetyPanel from "../../components/prescription/PrescriptionSafetyPanel";
import { extractAppointmentAllergies } from "../../utils/appointmentAllergies";

/* ============================== Types ============================== */
type PrescriptionRow = {
  id: string; // temporary ID for React key
  medicineName: string;
  dosageAmount: string;
  dosageUnit: string;
  durationAmount: string;
  durationUnit: string;
  instructions: string;
  customInstructions: string; // For "Other" option
};

type RowErrors = {
  medicineName?: string;
  dosageAmount?: string;
  durationAmount?: string;
  customInstructions?: string;
};

/* ============================== Constants ============================== */
const DOSAGE_UNITS = ["mg", "ml", "viên", "gói", "chai", "ống", "tablet", "capsule", "g", "IU"];
const DURATION_UNITS = ["day", "week", "month"];
const DURATION_UNITS_LABELS: Record<string, string> = {
  day: "ngày",
  week: "tuần",
  month: "tháng",
};

const INSTRUCTIONS_OPTIONS = [
  { value: "", label: "-- Chọn hướng dẫn sử dụng --" },
  { value: "Uống trước bữa ăn sáng", label: "Uống trước bữa ăn sáng" },
  { value: "Uống sau bữa ăn sáng", label: "Uống sau bữa ăn sáng" },
  { value: "Uống trước bữa ăn trưa", label: "Uống trước bữa ăn trưa" },
  { value: "Uống sau bữa ăn trưa", label: "Uống sau bữa ăn trưa" },
  { value: "Uống trước bữa ăn tối", label: "Uống trước bữa ăn tối" },
  { value: "Uống sau bữa ăn tối", label: "Uống sau bữa ăn tối" },
  { value: "Uống cùng bữa ăn", label: "Uống cùng bữa ăn" },
  { value: "Uống khi đói", label: "Uống khi đói" },
  { value: "Uống với nhiều nước", label: "Uống với nhiều nước" },
  { value: "Uống trước khi đi ngủ", label: "Uống trước khi đi ngủ" },
  { value: "OTHER", label: "Khác (tự nhập hướng dẫn)" },
];

/* ============================== Component ============================== */
export default function AddPrescription() {
  const { id } = useParams<{ id: string }>();
  const appointmentId = id ? Number(id) : null;
  const navigate = useNavigate();

  // Check if edit mode from query params
  const searchParams = new URLSearchParams(window.location.search);
  const isEditMode = searchParams.get("edit") === "true";

  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [rows, setRows] = useState<PrescriptionRow[]>([
    {
      id: `row-${Date.now()}`,
      medicineName: "",
      dosageAmount: "",
      dosageUnit: "mg",
      durationAmount: "",
      durationUnit: "day",
      instructions: "",
      customInstructions: "",
    },
  ]);
  const [errors, setErrors] = useState<Record<string, RowErrors>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const [allergyWarning, setAllergyWarning] = useState<{
    isWarning: boolean;
    message: string;
    details: AllergyWarningDetail[];
  } | null>(null);
  const [overrideReason, setOverrideReason] = useState<string>("");
  const [overrideReasonError, setOverrideReasonError] = useState<string>("");
  const [loadingPrescriptions, setLoadingPrescriptions] = useState<boolean>(false);

  const safetyRequestIdRef = useRef<number>(0);
  const [safetyReportState, setSafetyReportState] = useState<{
    signature: string;
    report: PrescriptionSafetyReport;
  } | null>(null);
  const [checkingSignature, setCheckingSignature] = useState<string | null>(null);
  const [safetyErrorState, setSafetyErrorState] = useState<{
    signature: string;
    message: string;
  } | null>(null);

  const allergySummary = extractAppointmentAllergies(appointment);

  const buildSafetyPayload = (currentRows: PrescriptionRow[]): PrescriptionSafetyItemInput[] =>
    currentRows
      .filter((row) => row.medicineName.trim().length > 0)
      .map((row) => ({
        medicineName: row.medicineName.trim(),
        dosage: row.dosageAmount.trim() ? `${row.dosageAmount.trim()} ${row.dosageUnit}` : "",
        instructions:
          row.instructions === "OTHER"
            ? row.customInstructions.trim()
            : row.instructions.trim(),
      }));

  const safetyPayload = buildSafetyPayload(rows);
  const safetyPayloadSignature = JSON.stringify(safetyPayload);
  const hasSafetyPayload = safetyPayload.length > 0;
  const activeSafetyReport =
    hasSafetyPayload && safetyReportState?.signature === safetyPayloadSignature
      ? safetyReportState.report
      : null;
  const activeSafetyError =
    hasSafetyPayload && safetyErrorState?.signature === safetyPayloadSignature
      ? safetyErrorState.message
      : null;
  const isCheckingSafety = hasSafetyPayload && checkingSignature === safetyPayloadSignature;

  /* ---- Parse dosage from string (e.g., "500 mg" -> {amount: "500", unit: "mg"}) ---- */
  const parseDosage = (dosage: string | null | undefined): { amount: string; unit: string } => {
    if (!dosage) return { amount: "", unit: "mg" };
    const trimmed = dosage.trim();
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2) {
      const amount = parts[0];
      const unit = parts.slice(1).join(" ");
      return { amount, unit };
    }
    return { amount: trimmed, unit: "mg" };
  };

  /* ---- Parse duration from string (e.g., "7 ngày" -> {amount: "7", unit: "day"}) ---- */
  const parseDuration = (duration: string | null | undefined): { amount: string; unit: string } => {
    if (!duration) return { amount: "", unit: "day" };
    const trimmed = duration.trim();
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2) {
      const amount = parts[0];
      const unitStr = parts.slice(1).join(" ").toLowerCase();
      // Map Vietnamese to English
      if (unitStr.includes("ngày") || unitStr.includes("day")) return { amount, unit: "day" };
      if (unitStr.includes("tuần") || unitStr.includes("week")) return { amount, unit: "week" };
      if (unitStr.includes("tháng") || unitStr.includes("month")) return { amount, unit: "month" };
      return { amount, unit: "day" };
    }
    return { amount: trimmed, unit: "day" };
  };

  /* ---- Load appointment details and existing prescriptions (if edit mode) ---- */
  useEffect(() => {
    if (!appointmentId) {
      setError("Mã lịch hẹn không hợp lệ");
      return;
    }

    (async () => {
      try {
        const res = await fetchDetail(appointmentId);
        if (res.ok && res.data) {
          setAppointment(res.data);

          // If edit mode, load existing prescriptions
          if (isEditMode) {
            setLoadingPrescriptions(true);
            const presRes = await getPrescriptionsByAppointment(appointmentId);
            if (presRes.ok && presRes.data && presRes.data.length > 0) {
              const prescriptionRows: PrescriptionRow[] = presRes.data.map((prescription: Prescription) => {
                const dosage = parseDosage(prescription.dosage);
                const duration = parseDuration(prescription.duration);
                const instructions = prescription.instructions || "";
                const isOther = instructions && !INSTRUCTIONS_OPTIONS.some(opt => opt.value === instructions);

                return {
                  id: `row-${prescription.id || Date.now()}-${Math.random()}`,
                  medicineName: prescription.medicineName || "",
                  dosageAmount: dosage.amount,
                  dosageUnit: DOSAGE_UNITS.includes(dosage.unit) ? dosage.unit : "mg",
                  durationAmount: duration.amount,
                  durationUnit: duration.unit,
                  instructions: isOther ? "OTHER" : instructions,
                  customInstructions: isOther ? instructions : "",
                };
              });
              setRows(prescriptionRows);
            }
            setLoadingPrescriptions(false);
          }
        } else {
          setError(res.error || "Không thể tải thông tin lịch hẹn");
        }
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : "Không thể tải thông tin lịch hẹn";
        setError(message);
      }
    })();
  }, [appointmentId, isEditMode]);

  /* ---- Debounced offline drug formulary / DDI / dose safety check ---- */
  useEffect(() => {
    safetyRequestIdRef.current += 1;
    if (!appointmentId) {
      return () => {
        safetyRequestIdRef.current += 1;
      };
    }

    const payload = JSON.parse(safetyPayloadSignature) as PrescriptionSafetyItemInput[];
    if (payload.length === 0) {
      return () => {
        safetyRequestIdRef.current += 1;
      };
    }

    const currentSignature = safetyPayloadSignature;
    const timer = window.setTimeout(async () => {
      const requestId = ++safetyRequestIdRef.current;
      setCheckingSignature(currentSignature);
      setSafetyErrorState(null);
      const res = await checkPrescriptionSafety(appointmentId, payload);
      if (requestId !== safetyRequestIdRef.current) return;
      if (res.ok && res.data) {
        setSafetyReportState({ signature: currentSignature, report: res.data });
      } else {
        setSafetyErrorState({
          signature: currentSignature,
          message: res.error || "Không thể kiểm tra dược thư lúc này",
        });
      }
      setCheckingSignature(null);
    }, 350);

    return () => {
      safetyRequestIdRef.current += 1;
      window.clearTimeout(timer);
    };
  }, [appointmentId, safetyPayloadSignature]);

  const runManualSafetyCheck = async () => {
    if (!appointmentId) return;
    const payload = buildSafetyPayload(rows);
    const currentSignature = JSON.stringify(payload);
    const requestId = ++safetyRequestIdRef.current;
    if (payload.length === 0) {
      setCheckingSignature(null);
      setSafetyReportState(null);
      setSafetyErrorState(null);
      return;
    }
    setCheckingSignature(currentSignature);
    setSafetyErrorState(null);
    const res = await checkPrescriptionSafety(appointmentId, payload);
    if (requestId !== safetyRequestIdRef.current) return;
    if (res.ok && res.data) {
      setSafetyReportState({ signature: currentSignature, report: res.data });
    } else {
      setSafetyErrorState({
        signature: currentSignature,
        message: res.error || "Không thể kiểm tra dược thư lúc này",
      });
    }
    setCheckingSignature(null);
  };

  const resetSafetyIfEmpty = (nextRows: PrescriptionRow[]) => {
    if (buildSafetyPayload(nextRows).length === 0) {
      safetyRequestIdRef.current += 1;
      setCheckingSignature(null);
      setSafetyReportState(null);
      setSafetyErrorState(null);
    }
  };

  const clearAllergyWarningState = () => {
    setAllergyWarning(null);
    setOverrideReason("");
    setOverrideReasonError("");
  };

  const catalogMatchByName = new Map<string, CatalogMatchItem>();
  if (activeSafetyReport?.catalogMatches) {
    for (const match of activeSafetyReport.catalogMatches) {
      catalogMatchByName.set(match.medicineName.trim().toLowerCase(), match);
    }
  }

  /* ---- Add new row ---- */
  const addRow = () => {
    if (allergyWarning) {
      clearAllergyWarningState();
    }
    setRows([
      ...rows,
      {
        id: `row-${Date.now()}-${Math.random()}`,
        medicineName: "",
        dosageAmount: "",
        dosageUnit: "mg",
        durationAmount: "",
        durationUnit: "day",
        instructions: "",
        customInstructions: "",
      },
    ]);
  };

  /* ---- Remove row ---- */
  const removeRow = (rowId: string) => {
    if (rows.length === 1) {
      setError("Phải có ít nhất 1 dòng thuốc trong đơn thuốc");
      return;
    }
    if (allergyWarning) {
      clearAllergyWarningState();
    }
    const nextRows = rows.filter((r) => r.id !== rowId);
    setRows(nextRows);
    resetSafetyIfEmpty(nextRows);
    const newErrors = { ...errors };
    delete newErrors[rowId];
    setErrors(newErrors);
  };

  /* ---- Update row field ---- */
  const updateRow = (rowId: string, field: keyof PrescriptionRow, value: string) => {
    const nextRows = rows.map((r) => (r.id === rowId ? { ...r, [field]: value } : r));
    setRows(nextRows);
    if (allergyWarning) {
      clearAllergyWarningState();
    }
    if (field === "medicineName") {
      resetSafetyIfEmpty(nextRows);
    }
    // Clear error when user starts typing
    setErrors((prevErrors) => {
      if (prevErrors[rowId]?.[field as keyof RowErrors]) {
        const newErrors = { ...prevErrors };
        if (newErrors[rowId]) {
          delete newErrors[rowId][field as keyof RowErrors];
          if (Object.keys(newErrors[rowId]).length === 0) {
            delete newErrors[rowId];
          }
        }
        return newErrors;
      }
      return prevErrors;
    });
  };

  /* ---- Handle instructions change ---- */
  const handleInstructionsChange = (rowId: string, newValue: string) => {
    if (allergyWarning) {
      clearAllergyWarningState();
    }
    setRows((prevRows) =>
      prevRows.map((r) =>
        r.id === rowId
          ? {
              ...r,
              instructions: newValue,
              customInstructions: newValue !== "OTHER" ? "" : r.customInstructions,
            }
          : r
      )
    );
    // Clear error when user changes selection
    setErrors((prevErrors) => {
      if (prevErrors[rowId]?.customInstructions && newValue !== "OTHER") {
        const newErrors = { ...prevErrors };
        if (newErrors[rowId]) {
          delete newErrors[rowId].customInstructions;
          if (Object.keys(newErrors[rowId]).length === 0) {
            delete newErrors[rowId];
          }
        }
        return newErrors;
      }
      return prevErrors;
    });
  };

  /* ---- Validate form ---- */
  const validate = (): boolean => {
    const newErrors: Record<string, RowErrors> = {};
    let isValid = true;

    rows.forEach((row) => {
      const rowErrors: RowErrors = {};

      if (!row.medicineName?.trim()) {
        rowErrors.medicineName = "Vui lòng nhập tên thuốc";
        isValid = false;
      }

      // Dosage: số lượng là bắt buộc và phải > 0
      if (!row.dosageAmount?.trim()) {
        rowErrors.dosageAmount = "Vui lòng nhập số lượng liều lượng";
        isValid = false;
      } else {
        const amount = Number(row.dosageAmount);
        if (isNaN(amount) || amount <= 0) {
          rowErrors.dosageAmount = "Liều lượng phải lớn hơn 0";
          isValid = false;
        }
      }

      // Duration: số lượng là bắt buộc và phải > 0
      if (!row.durationAmount?.trim()) {
        rowErrors.durationAmount = "Vui lòng nhập thời gian dùng";
        isValid = false;
      } else {
        const amount = Number(row.durationAmount);
        if (isNaN(amount) || amount <= 0) {
          rowErrors.durationAmount = "Thời gian dùng phải lớn hơn 0";
          isValid = false;
        }
      }

      // Nếu chọn "OTHER" cho instructions, customInstructions phải có giá trị
      if (row.instructions === "OTHER" && !row.customInstructions?.trim()) {
        rowErrors.customInstructions = "Vui lòng nhập hướng dẫn sử dụng cụ thể";
        isValid = false;
      }

      if (Object.keys(rowErrors).length > 0) {
        newErrors[row.id] = rowErrors;
      }
    });

    setErrors(newErrors);
    return isValid;
  };

  /* ---- Submit form ---- */
  const handleSubmit = async (overrideConfirmation = false) => {
    if (!appointmentId || !validate()) {
      return;
    }

    const trimmedReason = overrideReason.trim();
    if (overrideConfirmation && trimmedReason.length < 5) {
      setOverrideReasonError(
        "Vui lòng nhập lý do lâm sàng tối thiểu 5 ký tự trước khi ghi đè cảnh báo dị ứng."
      );
      return;
    }

    setLoading(true);
    setError("");
    setOverrideReasonError("");
    if (!overrideConfirmation) {
      setAllergyWarning(null);
    }

    try {
      const prescriptions = rows.map((row) => {
        // Dosage và duration đã được validate là required và > 0
        const dosage = `${row.dosageAmount} ${row.dosageUnit}`;
        const duration = `${row.durationAmount} ${DURATION_UNITS_LABELS[row.durationUnit] || row.durationUnit}`;

        // Nếu chọn "OTHER", dùng customInstructions, ngược lại dùng instructions từ dropdown
        const instructions = row.instructions === "OTHER"
          ? (row.customInstructions.trim() || null)
          : (row.instructions.trim() || null);

        return {
          medicineName: row.medicineName.trim(),
          dosage,
          duration,
          instructions,
        };
      });

      // Use update or create based on edit mode
      const res = isEditMode
        ? await updatePrescriptions(
            appointmentId,
            prescriptions,
            overrideConfirmation,
            overrideConfirmation ? trimmedReason : undefined
          )
        : await createPrescriptions(
            appointmentId,
            prescriptions,
            overrideConfirmation,
            overrideConfirmation ? trimmedReason : undefined
          );

      if (res.ok) {
        navigate(-1); // Go back to previous page
      } else if (res.isAllergyWarning) {
        setAllergyWarning({
          isWarning: true,
          message: res.error || "Cảnh báo an toàn đơn thuốc!",
          details: res.allergyDetails || [],
        });
      } else {
        setError(res.error || `Không thể ${isEditMode ? "cập nhật" : "lưu"} đơn thuốc`);
      }
    } catch (e: unknown) {
      const message =
        e instanceof Error ? e.message : "Không thể lưu đơn thuốc";
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  /* ---- Handle cancel ---- */
  const handleCancel = () => {
    navigate(-1);
  };

  /* ============================== Render ============================== */
  return (
    <Modal show={true} onHide={handleCancel} centered size="xl" backdrop="static">
      <Modal.Header closeButton>
        <Modal.Title>{isEditMode ? "Chỉnh sửa đơn thuốc" : "Kê đơn thuốc"}</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {/* Appointment Info */}
        {appointment && (
          <div className="mb-3 p-3 bg-light rounded">
            <div className="row">
              <div className="col-md-6">
                <div><strong>Bệnh nhân:</strong> {appointment.patientName || "N/A"}</div>
                <div><strong>Thời gian khám:</strong> {appointment.appointmentDate} {appointment.appointmentTime}</div>
              </div>
              <div className="col-md-6">
                <div><strong>Trạng thái:</strong> <AppointmentStatus status={normStatus(appointment.status)} withBadge={false} /></div>
                {appointment.doctorName && <div><strong>Bác sĩ phụ trách:</strong> {appointment.doctorName}</div>}
              </div>
            </div>
          </div>
        )}

        {/* Upfront Allergy Banner */}
        {appointment && allergySummary.hasAnyAllergy && (
          <div className="alert alert-danger border border-danger p-3 mb-3" role="alert">
            <div className="fw-bold mb-1">⚠️ Tiền sử dị ứng đã ghi nhận — kiểm tra kỹ trước khi kê đơn:</div>
            {allergySummary.perPatient.length > 1 ? (
              <ul className="mb-0 ps-3 small">
                {allergySummary.perPatient.map((entry) => (
                  <li key={entry.patientIndex}>
                    <strong>
                      #{entry.patientIndex + 1}. {entry.fullName}
                      {entry.relationship ? ` (${entry.relationship})` : ""}:
                    </strong>{" "}
                    {entry.allergies.length > 0 ? (
                      <span className="fw-semibold">{entry.allergies.join(", ")}</span>
                    ) : (
                      <span className="text-muted">Chưa ghi nhận dị ứng</span>
                    )}
                  </li>
                ))}
                {allergySummary.unattributedAllergies.length > 0 && (
                  <li>
                    <strong>Dị ứng khác của lịch hẹn:</strong>{" "}
                    <span className="fw-semibold">{allergySummary.unattributedAllergies.join(", ")}</span>
                  </li>
                )}
              </ul>
            ) : (
              <div className="small fw-semibold">
                {allergySummary.allAllergies.join(", ")}
              </div>
            )}
          </div>
        )}

        {appointment && !allergySummary.hasAnyAllergy && (
          <div className="alert alert-light border py-2 px-3 mb-3 small text-muted">
            Chưa ghi nhận tiền sử dị ứng thuốc/thực phẩm trên hồ sơ lịch hẹn. Bác sĩ vui lòng hỏi lại bệnh nhân trước khi kê đơn.
          </div>
        )}

        {error && <div className="alert alert-danger">{error}</div>}

        {allergyWarning && (
          <div className="alert alert-warning border border-warning p-3 mb-3" role="alert">
            <h5 className="alert-heading text-danger fw-bold">
              ⚠️ CẢNH BÁO NGUY CƠ DỊ ỨNG THUỐC & AN TOÀN ĐƠN THUỐC
            </h5>
            <p className="mb-2">{allergyWarning.message}</p>
            {allergyWarning.details.length > 0 && (
              <ul className="mb-3">
                {allergyWarning.details.map((item, idx) => (
                  <li key={idx} className="fw-semibold text-danger">
                    {item.patientName && (
                      <span className="badge bg-danger text-white me-2">{item.patientName}</span>
                    )}
                    {item.message}
                  </li>
                ))}
              </ul>
            )}
            <p className="text-muted small mb-2">
              Hệ thống phát hiện nguy cơ dị ứng/dị ứng chéo, tương tác thuốc nghiêm trọng, chống chỉ định hoặc vượt liều tối đa. Bác sĩ chỉ tiếp tục nếu đã đánh giá nguy cơ lâm sàng và nhập lý do ghi đè (sẽ được lưu vào AuditLog).
            </p>
            <Form.Group className="mb-3" controlId="allergy-override-reason">
              <Form.Label className="fw-semibold small text-dark">
                Lý do lâm sàng bắt buộc khi ghi đè cảnh báo dị ứng *
              </Form.Label>
              <Form.Control
                as="textarea"
                rows={2}
                maxLength={500}
                placeholder="Ví dụ: Bệnh nhân đã dung nạp tốt sau test nội bì, không có phác đồ thay thế phù hợp..."
                value={overrideReason}
                onChange={(e) => {
                  setOverrideReason(e.target.value);
                  if (overrideReasonError) setOverrideReasonError("");
                }}
                isInvalid={!!overrideReasonError}
              />
              <Form.Control.Feedback type="invalid">
                {overrideReasonError}
              </Form.Control.Feedback>
            </Form.Group>
            <div className="d-flex gap-2">
              <Button variant="danger" onClick={() => handleSubmit(true)} disabled={loading}>
                Xác nhận ghi đè (Override) & Lưu đơn thuốc
              </Button>
              <Button
                variant="secondary"
                onClick={clearAllergyWarningState}
              >
                Xem lại danh sách thuốc
              </Button>
            </div>
          </div>
        )}

        {/* Prescription Form */}
        <div className="mb-3">
          <div className="d-flex justify-content-between align-items-center mb-3 gap-2 flex-wrap">
            <h6 className="fw-bold mb-0">Danh sách thuốc</h6>
            <div className="d-flex gap-2">
              <Button
                variant="outline-secondary"
                size="sm"
                onClick={runManualSafetyCheck}
                disabled={isCheckingSafety || !appointmentId}
              >
                {isCheckingSafety ? "Đang kiểm tra..." : "Kiểm tra dược thư"}
              </Button>
              <Button variant="outline-primary" size="sm" onClick={addRow}>
                + Thêm thuốc
              </Button>
            </div>
          </div>

          <PrescriptionSafetyPanel
            report={activeSafetyReport}
            checking={isCheckingSafety}
            error={activeSafetyError}
          />

          <div className="table-responsive">
            <Table bordered hover>
              <thead className="table-light">
                <tr>
                  <th style={{ width: "25%" }}>Tên thuốc *</th>
                  <th style={{ width: "20%" }}>Liều lượng *</th>
                  <th style={{ width: "20%" }}>Thời gian dùng *</th>
                  <th style={{ width: "30%" }}>Hướng dẫn sử dụng</th>
                  <th style={{ width: "5%" }}></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const trimmedName = row.medicineName.trim().toLowerCase();
                  const catalogMatch = trimmedName ? catalogMatchByName.get(trimmedName) : undefined;
                  return (
                  <tr key={row.id}>
                    {/* Medicine Name */}
                    <td>
                      <Form.Control
                        type="text"
                        placeholder="Nhập tên biệt dược/thuốc"
                        value={row.medicineName}
                        onChange={(e) => updateRow(row.id, "medicineName", e.target.value)}
                        isInvalid={!!errors[row.id]?.medicineName}
                      />
                      <Form.Control.Feedback type="invalid">
                        {errors[row.id]?.medicineName}
                      </Form.Control.Feedback>
                      {catalogMatch && catalogMatch.found && (
                        <small className="text-success d-block mt-1">
                          ATC {catalogMatch.atcCode || "N/A"} · {catalogMatch.activeIngredient}
                        </small>
                      )}
                      {catalogMatch && !catalogMatch.found && (
                        <small className="text-warning-emphasis d-block mt-1">
                          ⚠️ Chưa có trong danh mục kiểm tra
                        </small>
                      )}
                    </td>

                    {/* Dosage */}
                    <td>
                      <div className="d-flex gap-1">
                        <Form.Control
                          type="number"
                          placeholder="Số lượng"
                          min="0.01"
                          step="0.01"
                          value={row.dosageAmount}
                          onChange={(e) => updateRow(row.id, "dosageAmount", e.target.value)}
                          isInvalid={!!errors[row.id]?.dosageAmount}
                          style={{ width: "60%" }}
                        />
                        <Form.Select
                          value={row.dosageUnit}
                          onChange={(e) => updateRow(row.id, "dosageUnit", e.target.value)}
                          style={{ width: "40%" }}
                        >
                          {DOSAGE_UNITS.map((unit) => (
                            <option key={unit} value={unit}>
                              {unit}
                            </option>
                          ))}
                        </Form.Select>
                      </div>
                      <Form.Control.Feedback type="invalid">
                        {errors[row.id]?.dosageAmount}
                      </Form.Control.Feedback>
                    </td>

                    {/* Duration */}
                    <td>
                      <div className="d-flex gap-1">
                        <Form.Control
                          type="number"
                          placeholder="Số ngày/tuần"
                          min="1"
                          step="1"
                          value={row.durationAmount}
                          onChange={(e) => updateRow(row.id, "durationAmount", e.target.value)}
                          isInvalid={!!errors[row.id]?.durationAmount}
                          style={{ width: "60%" }}
                        />
                        <Form.Select
                          value={row.durationUnit}
                          onChange={(e) => updateRow(row.id, "durationUnit", e.target.value)}
                          style={{ width: "40%" }}
                        >
                          {DURATION_UNITS.map((unit) => (
                            <option key={unit} value={unit}>
                              {DURATION_UNITS_LABELS[unit]}
                            </option>
                          ))}
                        </Form.Select>
                      </div>
                      <Form.Control.Feedback type="invalid">
                        {errors[row.id]?.durationAmount}
                      </Form.Control.Feedback>
                    </td>

                    {/* Instructions */}
                    <td>
                      <Form.Select
                        value={row.instructions || ""}
                        onChange={(e) => handleInstructionsChange(row.id, e.target.value)}
                      >
                        {INSTRUCTIONS_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </Form.Select>
                      {row.instructions === "OTHER" && (
                        <>
                          <Form.Control
                            type="text"
                            className="mt-2"
                            placeholder="Nhập hướng dẫn cụ thể cho bệnh nhân"
                            value={row.customInstructions}
                            onChange={(e) => {
                              updateRow(row.id, "customInstructions", e.target.value);
                              // Clear error when user starts typing
                              if (errors[row.id]?.customInstructions) {
                                const newErrors = { ...errors };
                                if (newErrors[row.id]) {
                                  delete newErrors[row.id].customInstructions;
                                  if (Object.keys(newErrors[row.id]).length === 0) {
                                    delete newErrors[row.id];
                                  }
                                }
                                setErrors(newErrors);
                              }
                            }}
                            isInvalid={!!errors[row.id]?.customInstructions}
                          />
                          <Form.Control.Feedback type="invalid">
                            {errors[row.id]?.customInstructions}
                          </Form.Control.Feedback>
                        </>
                      )}
                    </td>

                    {/* Remove button */}
                    <td>
                      <Button
                        variant="outline-danger"
                        size="sm"
                        onClick={() => removeRow(row.id)}
                        disabled={rows.length === 1}
                      >
                        ×
                      </Button>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Stack direction="horizontal" gap={2} className="ms-auto">
          <Button variant="outline-secondary" onClick={handleCancel} disabled={loading}>
            Đóng
          </Button>
          <Button variant="primary" onClick={() => handleSubmit(false)} disabled={loading || loadingPrescriptions}>
            {loading ? "Đang lưu..." : isEditMode ? "Cập nhật đơn thuốc" : "Lưu đơn thuốc"}
          </Button>
        </Stack>
      </Modal.Footer>
    </Modal>
  );
}
