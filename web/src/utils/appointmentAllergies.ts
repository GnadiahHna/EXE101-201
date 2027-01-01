import type { Appointment } from "../api/appointment";
import { normalizeStringList } from "../api/patient";

export type PatientAllergyEntry = {
  patientIndex: number;
  patientId?: number;
  fullName: string;
  relationship?: string;
  allergies: string[];
};

export type AppointmentAllergySummary = {
  perPatient: PatientAllergyEntry[];
  unattributedAllergies: string[];
  allAllergies: string[];
  hasAnyAllergy: boolean;
};

/**
 * Extract deduplicated per-patient and appointment-level allergies cleanly
 * for doctor detail modals and prescription safety banners.
 */
export function extractAppointmentAllergies(
  appointment: Appointment | null | undefined
): AppointmentAllergySummary {
  if (!appointment) {
    return {
      perPatient: [],
      unattributedAllergies: [],
      allAllergies: [],
      hasAnyAllergy: false,
    };
  }

  const patients = Array.isArray(appointment.patients) ? appointment.patients : [];
  const topAllergies = normalizeStringList(appointment.intake?.allergies);
  const allSeen = new Set<string>();
  const allAllergies: string[] = [];

  const pushUniqueAll = (items: string[]) => {
    for (const item of items) {
      const key = item.toLowerCase();
      if (!allSeen.has(key)) {
        allSeen.add(key);
        allAllergies.push(item);
      }
    }
  };

  const perPatient: PatientAllergyEntry[] = patients.map((p, idx) => {
    const combined = normalizeStringList([
      ...(p.intake?.allergies ?? []),
      ...(p.allergies ?? []),
      ...(patients.length === 1 ? topAllergies : []),
    ]);
    pushUniqueAll(combined);
    return {
      patientIndex: idx,
      patientId: p.id || undefined,
      fullName: p.fullName || `Bệnh nhân #${idx + 1}`,
      relationship: p.relationship,
      allergies: combined,
    };
  });

  const unattributedAllergies =
    patients.length === 1
      ? []
      : topAllergies.filter((item) => !allSeen.has(item.toLowerCase()));

  pushUniqueAll(unattributedAllergies);

  return {
    perPatient,
    unattributedAllergies,
    allAllergies,
    hasAnyAllergy: allAllergies.length > 0,
  };
}
