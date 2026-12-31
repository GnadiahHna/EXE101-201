'use strict';

const { PatientProfile } = require('../models');

const dedupeStrings = (...lists) => {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const val = String(raw ?? '').trim();
      if (!val) continue;
      const key = val.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(val);
      }
    }
  }
  return out;
};

/**
 * Enrich appointment(s) with live allergies/medicalHistory from active PatientProfile records:
 * - When `patients[]` is present: batch-query by `patients[].id` and match `ownerId === appt.patientId`.
 * - When `patients[]` is empty (legacy appointments): batch-query all active profiles by `ownerId`
 *   and merge into top-level `appointment.intake` without attributing to a specific patient.
 */
const enrichWithProfileAllergies = async (rawAppointments) => {
  const isSingle = !Array.isArray(rawAppointments);
  const list = isSingle ? [rawAppointments] : rawAppointments;
  if (!list.length) return isSingle ? null : [];

  const profileIds = new Set();
  const legacyOwnerIds = new Set();

  for (const appt of list) {
    const patients = Array.isArray(appt?.patients) ? appt.patients : [];
    if (patients.length > 0) {
      for (const p of patients) {
        const pid = Number(p?.id);
        if (Number.isSafeInteger(pid) && pid >= 1) {
          profileIds.add(pid);
        }
      }
    } else {
      const ownerId = Number(appt?.patientId);
      if (Number.isSafeInteger(ownerId) && ownerId >= 1) {
        legacyOwnerIds.add(ownerId);
      }
    }
  }

  const profileMap = new Map();
  if (profileIds.size > 0) {
    const profiles = await PatientProfile.find({
      id: { $in: Array.from(profileIds) },
      isArchived: false,
    })
      .select('id ownerId allergies medicalHistory')
      .lean();
    for (const prof of profiles) {
      profileMap.set(Number(prof.id), prof);
    }
  }

  const profilesByOwner = new Map();
  if (legacyOwnerIds.size > 0) {
    const legacyProfiles = await PatientProfile.find({
      ownerId: { $in: Array.from(legacyOwnerIds) },
      isArchived: false,
    })
      .select('id ownerId allergies medicalHistory')
      .lean();
    for (const prof of legacyProfiles) {
      const key = Number(prof.ownerId);
      const bucket = profilesByOwner.get(key) || [];
      bucket.push(prof);
      profilesByOwner.set(key, bucket);
    }
  }

  const enriched = list.map((rawAppt) => {
    const appt = typeof rawAppt?.toObject === 'function' ? rawAppt.toObject() : { ...rawAppt };
    const rawPatients = Array.isArray(appt.patients) ? appt.patients : [];
    const baseIntake = appt.intake && typeof appt.intake === 'object' ? { ...appt.intake } : null;

    if (rawPatients.length > 0) {
      const patients = rawPatients.map((p) => {
        const pid = Number(p?.id);
        const profile = Number.isSafeInteger(pid) ? profileMap.get(pid) : null;
        const validProfile =
          profile && Number(profile.ownerId) === Number(appt.patientId) ? profile : null;
        const existingIntake = p?.intake && typeof p.intake === 'object' ? { ...p.intake } : null;
        const allergies = dedupeStrings(
          existingIntake?.allergies,
          p?.allergies,
          validProfile?.allergies,
        );
        const medicalHistory = dedupeStrings(
          existingIntake?.medicalHistory,
          validProfile?.medicalHistory,
        );

        if (!existingIntake && allergies.length === 0 && medicalHistory.length === 0) {
          return { ...p };
        }
        return {
          ...p,
          intake: {
            symptoms: existingIntake?.symptoms ?? null,
            duration: existingIntake?.duration ?? null,
            currentMedications: existingIntake?.currentMedications ?? null,
            allergies,
            medicalHistory,
            weightKg: existingIntake?.weightKg ?? null,
            heightCm: existingIntake?.heightCm ?? null,
            notes: existingIntake?.notes ?? null,
          },
        };
      });

      const mergedTopAllergies = dedupeStrings(
        baseIntake?.allergies,
        ...patients.map((p) => p.intake?.allergies),
      );
      const mergedTopHistory = dedupeStrings(
        baseIntake?.medicalHistory,
        ...patients.map((p) => p.intake?.medicalHistory),
      );

      const intake =
        baseIntake || mergedTopAllergies.length > 0 || mergedTopHistory.length > 0
          ? {
              symptoms: baseIntake?.symptoms ?? null,
              duration: baseIntake?.duration ?? null,
              currentMedications: baseIntake?.currentMedications ?? null,
              allergies: mergedTopAllergies,
              medicalHistory: mergedTopHistory,
              weightKg: baseIntake?.weightKg ?? null,
              heightCm: baseIntake?.heightCm ?? null,
              notes: baseIntake?.notes ?? null,
              submittedAt: baseIntake?.submittedAt ?? null,
            }
          : null;

      return {
        ...appt,
        patients,
        intake,
      };
    }

    // Legacy appointment without patients[]: merge all active profiles of owner as unattributed
    const ownerProfiles = profilesByOwner.get(Number(appt.patientId)) || [];
    const mergedTopAllergies = dedupeStrings(
      baseIntake?.allergies,
      ...ownerProfiles.map((prof) => prof.allergies),
    );
    const mergedTopHistory = dedupeStrings(
      baseIntake?.medicalHistory,
      ...ownerProfiles.map((prof) => prof.medicalHistory),
    );

    const intake =
      baseIntake || mergedTopAllergies.length > 0 || mergedTopHistory.length > 0
        ? {
            symptoms: baseIntake?.symptoms ?? null,
            duration: baseIntake?.duration ?? null,
            currentMedications: baseIntake?.currentMedications ?? null,
            allergies: mergedTopAllergies,
            medicalHistory: mergedTopHistory,
            weightKg: baseIntake?.weightKg ?? null,
            heightCm: baseIntake?.heightCm ?? null,
            notes: baseIntake?.notes ?? null,
            submittedAt: baseIntake?.submittedAt ?? null,
          }
        : null;

    return {
      ...appt,
      patients: [],
      intake,
    };
  });

  return isSingle ? enriched[0] : enriched;
};

module.exports = {
  dedupeStrings,
  enrichWithProfileAllergies,
};
