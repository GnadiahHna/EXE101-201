// src/api/prescription.ts
import { http } from "./http";
import type { PrescriptionSafetyReport } from "./prescriptionSafety";

/** ===== Types ===== */
export type Prescription = {
  id: number | string;
  patientIndex?: number;
  patientProfileId?: number | null;
  patientName?: string | null;
  medicineName?: string | null;
  dosage?: string | null;
  duration?: string | null;
  instructions?: string | null;
  strength?: string | null;
  dosageForm?: string | null;
  dose?: string | null;
  frequency?: string | null;
  durationDays?: number | null;
  route?: string | null;
  activeIngredient?: string | null;
  quantity?: string | null;
  version?: number;
  isLatest?: boolean;
  isAmendment?: boolean;
  amendmentReason?: string | null;
  allergyWarningAcknowledged?: boolean;
  allergyOverrideReason?: string | null;
  createdAt?: string;
  appointmentId?: number | string;
};

export type PrescriptionTargetPatient = {
  patientIndex?: number;
  patientProfileId?: number | null;
};

export type AllergyWarningDetail = {
  code?: string;
  severity?: string;
  medicineName?: string;
  medicineA?: string;
  medicineB?: string;
  matchedAllergy?: string;
  allergyGroup?: string;
  patientIndex?: number | null;
  patientId?: number | null;
  patientName?: string | null;
  message: string;
};

export type CreatePrescriptionPayload = {
  medicineName?: string | null;
  dosage?: string | null;
  duration?: string | null;
  instructions?: string | null;
  strength?: string | null;
  dosageForm?: string | null;
  dose?: string | null;
  frequency?: string | null;
  durationDays?: number | null;
  route?: string | null;
  activeIngredient?: string | null;
  quantity?: string | null;
  overrideAllergyConfirmation?: boolean;
  overrideReason?: string;
};

export type ActionResponse<T = unknown> = {
  ok: boolean;
  data?: T;
  error?: string;
  errorCode?: string;
  isAllergyWarning?: boolean;
  allergyDetails?: AllergyWarningDetail[];
  meta?: {
    safetyReport?: PrescriptionSafetyReport;
  };
};

/** ===== Utilities ===== */
type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null;

const normalizePrescription = (raw: unknown): Prescription => {
  const record = isRecord(raw) ? raw : {};
  const appointment = isRecord(record.appointment) ? record.appointment : undefined;
  const rawId = record.id;
  const rawAppointmentId = record.appointmentId ?? appointment?.id;
  return {
    id: typeof rawId === "number" || typeof rawId === "string" ? rawId : 0,
    patientIndex: typeof record.patientIndex === "number" ? record.patientIndex : 0,
    patientProfileId: typeof record.patientProfileId === "number" ? record.patientProfileId : null,
    patientName: typeof record.patientName === "string" ? record.patientName : null,
    medicineName: typeof record.medicineName === "string" ? record.medicineName : null,
    dosage: typeof record.dosage === "string" ? record.dosage : null,
    duration: typeof record.duration === "string" ? record.duration : null,
    instructions: typeof record.instructions === "string" ? record.instructions : null,
    strength: typeof record.strength === "string" ? record.strength : null,
    dosageForm: typeof record.dosageForm === "string" ? record.dosageForm : null,
    dose: typeof record.dose === "string" ? record.dose : null,
    frequency: typeof record.frequency === "string" ? record.frequency : null,
    durationDays: typeof record.durationDays === "number" ? record.durationDays : null,
    route: typeof record.route === "string" ? record.route : "Uống",
    activeIngredient: typeof record.activeIngredient === "string" ? record.activeIngredient : null,
    quantity: typeof record.quantity === "string" ? record.quantity : null,
    version: typeof record.version === "number" ? record.version : 1,
    isLatest: typeof record.isLatest === "boolean" ? record.isLatest : true,
    isAmendment: typeof record.isAmendment === "boolean" ? record.isAmendment : false,
    amendmentReason: typeof record.amendmentReason === "string" ? record.amendmentReason : null,
    allergyWarningAcknowledged:
      typeof record.allergyWarningAcknowledged === "boolean"
        ? record.allergyWarningAcknowledged
        : undefined,
    allergyOverrideReason:
      typeof record.allergyOverrideReason === "string" ? record.allergyOverrideReason : null,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : undefined,
    appointmentId:
      typeof rawAppointmentId === "number" || typeof rawAppointmentId === "string"
        ? rawAppointmentId
        : undefined,
  };
};

const extractArray = (data: unknown): unknown[] => {
  if (Array.isArray(data)) return data;
  if (isRecord(data) && Array.isArray(data.data)) return data.data;
  return [];
};

const extractObject = (data: unknown): unknown =>
  isRecord(data) && "data" in data ? (data.data as unknown) : data;

const extractSafetyMeta = (
  data: unknown
): { safetyReport?: PrescriptionSafetyReport } | undefined => {
  if (!isRecord(data) || !isRecord(data.meta)) return undefined;
  if (!isRecord(data.meta.safetyReport)) return undefined;
  return {
    safetyReport: data.meta.safetyReport as unknown as PrescriptionSafetyReport,
  };
};

const toErrorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : fallback;

const parseAllergyDetails = (rawDetails: unknown): AllergyWarningDetail[] => {
  if (!Array.isArray(rawDetails)) return [];
  const results: AllergyWarningDetail[] = [];
  for (const item of rawDetails) {
    if (typeof item === "string" && item.trim()) {
      results.push({ message: item.trim() });
    } else if (isRecord(item)) {
      const message =
        typeof item.message === "string" && item.message.trim()
          ? item.message.trim()
          : `Cảnh báo an toàn đơn thuốc ${typeof item.medicineName === "string" ? item.medicineName : ""}`.trim();
      results.push({
        code: typeof item.code === "string" ? item.code : undefined,
        severity: typeof item.severity === "string" ? item.severity : undefined,
        medicineName: typeof item.medicineName === "string" ? item.medicineName : undefined,
        medicineA: typeof item.medicineA === "string" ? item.medicineA : undefined,
        medicineB: typeof item.medicineB === "string" ? item.medicineB : undefined,
        matchedAllergy: typeof item.matchedAllergy === "string" ? item.matchedAllergy : undefined,
        allergyGroup: typeof item.allergyGroup === "string" ? item.allergyGroup : undefined,
        patientIndex: typeof item.patientIndex === "number" ? item.patientIndex : null,
        patientId: typeof item.patientId === "number" ? item.patientId : null,
        patientName: typeof item.patientName === "string" ? item.patientName : null,
        message,
      });
    }
  }
  return results;
};

const extractApiErrorResponse = <T,>(
  error: unknown,
  fallback: string
): ActionResponse<T> => {
  const responseData =
    isRecord(error) && isRecord(error.response) && isRecord(error.response.data)
      ? error.response.data
      : null;
  const nestedError =
    responseData && isRecord(responseData.error) ? responseData.error : null;

  const errorCode =
    (nestedError && typeof nestedError.code === "string" ? nestedError.code : undefined) ??
    (responseData && typeof responseData.code === "string" ? responseData.code : undefined);

  const errorMessage =
    (nestedError && typeof nestedError.message === "string" ? nestedError.message : undefined) ??
    (responseData && typeof responseData.message === "string" ? responseData.message : undefined) ??
    toErrorMessage(error, fallback);

  const rawDetails =
    (nestedError && nestedError.details !== undefined ? nestedError.details : undefined) ??
    (responseData && responseData.details !== undefined ? responseData.details : undefined) ??
    (responseData && responseData.conflicts !== undefined ? responseData.conflicts : undefined);

  const allergyDetails = parseAllergyDetails(rawDetails);

  if (errorCode === "ALLERGY_WARNING") {
    return {
      ok: false,
      error: errorMessage || "Cảnh báo an toàn đơn thuốc với tiền sử bệnh nhân!",
      errorCode,
      isAllergyWarning: true,
      allergyDetails,
    };
  }

  return {
    ok: false,
    error: errorMessage,
    errorCode,
    allergyDetails: allergyDetails.length > 0 ? allergyDetails : undefined,
  };
};

/** 🔵 DOCTOR — Tạo prescription cho appointment */
export async function createPrescription(
  appointmentId: number,
  payload?: CreatePrescriptionPayload
): Promise<ActionResponse<Prescription>> {
  try {
    const body: CreatePrescriptionPayload =
      payload ?? {
        medicineName: null,
        dosage: null,
        duration: null,
        instructions: null,
      };
    const res = await http.post(`/prescriptions/create/${appointmentId}`, body);
    const prescription = normalizePrescription(extractObject(res.data));
    return { ok: true, data: prescription, meta: extractSafetyMeta(res.data) };
  } catch (error: unknown) {
    return extractApiErrorResponse<Prescription>(error, "Failed to create prescription");
  }
}

/** Lấy danh sách prescriptions theo appointment ID */
export async function getPrescriptionsByAppointment(
  appointmentId: number,
  opts?: { patientIndex?: number; patientProfileId?: number | null; version?: number }
): Promise<ActionResponse<Prescription[]>> {
  try {
    const params: Record<string, number> = {};
    if (opts?.patientIndex !== undefined) params.patientIndex = opts.patientIndex;
    if (opts?.patientProfileId) params.patientProfileId = opts.patientProfileId;
    if (opts?.version !== undefined) params.version = opts.version;
    const res = await http.get(`/prescriptions/by-appointment/${appointmentId}`, { params });
    const payload = extractArray(res.data);
    return { ok: true, data: payload.map(normalizePrescription) };
  } catch (error: unknown) {
    return { ok: false, error: toErrorMessage(error, "Failed to fetch prescriptions") };
  }
}

/** 🔵 DOCTOR — Tạo nhiều prescriptions cho appointment cùng lúc */
export async function createPrescriptions(
  appointmentId: number,
  prescriptions: CreatePrescriptionPayload[],
  overrideAllergyConfirmation = false,
  overrideReason?: string,
  target?: PrescriptionTargetPatient
): Promise<ActionResponse<Prescription[]>> {
  try {
    const body: Record<string, unknown> = {
      prescriptions,
      overrideAllergyConfirmation,
    };
    if (overrideReason && overrideReason.trim()) {
      body.overrideReason = overrideReason.trim();
    }
    if (target?.patientIndex !== undefined) {
      body.patientIndex = target.patientIndex;
    }
    if (target?.patientProfileId) {
      body.patientProfileId = target.patientProfileId;
    }
    const res = await http.post(`/prescriptions/batch-create/${appointmentId}`, body);
    const payload = extractArray(res.data);
    return {
      ok: true,
      data: payload.map(normalizePrescription),
      meta: extractSafetyMeta(res.data),
    };
  } catch (error: unknown) {
    return extractApiErrorResponse<Prescription[]>(error, "Failed to create prescriptions");
  }
}

/** 🔵 DOCTOR — Cập nhật prescriptions cho appointment (tạo version bất biến mới khi IN_PROGRESS) */
export async function updatePrescriptions(
  appointmentId: number,
  prescriptions: CreatePrescriptionPayload[],
  overrideAllergyConfirmation = false,
  overrideReason?: string,
  target?: PrescriptionTargetPatient
): Promise<ActionResponse<Prescription[]>> {
  try {
    const body: Record<string, unknown> = {
      prescriptions,
      overrideAllergyConfirmation,
    };
    if (overrideReason && overrideReason.trim()) {
      body.overrideReason = overrideReason.trim();
    }
    if (target?.patientIndex !== undefined) {
      body.patientIndex = target.patientIndex;
    }
    if (target?.patientProfileId) {
      body.patientProfileId = target.patientProfileId;
    }
    const res = await http.put(`/prescriptions/update/${appointmentId}`, body);
    const payload = extractArray(res.data);
    return {
      ok: true,
      data: payload.map(normalizePrescription),
      meta: extractSafetyMeta(res.data),
    };
  } catch (error: unknown) {
    return extractApiErrorResponse<Prescription[]>(error, "Failed to update prescriptions");
  }
}
