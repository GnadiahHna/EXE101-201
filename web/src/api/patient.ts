// src/api/patient.ts
import { http } from "./http";

type UnknownRecord = Record<string, unknown>;

export type PatientIntake = {
  symptoms?: string | null;
  duration?: string | null;
  currentMedications?: string | null;
  allergies?: string[];
  medicalHistory?: string[];
  weightKg?: number | null;
  heightCm?: number | null;
  notes?: string | null;
  submittedAt?: string | null;
};

export type PatientInfo = {
  id: number;
  fullName: string;
  gender?: string;
  phoneNumber?: string;
  dob?: string;
  relationship?: string;
  allergies?: string[];
  medicalHistory?: string[];
  weightKg?: number | null;
  heightCm?: number | null;
  intake?: PatientIntake | null;
  slotId?: number;
  appointmentTime?: string;
  slotStartTime?: string;
  slotEndTime?: string;
  checkedInAt?: string | null;
  checkInMethod?: "QR" | "MANUAL" | null;
  verificationType?: "PHONE_LAST4" | "ID_CARD" | "OTHER" | null;
};

export type CreatePatientInfoPayload = {
  fullName: string;
  gender?: string;
  phoneNumber?: string;
  dob?: string;
  relationship: string;
  allergies?: string[];
  medicalHistory?: string[];
  weightKg?: number | null;
  heightCm?: number | null;
};

export type UpdatePatientInfoPayload = Partial<CreatePatientInfoPayload>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null;

function pickArray<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (isRecord(data)) {
    if (Array.isArray(data.items)) return data.items as T[];
    if (Array.isArray(data.data)) return data.data as T[];
  }
  return [];
}

const pickString = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const pickNullableNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function normalizeStringList(value: unknown): string[] {
  const rawItems = Array.isArray(value)
    ? value
    : typeof value === "string" && value.trim()
      ? value.split(/[,;\n]+/)
      : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of rawItems) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
  }
  return out;
}

export function normalizeIntake(raw: unknown): PatientIntake | null {
  if (!isRecord(raw)) return null;
  const symptoms = pickString(raw.symptoms) ?? null;
  const duration = pickString(raw.duration) ?? null;
  const currentMedications = pickString(raw.currentMedications) ?? null;
  const allergies = normalizeStringList(raw.allergies);
  const medicalHistory = normalizeStringList(raw.medicalHistory);
  const weightKg = pickNullableNumber(raw.weightKg);
  const heightCm = pickNullableNumber(raw.heightCm);
  const notes = pickString(raw.notes) ?? null;
  const submittedAt = pickString(raw.submittedAt) ?? null;

  if (
    !symptoms &&
    !duration &&
    !currentMedications &&
    allergies.length === 0 &&
    medicalHistory.length === 0 &&
    weightKg === null &&
    heightCm === null &&
    !notes &&
    !submittedAt
  ) {
    return null;
  }

  return {
    symptoms,
    duration,
    currentMedications,
    allergies,
    medicalHistory,
    weightKg,
    heightCm,
    notes,
    submittedAt,
  };
}

export function normalizePatientInfo(raw: unknown): PatientInfo {
  const record = isRecord(raw) ? raw : {};
  const allergies = record.allergies !== undefined ? normalizeStringList(record.allergies) : undefined;
  const medicalHistory =
    record.medicalHistory !== undefined ? normalizeStringList(record.medicalHistory) : undefined;
  return {
    id: Number(record.id ?? 0),
    fullName: pickString(record.fullName) ?? pickString(record.name) ?? "",
    gender: pickString(record.gender) ?? pickString(record.sex),
    phoneNumber: pickString(record.phoneNumber) ?? pickString(record.phone),
    dob: pickString(record.dob) ?? pickString(record.dateOfBirth),
    relationship: pickString(record.relationship),
    allergies,
    medicalHistory,
    weightKg: pickNullableNumber(record.weightKg),
    heightCm: pickNullableNumber(record.heightCm),
    intake: normalizeIntake(record.intake),
    slotId: typeof record.slotId === "number" ? record.slotId : undefined,
    appointmentTime: pickString(record.appointmentTime) ?? pickString(record.time),
    slotStartTime: pickString(record.slotStartTime),
    slotEndTime: pickString(record.slotEndTime),
    checkedInAt: pickString(record.checkedInAt) ?? null,
    checkInMethod:
      record.checkInMethod === "QR" || record.checkInMethod === "MANUAL"
        ? record.checkInMethod
        : null,
    verificationType:
      record.verificationType === "PHONE_LAST4" ||
      record.verificationType === "ID_CARD" ||
      record.verificationType === "OTHER"
        ? record.verificationType
        : null,
  };
}

export async function fetchMyPatients(): Promise<PatientInfo[]> {
  const res = await http.get("/patients-info/my");
  return pickArray(res.data).map(normalizePatientInfo);
}

export async function fetchPatientInfoById(id: number): Promise<PatientInfo> {
  const res = await http.get(`/patients-info/${id}`);
  const payload = res.data?.data ?? res.data;
  if (Array.isArray(payload)) {
    const [first] = payload;
    return normalizePatientInfo(first);
  }
  return normalizePatientInfo(payload);
}

export async function createPatientInfo(
  payload: CreatePatientInfoPayload
): Promise<PatientInfo> {
  const res = await http.post("/patients-info/create", payload);
  const data = res.data?.data ?? res.data;
  return normalizePatientInfo(data);
}

export async function updatePatientInfo(
  id: number,
  payload: UpdatePatientInfoPayload
): Promise<PatientInfo> {
  const res = await http.put(`/patients-info/update/${id}`, payload);
  const data = res.data?.data ?? res.data;
  return normalizePatientInfo(data);
}

export async function deletePatientInfo(id: number): Promise<void> {
  await http.delete(`/patients-info/delete/${id}`);
}

