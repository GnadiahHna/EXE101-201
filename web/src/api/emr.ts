import { http } from "./http";
import type { ActionResponse, CreatePrescriptionPayload, Prescription } from "./prescription";
import type { PatientIntake } from "./patient";

export type SecondaryDiagnosis = {
  icd10Code?: string | null;
  icd10Name?: string | null;
  diagnosis?: string | null;
};

export type Vitals = {
  bloodPressureSys?: number | null;
  bloodPressureDia?: number | null;
  heartRate?: number | null;
  temperatureC?: number | null;
  respiratoryRate?: number | null;
  spo2?: number | null;
  weightKg?: number | null;
  heightCm?: number | null;
};

export type LabAttachment = {
  title: string;
  category: "LAB" | "IMAGING" | "REFERRAL" | "OTHER";
  url: string;
  fileName?: string | null;
  notes?: string | null;
  uploadedAt?: string | null;
  uploadedBy?: number | null;
};

export type MedicalRecordAddendum = {
  reason: string;
  content: string;
  diagnosisUpdate?: string | null;
  followUpDateUpdate?: string | null;
  addedBy: number;
  addedByName?: string | null;
  addedAt: string;
};

export type MedicalRecord = {
  id: number;
  appointmentId: number;
  patientId: number;
  patientProfileId?: number | null;
  patientIndex: number;
  patientName?: string | null;
  doctorId: number;
  chiefComplaint?: string | null;
  clinicalExamNotes?: string | null;
  internalNotes?: string | null;
  diagnosis?: string | null;
  icd10Code?: string | null;
  icd10Name?: string | null;
  secondaryDiagnoses: SecondaryDiagnosis[];
  vitals: Vitals;
  treatmentPlan?: string | null;
  noPrescriptionNeeded: boolean;
  noPrescriptionReason?: string | null;
  followUpDate?: string | null;
  followUpInstructions?: string | null;
  labAttachments: LabAttachment[];
  addenda: MedicalRecordAddendum[];
  version: number;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type UpsertEmrPayload = {
  patientIndex?: number;
  patientProfileId?: number | null;
  chiefComplaint?: string | null;
  clinicalExamNotes?: string | null;
  internalNotes?: string | null;
  diagnosis?: string | null;
  icd10Code?: string | null;
  icd10Name?: string | null;
  secondaryDiagnoses?: SecondaryDiagnosis[];
  vitals?: Vitals;
  treatmentPlan?: string | null;
  noPrescriptionNeeded?: boolean;
  noPrescriptionReason?: string | null;
  followUpDate?: string | null;
  followUpInstructions?: string | null;
  labAttachments?: LabAttachment[];
};

export type AddEmrAddendumPayload = {
  patientIndex?: number;
  patientProfileId?: number | null;
  reason: string;
  content: string;
  diagnosisUpdate?: string | null;
  followUpDateUpdate?: string | null;
};

export type Icd10Entry = {
  code: string;
  nameVi: string;
  category: string;
};

export type PrescriptionVersionGroup = {
  patientIndex: number;
  patientProfileId?: number | null;
  patientName?: string | null;
  version: number;
  isLatest: boolean;
  isAmendment: boolean;
  amendmentReason?: string | null;
  prescribedBy?: number | null;
  createdAt?: string | null;
  supersededAt?: string | null;
  items: Prescription[];
};

export type PrescriptionPrintData = {
  clinic: {
    name: string;
    address: string;
    hotline: string;
  };
  appointmentId: number;
  appointmentNo: string;
  appointmentDate: string;
  appointmentTime: string;
  appointmentStatus: string;
  reason?: string | null;
  patientIndex: number;
  patientProfileId?: number | null;
  patient: {
    fullName: string;
    gender?: string;
    dob?: string | null;
    phoneNumber?: string | null;
    relationship?: string | null;
  };
  patients: Array<{
    patientIndex: number;
    patientProfileId?: number | null;
    fullName: string;
    relationship?: string | null;
  }>;
  doctor: {
    id?: number | null;
    fullName: string;
    degree?: string | null;
    practiceLicenseNo?: string | null;
    signatureLabel?: string | null;
  };
  emr: {
    diagnosis?: string | null;
    icd10Code?: string | null;
    icd10Name?: string | null;
    secondaryDiagnoses: SecondaryDiagnosis[];
    vitals: Vitals;
    treatmentPlan?: string | null;
    noPrescriptionNeeded: boolean;
    noPrescriptionReason?: string | null;
    followUpDate?: string | null;
    followUpInstructions?: string | null;
    addenda: MedicalRecordAddendum[];
  } | null;
  version: number;
  availableVersions: number[];
  isAmendment: boolean;
  amendmentReason?: string | null;
  prescribedAt?: string | null;
  medicines: Prescription[];
};

export type DoctorPatientSummary = {
  patientKey: string;
  patientProfileId?: number | null;
  fullName: string;
  gender?: string;
  dob?: string | null;
  phoneNumber?: string | null;
  relationship?: string | null;
  allergies: string[];
  medicalHistory: string[];
  visitCount: number;
  completedCount: number;
  latestVisitDate?: string | null;
  latestVisitTime?: string | null;
  latestStatus?: string | null;
  latestDiagnosis?: string | null;
  latestIcd10Code?: string | null;
  latestIcd10Name?: string | null;
  latestFollowUpDate?: string | null;
};

export type DoctorPatientVisit = {
  appointmentId: number;
  appointmentNo: string;
  appointmentDate: string;
  appointmentTime: string;
  status: string;
  type?: string;
  reason?: string | null;
  specialtyName?: string | null;
  patientIndex: number;
  intake?: PatientIntake | null;
  medicalRecord?: MedicalRecord | null;
  prescriptions: Prescription[];
  prescriptionVersionCount: number;
};

export type DoctorPatientHistoryResponse = {
  patient: {
    patientKey: string;
    patientProfileId?: number | null;
    fullName: string;
    gender?: string;
    dob?: string | null;
    phoneNumber?: string | null;
    relationship?: string | null;
    allergies: string[];
    medicalHistory: string[];
    visitCount: number;
  };
  visits: DoctorPatientVisit[];
};

export type PaginationMeta = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
};

const extractError = (err: unknown, fallback: string): string => {
  if (typeof err === "object" && err !== null && "response" in err) {
    const resp = (err as { response?: { data?: { message?: string; error?: { message?: string } } } }).response;
    const msg = resp?.data?.error?.message || resp?.data?.message;
    if (typeof msg === "string" && msg.trim()) return msg.trim();
  }
  return err instanceof Error ? err.message : fallback;
};

export async function searchIcd10(q: string): Promise<Icd10Entry[]> {
  try {
    const res = await http.get("/emr/icd10", { params: { q } });
    return Array.isArray(res.data?.data) ? (res.data.data as Icd10Entry[]) : [];
  } catch {
    return [];
  }
}

export async function getEmrByAppointment(
  appointmentId: number
): Promise<ActionResponse<MedicalRecord[]>> {
  try {
    const res = await http.get(`/emr/appointments/${appointmentId}`);
    return {
      ok: true,
      data: Array.isArray(res.data?.data) ? (res.data.data as MedicalRecord[]) : [],
    };
  } catch (err) {
    return { ok: false, error: extractError(err, "Không thể tải hồ sơ bệnh án") };
  }
}

export async function saveEmrRecord(
  appointmentId: number,
  payload: UpsertEmrPayload
): Promise<ActionResponse<MedicalRecord>> {
  try {
    const res = await http.put(`/emr/appointments/${appointmentId}`, payload);
    return { ok: true, data: res.data?.data as MedicalRecord };
  } catch (err) {
    return { ok: false, error: extractError(err, "Không thể lưu hồ sơ bệnh án") };
  }
}

export async function addEmrAddendum(
  appointmentId: number,
  payload: AddEmrAddendumPayload
): Promise<ActionResponse<MedicalRecord>> {
  try {
    const res = await http.post(`/emr/appointments/${appointmentId}/addendum`, payload);
    return { ok: true, data: res.data?.data as MedicalRecord };
  } catch (err) {
    return { ok: false, error: extractError(err, "Không thể thêm ghi chú bổ sung") };
  }
}

export async function getPrescriptionHistory(
  appointmentId: number,
  opts?: { patientIndex?: number; patientProfileId?: number | null }
): Promise<ActionResponse<PrescriptionVersionGroup[]>> {
  try {
    const params: Record<string, string | number> = {};
    if (opts?.patientIndex !== undefined) params.patientIndex = opts.patientIndex;
    if (opts?.patientProfileId) params.patientProfileId = opts.patientProfileId;
    const res = await http.get(`/prescriptions/history/${appointmentId}`, { params });
    return {
      ok: true,
      data: Array.isArray(res.data?.data)
        ? (res.data.data as PrescriptionVersionGroup[])
        : [],
    };
  } catch (err) {
    return { ok: false, error: extractError(err, "Không thể tải lịch sử phiên bản đơn thuốc") };
  }
}

export async function amendPrescription(
  appointmentId: number,
  prescriptions: CreatePrescriptionPayload[],
  amendmentReason: string,
  opts?: {
    patientIndex?: number;
    patientProfileId?: number | null;
    overrideAllergyConfirmation?: boolean;
    overrideReason?: string;
  }
): Promise<ActionResponse<Prescription[]>> {
  try {
    const body: Record<string, unknown> = {
      prescriptions,
      amendmentReason: amendmentReason.trim(),
      overrideAllergyConfirmation: Boolean(opts?.overrideAllergyConfirmation),
    };
    if (opts?.patientIndex !== undefined) body.patientIndex = opts.patientIndex;
    if (opts?.patientProfileId) body.patientProfileId = opts.patientProfileId;
    if (opts?.overrideReason?.trim()) body.overrideReason = opts.overrideReason.trim();
    const res = await http.post(`/prescriptions/amend/${appointmentId}`, body);
    return {
      ok: true,
      data: Array.isArray(res.data?.data) ? (res.data.data as Prescription[]) : [],
    };
  } catch (err) {
    const respData =
      typeof err === "object" && err !== null && "response" in err
        ? (err as {
            response?: {
              data?: {
                message?: string;
                code?: string;
                error?: { code?: string; message?: string; details?: unknown };
              };
            };
          }).response?.data
        : undefined;
    const errorCode = respData?.error?.code || respData?.code;
    const errorMessage = extractError(err, "Không thể bổ sung đơn thuốc");
    const rawDetails = respData?.error?.details;
    const allergyDetails = Array.isArray(rawDetails)
      ? rawDetails
          .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
          .map((item) => ({
            code: typeof item.code === "string" ? item.code : undefined,
            severity: typeof item.severity === "string" ? item.severity : undefined,
            medicineName: typeof item.medicineName === "string" ? item.medicineName : undefined,
            patientName: typeof item.patientName === "string" ? item.patientName : null,
            message:
              typeof item.message === "string"
                ? item.message
                : "Cảnh báo an toàn đơn thuốc",
          }))
      : undefined;
    return {
      ok: false,
      error: errorMessage,
      errorCode,
      isAllergyWarning: errorCode === "ALLERGY_WARNING",
      allergyDetails,
    };
  }
}

export async function getPrescriptionPrintData(
  appointmentId: number,
  opts?: { patientIndex?: number; version?: number }
): Promise<ActionResponse<PrescriptionPrintData>> {
  try {
    const params: Record<string, number> = {};
    if (opts?.patientIndex !== undefined) params.patientIndex = opts.patientIndex;
    if (opts?.version !== undefined) params.version = opts.version;
    const res = await http.get(`/prescriptions/print-data/${appointmentId}`, { params });
    return { ok: true, data: res.data?.data as PrescriptionPrintData };
  } catch (err) {
    return { ok: false, error: extractError(err, "Không thể tải bản in đơn thuốc") };
  }
}

export async function downloadPrescriptionPdf(
  appointmentId: number,
  opts?: { patientIndex?: number; version?: number; fileName?: string }
): Promise<ActionResponse> {
  try {
    const params: Record<string, number> = {};
    if (opts?.patientIndex !== undefined) params.patientIndex = opts.patientIndex;
    if (opts?.version !== undefined) params.version = opts.version;
    const res = await http.get(`/prescriptions/pdf/${appointmentId}`, {
      params,
      responseType: "blob",
    });
    const blob = new Blob([res.data as BlobPart], { type: "application/pdf" });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download =
      opts?.fileName ||
      `don-thuoc-${appointmentId}-p${opts?.patientIndex ?? 0}-v${opts?.version ?? "latest"}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: extractError(err, "Không thể tải file PDF đơn thuốc") };
  }
}

export async function fetchDoctorPatients(params?: {
  search?: string;
  page?: number;
  limit?: number;
}): Promise<{ ok: boolean; data: DoctorPatientSummary[]; pagination?: PaginationMeta; error?: string }> {
  try {
    const res = await http.get("/doctor/patients", { params });
    return {
      ok: true,
      data: Array.isArray(res.data?.data) ? (res.data.data as DoctorPatientSummary[]) : [],
      pagination: res.data?.pagination as PaginationMeta | undefined,
    };
  } catch (err) {
    return {
      ok: false,
      data: [],
      error: extractError(err, "Không thể tải danh sách bệnh nhân"),
    };
  }
}

export async function fetchDoctorPatientHistory(
  patientKey: string
): Promise<ActionResponse<DoctorPatientHistoryResponse>> {
  try {
    const res = await http.get(`/doctor/patients/${encodeURIComponent(patientKey)}/history`);
    return { ok: true, data: res.data?.data as DoctorPatientHistoryResponse };
  } catch (err) {
    return { ok: false, error: extractError(err, "Không thể tải lịch sử khám bệnh nhân") };
  }
}
