import { http } from "./http";

export type PrescriptionSafetyItemInput = {
  medicineName: string;
  dosage?: string;
  dose?: string;
  strength?: string;
  frequency?: string;
  instructions?: string;
  activeIngredient?: string;
};

export type SafetyWarning = {
  code: string;
  severity: "CONTRAINDICATED" | "MAJOR" | "HIGH" | "MODERATE" | string;
  message: string;
  title?: string;
  medicineName?: string;
  medicineA?: string;
  medicineB?: string;
  atcCode?: string | null;
  matchedAllergy?: string;
  allergyGroup?: string;
  sourceAllergyGroup?: string | null;
  matchType?: string;
  source?: string;
  condition?: string;
  activeIngredient?: string;
  singleDoseMg?: number;
  maxSingleDoseMg?: number;
  estimatedDailyMg?: number;
  dailyFrequency?: number;
  maxDailyDoseMg?: number;
};

export type UnlistedDrugWarning = {
  medicineName: string;
  code: "UNLISTED_DRUG" | string;
  message: string;
};

export type CatalogMatchItem = {
  medicineName: string;
  found: boolean;
  atcCode: string | null;
  canonicalName: string | null;
  activeIngredient: string | null;
  activeIngredients: string[];
  drugClass: string | null;
  allergyGroup: string | null;
  maxSingleDoseMg: number | null;
  maxDailyDoseMg: number | null;
};

export type SafetySummary = {
  totalMedicines: number;
  catalogMatchedCount: number;
  unlistedCount: number;
  allergyWarningCount: number;
  interactionWarningCount: number;
  contraindicationWarningCount: number;
  doseWarningCount: number;
  blockingCount: number;
  hasWarnings: boolean;
  hasBlockingWarnings: boolean;
};

export type PrescriptionSafetyReport = {
  allergyWarnings: SafetyWarning[];
  interactionWarnings: SafetyWarning[];
  contraindicationWarnings: SafetyWarning[];
  doseWarnings: SafetyWarning[];
  unlistedDrugs: UnlistedDrugWarning[];
  catalogMatches: CatalogMatchItem[];
  blockingWarnings: SafetyWarning[];
  summary: SafetySummary;
};

export type PrescriptionSafetyResponse = {
  ok: boolean;
  data?: PrescriptionSafetyReport;
  error?: string;
};

type UnknownRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is UnknownRecord =>
  typeof value === "object" && value !== null;

export async function checkPrescriptionSafety(
  appointmentId: number,
  prescriptions: PrescriptionSafetyItemInput[],
  target?: { patientIndex?: number; patientProfileId?: number | null }
): Promise<PrescriptionSafetyResponse> {
  try {
    const body: Record<string, unknown> = { prescriptions };
    if (target?.patientIndex !== undefined) body.patientIndex = target.patientIndex;
    if (target?.patientProfileId) body.patientProfileId = target.patientProfileId;
    const res = await http.post(`/prescriptions/safety-check/${appointmentId}`, body);
    const payload = isRecord(res.data) && "data" in res.data ? res.data.data : res.data;
    if (!isRecord(payload)) {
      return { ok: false, error: "Phản hồi kiểm tra dược thư không hợp lệ" };
    }
    return { ok: true, data: payload as unknown as PrescriptionSafetyReport };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Không thể kiểm tra dược thư";
    return { ok: false, error: message };
  }
}
