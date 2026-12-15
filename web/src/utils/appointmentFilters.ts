export interface FilterableAppointment {
  status?: string | null;
  appointmentDate?: string;
  doctorId?: number | string | null;
  doctorName?: string;
  specialtyId?: number | string | null;
  specialtyName?: string;
}

export interface FilterOption {
  value: string;
  label: string;
  count: number;
}

export interface AppointmentFilterOptions {
  statuses: FilterOption[];
  dates: FilterOption[];
  doctors: FilterOption[];
  specialties: FilterOption[];
}

export interface AppointmentFilterValues {
  status: string;
  date: string;
  doctor: string;
  specialty: string;
}

export interface BuildFilterOptionsConfig {
  statusLabels?: Readonly<Record<string, string>>;
}

export const EMPTY_APPOINTMENT_FILTERS: AppointmentFilterValues = {
  status: "",
  date: "",
  doctor: "",
  specialty: "",
};

const STATUS_DISPLAY_ORDER = [
  "PENDING_CONFIRM",
  "CONFIRMED",
  "CHECK_IN",
  "IN_PROGRESS",
  "EXPIRED",
  "COMPLETED",
  "CANCELLED",
  "RESCHEDULED",
  "NO_SHOW",
] as const;

const STATUS_ORDER_INDEX = new Map<string, number>(
  STATUS_DISPLAY_ORDER.map((status, idx) => [status, idx]),
);

const DEFAULT_STATUS_LABELS: Readonly<Record<string, string>> = {
  PENDING_CONFIRM: "Chờ xác nhận",
  CONFIRMED: "Đã xác nhận",
  CHECK_IN: "Đã có mặt",
  IN_PROGRESS: "Đang khám",
  COMPLETED: "Đã xong",
  CANCELLED: "Đã hủy",
  RESCHEDULED: "Đã đổi lịch",
  EXPIRED: "Quá hạn",
  NO_SHOW: "Không đến",
};

export interface ParsedAppointmentDate {
  year: number;
  month: number;
  day: number;
  dayOfWeek: number;
  canonical: string;
}

const VI_WEEKDAYS = [
  "Chủ Nhật",
  "Thứ Hai",
  "Thứ Ba",
  "Thứ Tư",
  "Thứ Năm",
  "Thứ Sáu",
  "Thứ Bảy",
] as const;

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function toTrimmedNonEmptyId(id: number | string | null | undefined): string | null {
  if (typeof id === "number") {
    return Number.isFinite(id) ? String(id) : null;
  }
  if (typeof id === "string") {
    const trimmed = id.trim();
    return trimmed ? trimmed : null;
  }
  return null;
}

/**
 * Parse a `YYYY-MM-DD` string manually without passing the string to `new Date(...)`
 * so timezone offsets never shift the calendar day or weekday.
 */
export function parseAppointmentDate(dateStr?: string | null): ParsedAppointmentDate | null {
  if (typeof dateStr !== "string") return null;
  const trimmed = dateStr.trim();
  const match = ISO_DATE_ONLY_RE.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    return null;
  }

  return {
    year,
    month,
    day,
    dayOfWeek: utcDate.getUTCDay(),
    canonical: `${match[1]}-${match[2]}-${match[3]}`,
  };
}

/**
 * Format `YYYY-MM-DD` into `"Thứ Sáu, 18/12/2026"`. Returns the trimmed input if invalid.
 */
export function formatAppointmentDateOptionLabel(dateStr: string): string {
  const parsed = parseAppointmentDate(dateStr);
  if (!parsed) return String(dateStr || "").trim();

  const weekday = VI_WEEKDAYS[parsed.dayOfWeek] ?? "";
  const dd = String(parsed.day).padStart(2, "0");
  const mm = String(parsed.month).padStart(2, "0");
  return `${weekday}, ${dd}/${mm}/${parsed.year}`;
}

function extractDateKeyLabel(appointment: FilterableAppointment): { value: string; label: string } | null {
  const parsed = parseAppointmentDate(appointment.appointmentDate);
  if (!parsed) return null;
  return {
    value: parsed.canonical,
    label: formatAppointmentDateOptionLabel(parsed.canonical),
  };
}

function extractDoctorKeyLabel(appointment: FilterableAppointment): { value: string; label: string } | null {
  const label = typeof appointment.doctorName === "string" ? appointment.doctorName.trim() : "";
  const idValue = toTrimmedNonEmptyId(appointment.doctorId);
  if (!label || !idValue) return null;
  return {
    value: idValue,
    label,
  };
}

function extractSpecialtyKeyLabel(appointment: FilterableAppointment): { value: string; label: string } | null {
  const label = typeof appointment.specialtyName === "string" ? appointment.specialtyName.trim() : "";
  if (!label) return null;
  // `normalizeAppointment` in web/src/api/appointment.ts may omit `specialtyId`; fall back to trimmed name.
  const idValue = toTrimmedNonEmptyId(appointment.specialtyId);
  return {
    value: idValue ?? label,
    label,
  };
}

function extractStatusKeyLabel(
  appointment: FilterableAppointment,
  statusLabels?: Readonly<Record<string, string>>,
): { value: string; label: string } | null {
  const key = typeof appointment.status === "string" ? appointment.status.trim() : "";
  if (!key) return null;
  const label = statusLabels?.[key] ?? DEFAULT_STATUS_LABELS[key] ?? key;
  return {
    value: key,
    label,
  };
}

function compareStatusOptions(a: FilterOption, b: FilterOption): number {
  const idxA = STATUS_ORDER_INDEX.get(a.value);
  const idxB = STATUS_ORDER_INDEX.get(b.value);
  if (idxA !== undefined && idxB !== undefined) {
    return idxA - idxB;
  }
  if (idxA !== undefined) return -1;
  if (idxB !== undefined) return 1;
  return a.label.localeCompare(b.label, "vi") || a.value.localeCompare(b.value);
}

function collectOptions(
  appointments: readonly FilterableAppointment[],
  extractor: (item: FilterableAppointment) => { value: string; label: string } | null,
  comparator: (a: FilterOption, b: FilterOption) => number,
): FilterOption[] {
  const map = new Map<string, FilterOption>();
  for (const item of appointments) {
    const entry = extractor(item);
    if (!entry) continue;
    const existing = map.get(entry.value);
    if (existing) {
      existing.count += 1;
    } else {
      map.set(entry.value, { value: entry.value, label: entry.label, count: 1 });
    }
  }
  return Array.from(map.values()).sort(comparator);
}

/**
 * Build sorted filter options (`{ value, label, count }`) derived strictly from loaded appointments.
 */
export function buildFilterOptions(
  appointments: readonly FilterableAppointment[],
  config?: BuildFilterOptionsConfig,
): AppointmentFilterOptions {
  if (!Array.isArray(appointments) || appointments.length === 0) {
    return { statuses: [], dates: [], doctors: [], specialties: [] };
  }

  return {
    statuses: collectOptions(
      appointments,
      (item) => extractStatusKeyLabel(item, config?.statusLabels),
      compareStatusOptions,
    ),
    dates: collectOptions(appointments, extractDateKeyLabel, (a, b) => a.value.localeCompare(b.value)),
    doctors: collectOptions(
      appointments,
      extractDoctorKeyLabel,
      (a, b) => a.label.localeCompare(b.label, "vi") || a.value.localeCompare(b.value),
    ),
    specialties: collectOptions(
      appointments,
      extractSpecialtyKeyLabel,
      (a, b) => a.label.localeCompare(b.label, "vi") || a.value.localeCompare(b.value),
    ),
  };
}

function isSelectableValue(value: string, options: readonly FilterOption[]): boolean {
  if (!value || options.length < 2) return false;
  return options.some((opt) => opt.value === value);
}

/**
 * Reset any selected filter that has < 2 options or is no longer present after data changes.
 */
export function sanitizeAppointmentFilters(
  filters: AppointmentFilterValues,
  options: AppointmentFilterOptions,
): AppointmentFilterValues {
  return {
    status: isSelectableValue(filters.status, options.statuses) ? filters.status : "",
    date: isSelectableValue(filters.date, options.dates) ? filters.date : "",
    doctor: isSelectableValue(filters.doctor, options.doctors) ? filters.doctor : "",
    specialty: isSelectableValue(filters.specialty, options.specialties) ? filters.specialty : "",
  };
}

export function hasActiveAppointmentFilters(filters: AppointmentFilterValues): boolean {
  return Boolean(filters.status || filters.date || filters.doctor || filters.specialty);
}

/**
 * Filter appointments with AND logic across selected status, date, doctor, and specialty.
 */
export function applyAppointmentFilters<T extends FilterableAppointment>(
  appointments: readonly T[],
  filters: AppointmentFilterValues,
): T[] {
  if (!Array.isArray(appointments) || appointments.length === 0) {
    return [];
  }

  const { status, date, doctor, specialty } = filters;
  if (!status && !date && !doctor && !specialty) {
    return [...appointments];
  }

  return appointments.filter((item) => {
    if (status) {
      const entry = extractStatusKeyLabel(item);
      if (!entry || entry.value !== status) return false;
    }
    if (date) {
      const entry = extractDateKeyLabel(item);
      if (!entry || entry.value !== date) return false;
    }
    if (doctor) {
      const entry = extractDoctorKeyLabel(item);
      if (!entry || entry.value !== doctor) return false;
    }
    if (specialty) {
      const entry = extractSpecialtyKeyLabel(item);
      if (!entry || entry.value !== specialty) return false;
    }
    return true;
  });
}
