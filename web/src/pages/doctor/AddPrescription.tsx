// src/pages/doctor/AddPrescription.tsx
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  Badge,
  Button,
  Form,
  Modal,
  Stack,
  Tab,
  Table,
  Tabs,
} from "react-bootstrap";
import { fetchDetail } from "../../api/appointment";
import {
  createPrescriptions,
  updatePrescriptions,
  getPrescriptionsByAppointment,
  type AllergyWarningDetail,
  type CreatePrescriptionPayload,
  type Prescription,
} from "../../api/prescription";
import {
  amendPrescription,
  getPrescriptionHistory,
  type PrescriptionVersionGroup,
} from "../../api/emr";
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
import PrescriptionPrintModal from "../../components/prescription/PrescriptionPrintModal";
import { extractAppointmentAllergies } from "../../utils/appointmentAllergies";

/* ============================== Types ============================== */
type PrescriptionRow = {
  id: string;
  medicineName: string;
  activeIngredient: string;
  strength: string;
  dosageForm: string;
  dose: string;
  frequency: string;
  route: string;
  quantity: string;
  dosageAmount: string;
  dosageUnit: string;
  durationAmount: string;
  durationUnit: string;
  instructions: string;
  customInstructions: string;
};

type RowErrors = {
  medicineName?: string;
  dosageAmount?: string;
  durationAmount?: string;
  customInstructions?: string;
};

/* ============================== Constants ============================== */
const DOSAGE_UNITS = ["mg", "ml", "viên", "gói", "chai", "ống", "tablet", "capsule", "g", "IU"];
const DOSAGE_FORMS = ["", "Viên nén", "Viên nang", "Siro", "Gói", "Ống", "Tuýp", "Chai", "Dung dịch", "Thuốc nhỏ", "Thuốc xịt"];
const ROUTES = ["Uống", "Bôi ngoài da", "Nhỏ mắt", "Nhỏ mũi", "Xịt", "Tiêm", "Đặt", "Ngậm"];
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

const createEmptyRow = (): PrescriptionRow => ({
  id: `row-${Date.now()}-${Math.random()}`,
  medicineName: "",
  activeIngredient: "",
  strength: "",
  dosageForm: "",
  dose: "",
  frequency: "",
  route: "Uống",
  quantity: "",
  dosageAmount: "",
  dosageUnit: "mg",
  durationAmount: "",
  durationUnit: "day",
  instructions: "",
  customInstructions: "",
});

const computeDurationDays = (amountStr: string, unit: string): number | null => {
  const amount = Number(amountStr);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (unit === "week") return Math.min(365, Math.round(amount * 7));
  if (unit === "month") return Math.min(365, Math.round(amount * 30));
  return Math.min(365, Math.round(amount));
};

const parseDosage = (dosage: string | null | undefined): { amount: string; unit: string } => {
  if (!dosage) return { amount: "", unit: "mg" };
  const trimmed = dosage.trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    return { amount: parts[0], unit: parts.slice(1).join(" ") };
  }
  return { amount: trimmed, unit: "mg" };
};

const parseDuration = (duration: string | null | undefined): { amount: string; unit: string } => {
  if (!duration) return { amount: "", unit: "day" };
  const trimmed = duration.trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length >= 2) {
    const amount = parts[0];
    const unitStr = parts.slice(1).join(" ").toLowerCase();
    if (unitStr.includes("ngày") || unitStr.includes("day")) return { amount, unit: "day" };
    if (unitStr.includes("tuần") || unitStr.includes("week")) return { amount, unit: "week" };
    if (unitStr.includes("tháng") || unitStr.includes("month")) return { amount, unit: "month" };
  }
  return { amount: trimmed, unit: "day" };
};

/* ============================== Component ============================== */
export default function AddPrescription() {
  const { id } = useParams<{ id: string }>();
  const appointmentId = id ? Number(id) : null;
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const isEditMode = searchParams.get("edit") === "true";
  const isAmendMode = searchParams.get("amend") === "true";
  const initialPatientIndex = Math.max(0, Number(searchParams.get("patientIndex") || 0) || 0);

  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [selectedPatientIndex, setSelectedPatientIndex] = useState<number>(initialPatientIndex);
  const [hasExistingForPatient, setHasExistingForPatient] = useState<boolean>(false);
  const [currentVersion, setCurrentVersion] = useState<number | null>(null);
  const [versionHistory, setVersionHistory] = useState<PrescriptionVersionGroup[]>([]);
  const [showHistory, setShowHistory] = useState<boolean>(false);
  const [showPrint, setShowPrint] = useState<boolean>(false);

  const [rows, setRows] = useState<PrescriptionRow[]>([createEmptyRow()]);
  const [errors, setErrors] = useState<Record<string, RowErrors>>({});
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const [amendmentReason, setAmendmentReason] = useState<string>("");
  const [amendmentReasonError, setAmendmentReasonError] = useState<string>("");
  const [allergyWarning, setAllergyWarning] = useState<{
    isWarning: boolean;
    message: string;
    details: AllergyWarningDetail[];
  } | null>(null);
  const [overrideReason, setOverrideReason] = useState<string>("");
  const [overrideReasonError, setOverrideReasonError] = useState<string>("");
  const [loadingPrescriptions, setLoadingPrescriptions] = useState<boolean>(false);
  const [prescriptionLoadError, setPrescriptionLoadError] = useState<string>("");
  const [prescriptionReloadNonce, setPrescriptionReloadNonce] = useState<number>(0);
  const prescriptionLoadReqRef = useRef<number>(0);

  const safetyRequestIdRef = useRef<number>(0);
  const safetyDebounceTimerRef = useRef<number | null>(null);
  const [safetyReportState, setSafetyReportState] = useState<{
    signature: string;
    report: PrescriptionSafetyReport;
  } | null>(null);
  const [checkingSignature, setCheckingSignature] = useState<string | null>(null);
  const [safetyErrorState, setSafetyErrorState] = useState<{
    signature: string;
    message: string;
  } | null>(null);

  const patientsList =
    Array.isArray(appointment?.patients) && appointment.patients.length > 0
      ? appointment.patients
      : [];
  const activePatient = patientsList[selectedPatientIndex] || null;
  const activePatientProfileId =
    activePatient && typeof activePatient.id === "number" ? activePatient.id : null;
  const activePatientProfileIdRef = useRef<number | null>(activePatientProfileId);
  const patientsCountRef = useRef<number>(patientsList.length);
  useEffect(() => {
    activePatientProfileIdRef.current = activePatientProfileId;
    patientsCountRef.current = patientsList.length;
  }, [activePatientProfileId, patientsList.length]);
  const allergySummary = extractAppointmentAllergies(appointment);

  const buildSafetyPayload = (currentRows: PrescriptionRow[]): PrescriptionSafetyItemInput[] =>
    currentRows
      .filter((row) => row.medicineName.trim().length > 0)
      .map((row) => {
        const item: PrescriptionSafetyItemInput = {
          medicineName: row.medicineName.trim(),
          dosage: row.dosageAmount.trim() ? `${row.dosageAmount.trim()} ${row.dosageUnit}` : "",
          instructions:
            row.instructions === "OTHER"
              ? row.customInstructions.trim()
              : row.instructions.trim(),
        };
        if (row.dose.trim()) item.dose = row.dose.trim();
        if (row.strength.trim()) item.strength = row.strength.trim();
        if (row.frequency.trim()) item.frequency = row.frequency.trim();
        if (row.activeIngredient.trim()) item.activeIngredient = row.activeIngredient.trim();
        return item;
      });

  const safetyPayload = buildSafetyPayload(rows);
  const safetyPayloadSignature =
    selectedPatientIndex > 0
      ? JSON.stringify({ patientIndex: selectedPatientIndex, items: safetyPayload })
      : JSON.stringify(safetyPayload);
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

  const mapPrescriptionsToRows = (list: Prescription[]): PrescriptionRow[] =>
    list.map((prescription) => {
      const dosage = parseDosage(prescription.dosage);
      const duration = parseDuration(prescription.duration);
      const instructions = prescription.instructions || "";
      const isOther =
        Boolean(instructions) && !INSTRUCTIONS_OPTIONS.some((opt) => opt.value === instructions);

      return {
        id: `row-${prescription.id || Date.now()}-${Math.random()}`,
        medicineName: prescription.medicineName || "",
        activeIngredient: prescription.activeIngredient || "",
        strength: prescription.strength || "",
        dosageForm: prescription.dosageForm || "",
        dose: prescription.dose || "",
        frequency: prescription.frequency || "",
        route: prescription.route || "Uống",
        quantity: prescription.quantity || "",
        dosageAmount: dosage.amount,
        dosageUnit: DOSAGE_UNITS.includes(dosage.unit) ? dosage.unit : "mg",
        durationAmount: duration.amount,
        durationUnit: duration.unit,
        instructions: isOther ? "OTHER" : instructions,
        customInstructions: isOther ? instructions : "",
      };
    });

  /* ---- Load appointment details ---- */
  useEffect(() => {
    if (!appointmentId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchDetail(appointmentId);
        if (cancelled) return;
        if (res.ok && res.data) {
          setAppointment(res.data);
        } else {
          setError(res.error || "Không thể tải thông tin lịch hẹn");
        }
      } catch (e: unknown) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Không thể tải thông tin lịch hẹn");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [appointmentId]);

  /* ---- Load existing prescriptions for the selected patient ---- */
  useEffect(() => {
    if (!appointmentId || !appointment) return;
    if (!isEditMode && !isAmendMode && patientsList.length <= 1) return;
    let cancelled = false;
    const reqId = ++prescriptionLoadReqRef.current;
    (async () => {
      setLoadingPrescriptions(true);
      setPrescriptionLoadError("");
      try {
        const presRes = await getPrescriptionsByAppointment(appointmentId, {
          patientIndex: selectedPatientIndex,
        });
        if (cancelled || reqId !== prescriptionLoadReqRef.current) return;
        if (presRes.ok && presRes.data) {
          if (presRes.data.length > 0) {
            setHasExistingForPatient(true);
            setCurrentVersion(presRes.data[0].version ?? 1);
            setRows(mapPrescriptionsToRows(presRes.data));
          } else {
            setHasExistingForPatient(false);
            setCurrentVersion(null);
            setRows([createEmptyRow()]);
          }
          setErrors({});
        } else {
          setHasExistingForPatient(false);
          setCurrentVersion(null);
          setRows([createEmptyRow()]);
          setPrescriptionLoadError(
            presRes.error || "Không thể tải đơn thuốc hiện có của bệnh nhân"
          );
        }
      } catch (e: unknown) {
        if (cancelled || reqId !== prescriptionLoadReqRef.current) return;
        setHasExistingForPatient(false);
        setCurrentVersion(null);
        setRows([createEmptyRow()]);
        setPrescriptionLoadError(
          e instanceof Error
            ? e.message
            : "Không thể tải đơn thuốc hiện có của bệnh nhân"
        );
      } finally {
        if (!cancelled && reqId === prescriptionLoadReqRef.current) {
          setLoadingPrescriptions(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    appointmentId,
    appointment,
    isEditMode,
    isAmendMode,
    selectedPatientIndex,
    patientsList.length,
    prescriptionReloadNonce,
  ]);

  /* ---- Debounced offline drug formulary / DDI / dose safety check ---- */
  useEffect(() => {
    safetyRequestIdRef.current += 1;
    if (!appointmentId) {
      return () => {
        safetyRequestIdRef.current += 1;
      };
    }

    const parsedRaw = JSON.parse(safetyPayloadSignature) as
      | PrescriptionSafetyItemInput[]
      | { patientIndex: number; items: PrescriptionSafetyItemInput[] };
    const parsedItems = Array.isArray(parsedRaw) ? parsedRaw : parsedRaw.items;
    const parsedPatientIndex = Array.isArray(parsedRaw) ? 0 : parsedRaw.patientIndex;
    if (parsedItems.length === 0) {
      return () => {
        safetyRequestIdRef.current += 1;
      };
    }

    const currentSignature = safetyPayloadSignature;
    if (safetyDebounceTimerRef.current !== null) {
      window.clearTimeout(safetyDebounceTimerRef.current);
    }
    const timer = window.setTimeout(async () => {
      safetyDebounceTimerRef.current = null;
      const requestId = ++safetyRequestIdRef.current;
      setCheckingSignature(currentSignature);
      setSafetyErrorState(null);
      const res =
        patientsCountRef.current > 1 || parsedPatientIndex > 0
          ? await checkPrescriptionSafety(appointmentId, parsedItems, {
              patientIndex: parsedPatientIndex,
              patientProfileId: activePatientProfileIdRef.current,
            })
          : await checkPrescriptionSafety(appointmentId, parsedItems);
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

    safetyDebounceTimerRef.current = timer;
    return () => {
      safetyRequestIdRef.current += 1;
      if (safetyDebounceTimerRef.current !== null) {
        window.clearTimeout(safetyDebounceTimerRef.current);
        safetyDebounceTimerRef.current = null;
      }
      window.clearTimeout(timer);
    };
  }, [appointmentId, safetyPayloadSignature]);

  const runManualSafetyCheck = async () => {
    if (!appointmentId) return;
    if (safetyDebounceTimerRef.current !== null) {
      window.clearTimeout(safetyDebounceTimerRef.current);
      safetyDebounceTimerRef.current = null;
    }
    const payload = buildSafetyPayload(rows);
    const currentSignature =
      selectedPatientIndex > 0
        ? JSON.stringify({ patientIndex: selectedPatientIndex, items: payload })
        : JSON.stringify(payload);
    const requestId = ++safetyRequestIdRef.current;
    if (payload.length === 0) {
      setCheckingSignature(null);
      setSafetyReportState(null);
      setSafetyErrorState(null);
      return;
    }
    setCheckingSignature(currentSignature);
    setSafetyErrorState(null);
    const res =
      patientsCountRef.current > 1 || selectedPatientIndex > 0
        ? await checkPrescriptionSafety(appointmentId, payload, {
            patientIndex: selectedPatientIndex,
            patientProfileId: activePatientProfileIdRef.current,
          })
        : await checkPrescriptionSafety(appointmentId, payload);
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

  const handleLoadHistory = async () => {
    if (!appointmentId) return;
    const res = await getPrescriptionHistory(appointmentId, {
      patientIndex: selectedPatientIndex,
    });
    if (res.ok && res.data) {
      setVersionHistory(res.data);
      setShowHistory(true);
    } else {
      setError(res.error || "Không thể tải lịch sử phiên bản đơn thuốc");
    }
  };

  const resetSafetyIfEmpty = (nextRows: PrescriptionRow[]) => {
    if (buildSafetyPayload(nextRows).length === 0) {
      if (safetyDebounceTimerRef.current !== null) {
        window.clearTimeout(safetyDebounceTimerRef.current);
        safetyDebounceTimerRef.current = null;
      }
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

  const addRow = () => {
    if (allergyWarning) clearAllergyWarningState();
    setRows([...rows, createEmptyRow()]);
  };

  const removeRow = (rowId: string) => {
    if (rows.length === 1) {
      setError("Phải có ít nhất 1 dòng thuốc trong đơn thuốc");
      return;
    }
    if (allergyWarning) clearAllergyWarningState();
    const nextRows = rows.filter((r) => r.id !== rowId);
    setRows(nextRows);
    resetSafetyIfEmpty(nextRows);
    const newErrors = { ...errors };
    delete newErrors[rowId];
    setErrors(newErrors);
  };

  const updateRow = (rowId: string, field: keyof PrescriptionRow, value: string) => {
    const nextRows = rows.map((r) => (r.id === rowId ? { ...r, [field]: value } : r));
    setRows(nextRows);
    if (allergyWarning) clearAllergyWarningState();
    if (field === "medicineName") resetSafetyIfEmpty(nextRows);
    setErrors((prevErrors) => {
      if (prevErrors[rowId]?.[field as keyof RowErrors]) {
        const newErrors = { ...prevErrors };
        if (newErrors[rowId]) {
          delete newErrors[rowId][field as keyof RowErrors];
          if (Object.keys(newErrors[rowId]).length === 0) delete newErrors[rowId];
        }
        return newErrors;
      }
      return prevErrors;
    });
  };

  const handleInstructionsChange = (rowId: string, newValue: string) => {
    if (allergyWarning) clearAllergyWarningState();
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
    setErrors((prevErrors) => {
      if (prevErrors[rowId]?.customInstructions && newValue !== "OTHER") {
        const newErrors = { ...prevErrors };
        if (newErrors[rowId]) {
          delete newErrors[rowId].customInstructions;
          if (Object.keys(newErrors[rowId]).length === 0) delete newErrors[rowId];
        }
        return newErrors;
      }
      return prevErrors;
    });
  };

  const validate = (): boolean => {
    const newErrors: Record<string, RowErrors> = {};
    let isValid = true;

    rows.forEach((row) => {
      const rowErrors: RowErrors = {};
      if (!row.medicineName?.trim()) {
        rowErrors.medicineName = "Vui lòng nhập tên thuốc";
        isValid = false;
      }
      if (!row.dosageAmount?.trim()) {
        rowErrors.dosageAmount = "Vui lòng nhập số lượng liều lượng";
        isValid = false;
      } else {
        const amount = Number(row.dosageAmount);
        if (Number.isNaN(amount) || amount <= 0) {
          rowErrors.dosageAmount = "Liều lượng phải lớn hơn 0";
          isValid = false;
        }
      }
      if (!row.durationAmount?.trim()) {
        rowErrors.durationAmount = "Vui lòng nhập thời gian dùng";
        isValid = false;
      } else {
        const amount = Number(row.durationAmount);
        if (Number.isNaN(amount) || amount <= 0) {
          rowErrors.durationAmount = "Thời gian dùng phải lớn hơn 0";
          isValid = false;
        }
      }
      if (row.instructions === "OTHER" && !row.customInstructions?.trim()) {
        rowErrors.customInstructions = "Vui lòng nhập hướng dẫn sử dụng cụ thể";
        isValid = false;
      }
      if (Object.keys(rowErrors).length > 0) newErrors[row.id] = rowErrors;
    });

    setErrors(newErrors);
    return isValid;
  };

  const handleSubmit = async (overrideConfirmation = false) => {
    if (!appointmentId || loadingPrescriptions || Boolean(prescriptionLoadError) || !validate()) return;

    const trimmedAmendReason = amendmentReason.trim();
    if (isAmendMode && trimmedAmendReason.length < 5) {
      setAmendmentReasonError("Vui lòng nhập lý do bổ sung/điều chỉnh đơn thuốc (tối thiểu 5 ký tự).");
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
    setAmendmentReasonError("");
    if (!overrideConfirmation) setAllergyWarning(null);

    try {
      const prescriptions: CreatePrescriptionPayload[] = rows.map((row) => {
        const dosage = `${row.dosageAmount} ${row.dosageUnit}`;
        const duration = `${row.durationAmount} ${DURATION_UNITS_LABELS[row.durationUnit] || row.durationUnit}`;
        const instructions =
          row.instructions === "OTHER"
            ? row.customInstructions.trim() || null
            : row.instructions.trim() || null;

        return {
          medicineName: row.medicineName.trim(),
          dosage,
          duration,
          instructions,
          activeIngredient: row.activeIngredient.trim() || null,
          strength: row.strength.trim() || null,
          dosageForm: row.dosageForm.trim() || null,
          dose: row.dose.trim() || dosage,
          frequency: row.frequency.trim() || null,
          durationDays: computeDurationDays(row.durationAmount, row.durationUnit),
          route: row.route.trim() || "Uống",
          quantity: row.quantity.trim() || null,
        };
      });

      const target = {
        patientIndex: selectedPatientIndex,
        patientProfileId: activePatientProfileId,
      };

      let res;
      if (isAmendMode) {
        res = await amendPrescription(appointmentId, prescriptions, trimmedAmendReason, {
          ...target,
          overrideAllergyConfirmation: overrideConfirmation,
          overrideReason: overrideConfirmation ? trimmedReason : undefined,
        });
      } else if (hasExistingForPatient) {
        res = await updatePrescriptions(
          appointmentId,
          prescriptions,
          overrideConfirmation,
          overrideConfirmation ? trimmedReason : undefined,
          target
        );
      } else {
        res = await createPrescriptions(
          appointmentId,
          prescriptions,
          overrideConfirmation,
          overrideConfirmation ? trimmedReason : undefined,
          target
        );
      }

      if (res.ok) {
        navigate(-1);
      } else if (res.isAllergyWarning) {
        setAllergyWarning({
          isWarning: true,
          message: res.error || "Cảnh báo an toàn đơn thuốc!",
          details: res.allergyDetails || [],
        });
      } else {
        setError(res.error || "Không thể lưu đơn thuốc");
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Không thể lưu đơn thuốc");
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = () => {
    navigate(-1);
  };

  const effectiveEdit = hasExistingForPatient;
  const submitLabel = isAmendMode
    ? "Lưu bổ sung đơn (Addendum)"
    : effectiveEdit
      ? "Cập nhật đơn thuốc"
      : "Lưu đơn thuốc";

  if (!appointmentId) {
    return (
      <Modal show={true} onHide={handleCancel} centered>
        <Modal.Header closeButton>
          <Modal.Title>Kê đơn thuốc</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <div className="alert alert-danger">Mã lịch hẹn không hợp lệ</div>
        </Modal.Body>
      </Modal>
    );
  }

  return (
    <>
      <Modal show={true} onHide={handleCancel} centered size="xl" backdrop="static" scrollable>
        <Modal.Header closeButton>
          <Modal.Title>
            {isAmendMode
              ? "Bổ sung / Điều chỉnh đơn thuốc sau hoàn tất"
              : effectiveEdit
                ? "Chỉnh sửa đơn thuốc"
                : "Kê đơn thuốc"}{" "}
            {currentVersion && <Badge bg="secondary">v{currentVersion}</Badge>}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {/* Appointment Info */}
          {appointment && (
            <div className="mb-3 p-3 bg-light rounded">
              <div className="row">
                <div className="col-md-6">
                  <div>
                    <strong>Bệnh nhân:</strong> {appointment.patientName || "N/A"}
                  </div>
                  <div>
                    <strong>Thời gian khám:</strong> {appointment.appointmentDate}{" "}
                    {appointment.appointmentTime}
                  </div>
                </div>
                <div className="col-md-6">
                  <div>
                    <strong>Trạng thái:</strong>{" "}
                    <AppointmentStatus status={normStatus(appointment.status)} withBadge={false} />
                  </div>
                  {appointment.doctorName && (
                    <div>
                      <strong>Bác sĩ phụ trách:</strong> {appointment.doctorName}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Multi-patient tabs */}
          {patientsList.length > 1 && (
            <Tabs
              activeKey={String(selectedPatientIndex)}
              onSelect={(k) => {
                const nextIdx = Number(k || 0);
                if (nextIdx !== selectedPatientIndex) {
                  prescriptionLoadReqRef.current += 1;
                  if (safetyDebounceTimerRef.current !== null) {
                    window.clearTimeout(safetyDebounceTimerRef.current);
                    safetyDebounceTimerRef.current = null;
                  }
                  safetyRequestIdRef.current += 1;
                  setCheckingSignature(null);
                  setSafetyReportState(null);
                  setSafetyErrorState(null);
                  clearAllergyWarningState();
                  setHasExistingForPatient(false);
                  setCurrentVersion(null);
                  setPrescriptionLoadError("");
                  setError("");
                  setAmendmentReason("");
                  setAmendmentReasonError("");
                  setRows([createEmptyRow()]);
                  setErrors({});
                  setLoadingPrescriptions(true);
                  setSelectedPatientIndex(nextIdx);
                }
              }}
              className="mb-3"
            >
              {patientsList.map((p, idx) => (
                <Tab
                  key={idx}
                  eventKey={String(idx)}
                  title={`#${idx + 1}. ${p.fullName}${p.relationship ? ` (${p.relationship})` : ""}`}
                />
              ))}
            </Tabs>
          )}

          {/* Upfront Allergy Banner */}
          {appointment && allergySummary.hasAnyAllergy && (
            <div className="alert alert-danger border border-danger p-3 mb-3" role="alert">
              <div className="fw-bold mb-1">
                ⚠️ Tiền sử dị ứng đã ghi nhận — kiểm tra kỹ trước khi kê đơn:
              </div>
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
                      <span className="fw-semibold">
                        {allergySummary.unattributedAllergies.join(", ")}
                      </span>
                    </li>
                  )}
                </ul>
              ) : (
                <div className="small fw-semibold">{allergySummary.allAllergies.join(", ")}</div>
              )}
            </div>
          )}

          {appointment && !allergySummary.hasAnyAllergy && (
            <div className="alert alert-light border py-2 px-3 mb-3 small text-muted">
              Chưa ghi nhận tiền sử dị ứng thuốc/thực phẩm trên hồ sơ lịch hẹn. Bác sĩ vui lòng hỏi lại bệnh nhân trước khi kê đơn.
            </div>
          )}

          {/* Post-completion Amendment Reason */}
          {isAmendMode && (
            <Form.Group className="mb-3 p-3 border border-warning rounded bg-warning-subtle" controlId="amendment-reason">
              <Form.Label className="fw-semibold small text-dark">
                Lý do bổ sung / điều chỉnh đơn thuốc sau hoàn tất * (tạo phiên bản mới bất biến & lưu AuditLog)
              </Form.Label>
              <Form.Control
                as="textarea"
                rows={2}
                maxLength={500}
                placeholder="Ví dụ: Bệnh nhân báo kích ứng dạ dày sau khi dùng thuốc, đổi sang thuốc tương đương..."
                value={amendmentReason}
                onChange={(e) => {
                  setAmendmentReason(e.target.value);
                  if (amendmentReasonError) setAmendmentReasonError("");
                }}
                isInvalid={!!amendmentReasonError}
              />
              <Form.Control.Feedback type="invalid">{amendmentReasonError}</Form.Control.Feedback>
            </Form.Group>
          )}

          {prescriptionLoadError && (
            <div className="alert alert-danger d-flex justify-content-between align-items-center gap-2">
              <span>{prescriptionLoadError}</span>
              <Button
                variant="outline-danger"
                size="sm"
                onClick={() => setPrescriptionReloadNonce((n) => n + 1)}
              >
                Thử lại
              </Button>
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
                <Form.Control.Feedback type="invalid">{overrideReasonError}</Form.Control.Feedback>
              </Form.Group>
              <div className="d-flex gap-2">
                <Button variant="danger" onClick={() => handleSubmit(true)} disabled={loading}>
                  Xác nhận ghi đè (Override) & Lưu đơn thuốc
                </Button>
                <Button variant="secondary" onClick={clearAllergyWarningState}>
                  Xem lại danh sách thuốc
                </Button>
              </div>
            </div>
          )}

          {/* Prescription Form */}
          <div className="mb-3">
            <div className="d-flex justify-content-between align-items-center mb-3 gap-2 flex-wrap">
              <h6 className="fw-bold mb-0">
                Danh sách thuốc (chuẩn Thông tư 52/2017/TT-BYT)
              </h6>
              <div className="d-flex gap-2 flex-wrap">
                {effectiveEdit && (
                  <>
                    <Button variant="outline-dark" size="sm" onClick={handleLoadHistory}>
                      Lịch sử phiên bản
                    </Button>
                    <Button variant="outline-info" size="sm" onClick={() => setShowPrint(true)}>
                      In / Tải PDF (TT 52)
                    </Button>
                  </>
                )}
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
              <Table bordered hover size="sm">
                <thead className="table-light">
                  <tr>
                    <th style={{ minWidth: 210 }}>Tên thuốc & Hoạt chất *</th>
                    <th style={{ minWidth: 170 }}>Liều lượng / Hàm lượng *</th>
                    <th style={{ minWidth: 160 }}>Thời gian & Số lượng *</th>
                    <th style={{ minWidth: 220 }}>Cách dùng & Hướng dẫn</th>
                    <th style={{ width: 42 }}></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const trimmedName = row.medicineName.trim().toLowerCase();
                    const catalogMatch = trimmedName ? catalogMatchByName.get(trimmedName) : undefined;
                    return (
                      <tr key={row.id}>
                        {/* Medicine Name + Structured Active Ingredient & Dosage Form */}
                        <td>
                          <Form.Control
                            size="sm"
                            type="text"
                            placeholder="Nhập tên biệt dược/thuốc"
                            value={row.medicineName}
                            onChange={(e) => updateRow(row.id, "medicineName", e.target.value)}
                            isInvalid={!!errors[row.id]?.medicineName}
                          />
                          <Form.Control.Feedback type="invalid">
                            {errors[row.id]?.medicineName}
                          </Form.Control.Feedback>
                          <Form.Control
                            size="sm"
                            type="text"
                            className="mt-1"
                            placeholder="Hoạt chất (INN)"
                            value={row.activeIngredient}
                            onChange={(e) => updateRow(row.id, "activeIngredient", e.target.value)}
                          />
                          <Form.Select
                            size="sm"
                            className="mt-1"
                            aria-label="Dạng bào chế"
                            value={row.dosageForm}
                            onChange={(e) => updateRow(row.id, "dosageForm", e.target.value)}
                          >
                            {DOSAGE_FORMS.map((form) => (
                              <option key={form || "none"} value={form}>
                                {form || "-- Dạng bào chế --"}
                              </option>
                            ))}
                          </Form.Select>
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

                        {/* Dosage + Strength + Dose */}
                        <td>
                          <div className="d-flex gap-1">
                            <Form.Control
                              size="sm"
                              type="number"
                              placeholder="Số lượng"
                              min="0.01"
                              step="0.01"
                              value={row.dosageAmount}
                              onChange={(e) => updateRow(row.id, "dosageAmount", e.target.value)}
                              isInvalid={!!errors[row.id]?.dosageAmount}
                              style={{ width: "58%" }}
                            />
                            <Form.Select
                              size="sm"
                              value={row.dosageUnit}
                              onChange={(e) => updateRow(row.id, "dosageUnit", e.target.value)}
                              style={{ width: "42%" }}
                            >
                              {DOSAGE_UNITS.map((unit) => (
                                <option key={unit} value={unit}>
                                  {unit}
                                </option>
                              ))}
                            </Form.Select>
                          </div>
                          {errors[row.id]?.dosageAmount && (
                            <div className="text-danger small mt-1">{errors[row.id]?.dosageAmount}</div>
                          )}
                          <Form.Control
                            size="sm"
                            type="text"
                            className="mt-1"
                            placeholder="Hàm lượng (vd: 500mg)"
                            value={row.strength}
                            onChange={(e) => updateRow(row.id, "strength", e.target.value)}
                          />
                          <Form.Control
                            size="sm"
                            type="text"
                            className="mt-1"
                            placeholder="Liều/lần (vd: 1 viên)"
                            value={row.dose}
                            onChange={(e) => updateRow(row.id, "dose", e.target.value)}
                          />
                        </td>

                        {/* Duration + Total Quantity */}
                        <td>
                          <div className="d-flex gap-1">
                            <Form.Control
                              size="sm"
                              type="number"
                              placeholder="Số ngày/tuần"
                              min="1"
                              step="1"
                              value={row.durationAmount}
                              onChange={(e) => updateRow(row.id, "durationAmount", e.target.value)}
                              isInvalid={!!errors[row.id]?.durationAmount}
                              style={{ width: "58%" }}
                            />
                            <Form.Select
                              size="sm"
                              value={row.durationUnit}
                              onChange={(e) => updateRow(row.id, "durationUnit", e.target.value)}
                              style={{ width: "42%" }}
                            >
                              {DURATION_UNITS.map((unit) => (
                                <option key={unit} value={unit}>
                                  {DURATION_UNITS_LABELS[unit]}
                                </option>
                              ))}
                            </Form.Select>
                          </div>
                          {errors[row.id]?.durationAmount && (
                            <div className="text-danger small mt-1">{errors[row.id]?.durationAmount}</div>
                          )}
                          <Form.Control
                            size="sm"
                            type="text"
                            className="mt-1"
                            placeholder="Tổng SL (vd: 14 viên)"
                            value={row.quantity}
                            onChange={(e) => updateRow(row.id, "quantity", e.target.value)}
                          />
                          <Form.Select
                            size="sm"
                            className="mt-1"
                            aria-label="Đường dùng"
                            value={row.route}
                            onChange={(e) => updateRow(row.id, "route", e.target.value)}
                          >
                            {ROUTES.map((rt) => (
                              <option key={rt} value={rt}>
                                {rt}
                              </option>
                            ))}
                          </Form.Select>
                        </td>

                        {/* Frequency + Instructions */}
                        <td>
                          <Form.Control
                            size="sm"
                            type="text"
                            className="mb-1"
                            placeholder="Tần suất (vd: 2 lần/ngày)"
                            value={row.frequency}
                            onChange={(e) => updateRow(row.id, "frequency", e.target.value)}
                          />
                          <Form.Select
                            size="sm"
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
                                size="sm"
                                type="text"
                                className="mt-1"
                                placeholder="Nhập hướng dẫn cụ thể cho bệnh nhân"
                                value={row.customInstructions}
                                onChange={(e) => updateRow(row.id, "customInstructions", e.target.value)}
                                isInvalid={!!errors[row.id]?.customInstructions}
                              />
                              <Form.Control.Feedback type="invalid">
                                {errors[row.id]?.customInstructions}
                              </Form.Control.Feedback>
                            </>
                          )}
                        </td>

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
            <Button
              variant={isAmendMode ? "warning" : "primary"}
              onClick={() => handleSubmit(false)}
              disabled={loading || loadingPrescriptions || Boolean(prescriptionLoadError)}
            >
              {loading ? "Đang lưu..." : submitLabel}
            </Button>
          </Stack>
        </Modal.Footer>
      </Modal>

      {/* Version History Modal */}
      <Modal show={showHistory} onHide={() => setShowHistory(false)} size="lg" centered scrollable>
        <Modal.Header closeButton>
          <Modal.Title>Lịch sử phiên bản đơn thuốc</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {versionHistory.length === 0 ? (
            <div className="text-muted">Chưa có lịch sử phiên bản.</div>
          ) : (
            versionHistory.map((group) => (
              <div key={`${group.patientIndex}-${group.version}`} className="border rounded p-3 mb-2">
                <div className="d-flex justify-content-between align-items-center mb-2">
                  <div>
                    <Badge bg={group.isLatest ? "success" : "secondary"} className="me-2">
                      v{group.version} {group.isLatest ? "(Hiện hành)" : "(Cũ)"}
                    </Badge>
                    {group.isAmendment && (
                      <Badge bg="warning" text="dark">Bổ sung sau hoàn tất</Badge>
                    )}
                    {group.patientName && (
                      <span className="ms-2 small fw-semibold">{group.patientName}</span>
                    )}
                  </div>
                  <span className="small text-muted">
                    {group.createdAt ? new Date(group.createdAt).toLocaleString("vi-VN") : ""}
                  </span>
                </div>
                {group.amendmentReason && (
                  <div className="small text-warning-emphasis mb-2">
                    <strong>Lý do điều chỉnh:</strong> {group.amendmentReason}
                  </div>
                )}
                <ul className="mb-0 small ps-3">
                  {group.items.map((item) => (
                    <li key={item.id}>
                      <strong>{item.medicineName}</strong>
                      {item.strength ? ` (${item.strength})` : ""} — {item.dose || item.dosage} ·{" "}
                      {item.frequency || item.duration}
                    </li>
                  ))}
                </ul>
              </div>
            ))
          )}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={() => setShowHistory(false)}>
            Đóng
          </Button>
        </Modal.Footer>
      </Modal>

      <PrescriptionPrintModal
        show={showPrint}
        onHide={() => setShowPrint(false)}
        appointmentId={appointmentId}
        patientIndex={selectedPatientIndex}
      />
    </>
  );
}
