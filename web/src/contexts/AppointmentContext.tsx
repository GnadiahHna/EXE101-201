import { readDraft, writeDraft } from '../utils/patientDraft';
import { useAuth } from '../hooks/useAuth';
import { createContext, useContext, useEffect, useMemo, useReducer } from "react";

export type ShiftName = "MORNING" | "AFTERNOON" | "EVENING";

export type PatientSelection = {
  patientInfoId?: number | null;
  fullName: string;
  phoneNumber: string;
  gender: "Male" | "Female" | "Other";
  dob: string;
  relationship?: string;
  reason?: string;
  symptoms?: string;
  duration?: string;
  allergies?: string[];
  medicalHistory?: string[];
  currentMedications?: string;
  weightKg?: number | null;
  heightCm?: number | null;
};

export type SelectedVoucherInfo = {
  voucherId: number;
  code: string;
  name?: string | null;
  type: "SERVICE_TICKET" | "DISCOUNT";
  discountValue?: number | null;
  expiryDate?: string | null;
};

type State = {
  step: 1 | 2 | 3 | 4;
  specialtyId: number | null;
  specialtyName?: string;
  doctorId: number | null;
  doctorFullName?: string;
  doctorDegree?: string;
  doctorExperience?: string;
  doctorAvatarUrl?: string;
  doctorDescription?: string;
  dateISO: string;
  shiftId: number | null;
  shiftName?: ShiftName;
  shiftLabel?: string;
  shiftAvailableSlots?: number;
  shiftTotalSlots?: number;
  slotId?: number | null;
  slotStartTime?: string;
  slotEndTime?: string;
  slotNumber?: number;
  queueOrder?: number;
  patientSelections: PatientSelection[];
  selectedVouchers: SelectedVoucherInfo[];
};

type Action =
  | { type: "SET_STEP"; step: State["step"] }
  | { type: "SET_SPECIALTY"; id: number | null; name?: string; preserveDoctor?: boolean }
  | {
      type: "SET_DOCTOR";
      id: number | null;
      fullName?: string;
      degree?: string;
      experience?: string;
      avatarUrl?: string;
      description?: string;
      specialtyName?: string;
    }
  | {
      type: "SET_SPECIALTY_AND_DOCTOR";
      specialtyId: number | null;
      specialtyName?: string;
      doctorId: number | null;
      doctorFullName?: string;
      doctorDegree?: string;
      doctorExperience?: string;
      doctorAvatarUrl?: string;
      doctorDescription?: string;
    }
  | { type: "SET_DATE"; value: string }
  | {
      type: "SET_SHIFT";
      id: number | null;
      name?: string;
      start?: string;
      end?: string;
      shiftName?: ShiftName;
      availableSlots?: number;
      totalSlots?: number;
      slotId?: number | null;
      slotStartTime?: string;
      slotEndTime?: string;
      slotNumber?: number;
      queueOrder?: number;
    }
  | { type: "SET_PATIENT_SELECTIONS"; value: PatientSelection[] }
  | { type: "SET_VOUCHER"; value: SelectedVoucherInfo | null; kind?: SelectedVoucherInfo["type"] }
  | { type: "RESET" };

const initial: State = {
  step: 1,
  specialtyId: null,
  doctorId: null,
  dateISO: "",
  shiftId: null,
  patientSelections: [],
  selectedVouchers: [],
};

function reducer(state: State, a: Action): State {
  switch (a.type) {
    case "SET_STEP":
      return { ...state, step: a.step };
    case "SET_SPECIALTY":
      // Nếu preserveDoctor = true, giữ nguyên doctor
      if (a.preserveDoctor) {
        return {
          ...state,
          specialtyId: a.id,
          specialtyName: a.name,
          dateISO: "",
          shiftId: null,
          shiftLabel: undefined,
          shiftName: undefined,
          shiftAvailableSlots: undefined,
          shiftTotalSlots: undefined,
          patientSelections: [],
        };
      }
      return {
        ...state,
        specialtyId: a.id,
        specialtyName: a.name,
        doctorId: null,
        doctorFullName: undefined,
        doctorDegree: undefined,
        doctorExperience: undefined,
        doctorAvatarUrl: undefined,
        doctorDescription: undefined,
        dateISO: "",
        shiftId: null,
        shiftLabel: undefined,
        shiftName: undefined,
        shiftAvailableSlots: undefined,
        shiftTotalSlots: undefined,
        slotId: null,
        slotStartTime: undefined,
        slotEndTime: undefined,
        slotNumber: undefined,
        queueOrder: undefined,
        patientSelections: [],
      };
    case "SET_SPECIALTY_AND_DOCTOR":
      return {
        ...state,
        specialtyId: a.specialtyId,
        specialtyName: a.specialtyName,
        doctorId: a.doctorId,
        doctorFullName: a.doctorFullName,
        doctorDegree: a.doctorDegree,
        doctorExperience: a.doctorExperience,
        doctorAvatarUrl: a.doctorAvatarUrl,
        doctorDescription: a.doctorDescription,
        dateISO: "",
        shiftId: null,
        shiftLabel: undefined,
        shiftName: undefined,
        shiftAvailableSlots: undefined,
        shiftTotalSlots: undefined,
        patientSelections: [],
      };
    case "SET_DOCTOR":
      return {
        ...state,
        doctorId: a.id,
        doctorFullName: a.fullName,
        doctorDegree: a.degree,
        doctorExperience: a.experience,
        doctorAvatarUrl: a.avatarUrl,
        doctorDescription: a.description,
        specialtyName: a.specialtyName ?? state.specialtyName,
        dateISO: "",
        shiftId: null,
        shiftLabel: undefined,
        shiftName: undefined,
        shiftAvailableSlots: undefined,
        shiftTotalSlots: undefined,
        patientSelections: [],
      };
    case "SET_DATE":
      return {
        ...state,
        dateISO: a.value,
        shiftId: null,
        shiftName: undefined,
        shiftLabel: undefined,
        shiftAvailableSlots: undefined,
        shiftTotalSlots: undefined,
        patientSelections: [],
      };
    case "SET_SHIFT":
      return {
        ...state,
        shiftId: a.id,
        shiftName: a.shiftName ?? state.shiftName,
        shiftLabel:
          a.name ??
          (a.start && a.end ? `${a.start} - ${a.end}` : state.shiftLabel),
        shiftAvailableSlots: a.availableSlots,
        shiftTotalSlots: a.totalSlots,
        slotId: a.slotId !== undefined ? a.slotId : null,
        slotStartTime: a.slotStartTime !== undefined ? a.slotStartTime : undefined,
        slotEndTime: a.slotEndTime !== undefined ? a.slotEndTime : undefined,
        slotNumber: a.slotNumber !== undefined ? a.slotNumber : undefined,
        queueOrder: a.queueOrder !== undefined ? a.queueOrder : undefined,
        patientSelections: [],
      };
    case "SET_PATIENT_SELECTIONS":
      return { ...state, patientSelections: a.value };
    case "SET_VOUCHER": {
      const kind = a.value?.type ?? a.kind;
      const other = kind ? state.selectedVouchers.filter((v) => v.type !== kind) : [];
      return { ...state, selectedVouchers: a.value ? [...other, a.value] : other };
    }
    case "RESET":
      return initial;
    default:
      return state;
  }
}

const Ctx = createContext<{ state: State; dispatch: React.Dispatch<Action> } | undefined>(undefined);
export const useAppt = () => {
  const context = useContext(Ctx);
  if (!context) {
    return {
      state: initial,
      dispatch: () => {},
    };
  }
  return context;
};

export function AppointmentProvider({ children }: { children: React.ReactNode }) {
  const { user, authReady } = useAuth();
  if (!authReady) return null;
  const ownerId = String(user?.id ?? 'guest');
  return <AppointmentState key={ownerId} ownerId={ownerId}>{children}</AppointmentState>;
}

function AppointmentState({ ownerId, children }: { ownerId: string; children: React.ReactNode }) {
  const initializer = () => {
    const saved = readDraft('appt', ownerId);
    if (!saved) return initial;
    try {
      const parsed = JSON.parse(saved) as Partial<State> & { appointmentType?: string; selectedVoucher?: SelectedVoucherInfo };
      const selectedVouchers = parsed.selectedVouchers ?? (parsed.selectedVoucher ? [parsed.selectedVoucher] : []);
      delete parsed.selectedVoucher;
      // Never silently turn a saved remote consultation into an in-person visit.
      if (parsed.appointmentType === "ONLINE") return initial;
      delete parsed.appointmentType;
      return {
        ...initial,
        ...parsed,
        selectedVouchers,
        patientSelections: parsed?.patientSelections ?? [],
      };
    } catch {
      return initial;
    }
  };
  const [state, dispatch] = useReducer(reducer, undefined, initializer);
  useEffect(() => writeDraft('appt', ownerId, JSON.stringify(state)), [ownerId, state]);
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
