import { http } from "./http";
import { normalizeAppointment, type Appointment } from "./appointment";

export type VerificationType = "PHONE_LAST4" | "ID_CARD" | "OTHER";

export type CheckinQrTokenPayload = {
  token: string;
  expiresAt: string;
  expiresInSeconds: number;
  patientIndex: number;
  patientName: string;
  appointmentId: number | string;
  appointmentNo: string | null;
};

export type CheckinScanResult = {
  alreadyCheckedIn: boolean;
  message: string;
  patientIndex: number;
  patientName: string;
  checkedInAt: string | null;
  checkInMethod: "QR" | "MANUAL";
  checkedInCount: number;
  totalPatients: number;
  slotStartTime: string | null;
  slotEndTime: string | null;
  doctorName: string | null;
  specialtyName: string | null;
  appointment: Appointment;
};

export type CheckinApiResponse<T> = {
  ok: boolean;
  data?: T;
  error?: string;
  code?: string;
  status?: number;
  aborted?: boolean;
};

type AxiosLikeError = {
  code?: string;
  response?: {
    status?: number;
    data?: {
      message?: string;
      error?: {
        code?: string;
        message?: string;
      };
    };
  };
  message?: string;
};

function isCanceledError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  const errObj = error as AxiosLikeError;
  return errObj?.code === "ERR_CANCELED";
}

function parseApiError(error: unknown, fallbackMessage: string): {
  error: string;
  code?: string;
  status?: number;
} {
  const errObj = error as AxiosLikeError;
  const status = errObj?.response?.status;
  const apiCode = errObj?.response?.data?.error?.code;
  const apiMsg =
    errObj?.response?.data?.error?.message ||
    errObj?.response?.data?.message ||
    (error instanceof Error ? error.message : fallbackMessage);
  return {
    error: apiMsg || fallbackMessage,
    code: apiCode,
    status,
  };
}

export async function fetchPatientCheckinToken(
  appointmentId: number,
  patientIndex: number,
  signal?: AbortSignal,
): Promise<CheckinApiResponse<CheckinQrTokenPayload>> {
  try {
    const res = await http.get(
      `/appointments/${appointmentId}/patients/${patientIndex}/checkin-token`,
      signal ? { signal } : undefined,
    );
    const data = res.data?.data as CheckinQrTokenPayload | undefined;
    if (!data?.token) {
      return { ok: false, error: "Không nhận được dữ liệu mã QR hợp lệ" };
    }
    return { ok: true, data };
  } catch (error) {
    if (isCanceledError(error, signal)) {
      return { ok: false, aborted: true };
    }
    return { ok: false, ...parseApiError(error, "Không thể tạo mã QR check-in") };
  }
}

export async function scanCheckinQrToken(
  token: string,
): Promise<CheckinApiResponse<CheckinScanResult>> {
  try {
    const res = await http.post("/appointments/checkin/scan", { token });
    const raw = res.data?.data;
    if (!raw) {
      return { ok: false, error: "Phản hồi check-in QR không hợp lệ" };
    }
    return {
      ok: true,
      data: {
        ...raw,
        appointment: normalizeAppointment(raw.appointment),
      },
    };
  } catch (error) {
    return { ok: false, ...parseApiError(error, "Quét mã QR check-in thất bại") };
  }
}

export async function manualCheckinPatient(
  appointmentId: number,
  payload: {
    patientIndex: number;
    verificationType?: VerificationType;
    verifyPhoneLast4?: string;
    identityVerified?: boolean;
  },
): Promise<CheckinApiResponse<CheckinScanResult>> {
  try {
    const res = await http.put(`/appointments/checkin/${appointmentId}`, payload);
    const raw = res.data?.data;
    if (!raw) {
      return { ok: false, error: "Phản hồi check-in thủ công không hợp lệ" };
    }
    return {
      ok: true,
      data: {
        ...raw,
        appointment: normalizeAppointment(raw.appointment),
      },
    };
  } catch (error) {
    return { ok: false, ...parseApiError(error, "Check-in thủ công thất bại") };
  }
}
