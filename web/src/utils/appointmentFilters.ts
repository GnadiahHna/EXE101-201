export interface FilterableAppointment {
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
  dates: FilterOption[];
  doctors: FilterOption[];
  specialties: FilterOption[];
}

export interface AppointmentFilterValues {
  date: string;
  doctor: string;
  specialty: string;
}

export const EMPTY_APPOINTMENT_FILTERS: AppointmentFilterValues = {
  date: "",
  doctor: "",
  specialty: "",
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
): AppointmentFilterOptions {
  if (!Array.isArray(appointments) || appointments.length === 0) {
    return { dates: [], doctors: [], specialties: [] };
  }

  return {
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
    date: isSelectableValue(filters.date, options.dates) ? filters.date : "",
    doctor: isSelectableValue(filters.doctor, options.doctors) ? filters.doctor : "",
    specialty: isSelectableValue(filters.specialty, options.specialties) ? filters.specialty : "",
  };
}

export function hasActiveAppointmentFilters(filters: AppointmentFilterValues): boolean {
  return Boolean(filters.date || filters.doctor || filters.specialty);
}

/**
 * Filter appointments with AND logic across selected date, doctor, and specialty.
 */
export function applyAppointmentFilters<T extends FilterableAppointment>(
  appointments: readonly T[],
  filters: AppointmentFilterValues,
): T[] {
  if (!Array.isArray(appointments) || appointments.length === 0) {
    return [];
  }

  const { date, doctor, specialty } = filters;
  if (!date && !doctor && !specialty) {
    return [...appointments];
  }

  return appointments.filter((item) => {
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
