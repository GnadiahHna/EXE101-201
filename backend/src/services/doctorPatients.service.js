const crypto = require('crypto');
const { Appointment, MedicalRecord, PatientProfile, Prescription, Specialty, User } = require('../models');
const ApiError = require('../utils/ApiError');
const { parsePagination, buildPaginationMeta } = require('../utils/pagination');
const {
  filterLatestPerPatient,
  reconcilePendingPrescriptionsForAppointment,
  serialize: serializePrescriptions,
} = require('./doctorPrescription.service');
const {
  reconcilePendingEmrForAppointment,
  serializeRecord,
} = require('./emr.service');

const normalizeFold = (value) =>
  String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();

const slugName = (name) =>
  normalizeFold(name)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'patient';

const digitsOnly = (value) => String(value || '').replace(/\D+/g, '');

const profileMatchKey = (ownerId, fullName, dob, phoneNumber, gender) =>
  `${ownerId}|${normalizeFold(fullName)}|${normalizeFold(dob)}|${digitsOnly(phoneNumber)}|${normalizeFold(gender || 'other')}`;

const dedupeStrings = (...lists) => {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const cleaned = String(entry ?? '').trim();
      if (!cleaned) continue;
      const key = cleaned.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(cleaned);
      }
    }
  }
  return out;
};

const mergeSinglePatientIntake = (patientIntake, appointmentIntake) => {
  if (!appointmentIntake) return patientIntake || null;
  if (!patientIntake) return appointmentIntake;
  return {
    symptoms: patientIntake.symptoms || appointmentIntake.symptoms || null,
    duration: patientIntake.duration || appointmentIntake.duration || null,
    currentMedications: patientIntake.currentMedications || appointmentIntake.currentMedications || null,
    allergies: dedupeStrings(patientIntake.allergies, appointmentIntake.allergies),
    medicalHistory: dedupeStrings(patientIntake.medicalHistory, appointmentIntake.medicalHistory),
    weightKg: patientIntake.weightKg ?? appointmentIntake.weightKg ?? null,
    heightCm: patientIntake.heightCm ?? appointmentIntake.heightCm ?? null,
    notes: patientIntake.notes || appointmentIntake.notes || null,
  };
};

const buildInlinePatientKey = (ownerId, fullName, dob, phoneNumber, gender) => {
  const slug = slugName(fullName);
  const dobPart = normalizeFold(dob || '') || 'nodob';
  const phonePart = digitsOnly(phoneNumber || '') || 'nophone';
  const genderPart = normalizeFold(gender || 'other') || 'other';
  const digest = crypto
    .createHash('sha256')
    .update(`${slug}|${dobPart}|${phonePart}|${genderPart}`)
    .digest('hex')
    .slice(0, 12);
  return `inline:${ownerId}:${slug}:${digest}`;
};

const buildUniqueProfileLookup = (profiles) => {
  const buckets = new Map();
  for (const prof of profiles) {
    const k = profileMatchKey(prof.ownerId, prof.fullName, prof.dob, prof.phoneNumber, prof.gender);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(prof);
  }
  const uniqueMap = new Map();
  for (const [k, list] of buckets.entries()) {
    if (list.length === 1) uniqueMap.set(k, list[0]);
  }
  return uniqueMap;
};

const buildPatientEntriesForAppointment = (appointment, ownerUserMap, uniqueProfileLookup) => {
  const patients = Array.isArray(appointment.patients) ? appointment.patients : [];
  if (patients.length === 0) {
    const owner = ownerUserMap.get(appointment.patientId);
    const fullName = owner?.fullName || 'Bệnh nhân';
    const matchedProfile = uniqueProfileLookup.get(
      profileMatchKey(appointment.patientId, fullName, null, owner?.phoneNumber, owner?.gender),
    );
    return [
      {
        patientKey: matchedProfile
          ? `profile:${matchedProfile.id}`
          : buildInlinePatientKey(appointment.patientId, fullName, null, owner?.phoneNumber, owner?.gender),
        patientIndex: 0,
        patientProfileId: matchedProfile ? matchedProfile.id : null,
        ownerId: appointment.patientId,
        fullName,
        gender: owner?.gender || 'Other',
        dob: null,
        phoneNumber: owner?.phoneNumber || null,
        relationship: 'Chính chủ',
        intake: appointment.intake || null,
      },
    ];
  }

  const seenKeysInAppt = new Set();
  const isSinglePatient = patients.length === 1;

  return patients.map((p, idx) => {
    const pid = Number(p?.id);
    const hasExplicitProfile = Number.isSafeInteger(pid) && pid >= 1;
    const fullName = typeof p?.fullName === 'string' && p.fullName.trim() ? p.fullName.trim() : `Bệnh nhân #${idx + 1}`;
    const dob = p?.dob || null;
    const phoneNumber = p?.phoneNumber || null;
    const gender = p?.gender || 'Other';

    let resolvedProfileId = hasExplicitProfile ? pid : null;
    if (!resolvedProfileId) {
      const matched = uniqueProfileLookup.get(
        profileMatchKey(appointment.patientId, fullName, dob, phoneNumber, gender),
      );
      if (matched?.id) resolvedProfileId = matched.id;
    }

    let patientKey = resolvedProfileId
      ? `profile:${resolvedProfileId}`
      : buildInlinePatientKey(appointment.patientId, fullName, dob, phoneNumber, gender);

    if (!resolvedProfileId && seenKeysInAppt.has(patientKey)) {
      patientKey = `${patientKey}:${appointment.id}:${idx}`;
    }
    seenKeysInAppt.add(patientKey);

    return {
      patientKey,
      patientIndex: idx,
      patientProfileId: resolvedProfileId,
      ownerId: appointment.patientId,
      fullName,
      gender,
      dob,
      phoneNumber,
      relationship: p?.relationship || null,
      intake: isSinglePatient ? mergeSinglePatientIntake(p?.intake || null, appointment.intake || null) : (p?.intake || null),
    };
  });
};

const listPatients = async (doctor, query = {}) => {
  const appointments = await Appointment.find({ doctorId: doctor.id })
    .sort({ appointmentDate: -1, appointmentTime: -1, id: -1 })
    .lean();

  if (!appointments.length) {
    const paging = parsePagination(query, { defaultLimit: 20, maxLimit: 100 });
    return {
      items: [],
      pagination: buildPaginationMeta({ page: paging.page, limit: paging.limit, total: 0 }),
    };
  }

  const apptIds = appointments.map((a) => a.id);
  const ownerIds = Array.from(new Set(appointments.map((a) => a.patientId).filter(Boolean)));
  const missingOwnerIds = Array.from(
    new Set(
      appointments
        .filter((a) => !Array.isArray(a.patients) || a.patients.length === 0)
        .map((a) => a.patientId)
        .filter(Boolean),
    ),
  );
  const explicitProfileIds = Array.from(
    new Set(
      appointments
        .flatMap((a) => (Array.isArray(a.patients) ? a.patients : []))
        .map((p) => Number(p?.id))
        .filter((id) => Number.isSafeInteger(id) && id >= 1),
    ),
  );

  // Include archived profiles linked to this doctor's appointments/owners so allergies
  // stay consistent between listPatients and getPatientHistory.
  const profileQueryOr = [];
  if (explicitProfileIds.length > 0) profileQueryOr.push({ id: { $in: explicitProfileIds } });
  if (ownerIds.length > 0) profileQueryOr.push({ ownerId: { $in: ownerIds } });

  for (const appt of appointments) {
    if (appt.emrSyncPending && Object.keys(appt.emrSyncPending).length > 0) {
      await reconcilePendingEmrForAppointment(appt);
    }
  }

  const [owners, profiles, records] = await Promise.all([
    missingOwnerIds.length > 0
      ? User.find({ id: { $in: missingOwnerIds } }).select('id fullName gender phoneNumber').lean()
      : [],
    profileQueryOr.length > 0
      ? PatientProfile.find({ $or: profileQueryOr }).lean()
      : [],
    MedicalRecord.find({ appointmentId: { $in: apptIds }, doctorId: doctor.id, isCommitted: { $ne: false } })
      .select('appointmentId patientIndex diagnosis icd10Code icd10Name followUpDate updatedAt')
      .lean(),
  ]);

  const ownerMap = new Map(owners.map((o) => [o.id, o]));
  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const uniqueProfileLookup = buildUniqueProfileLookup(profiles);
  const recordMap = new Map(records.map((r) => [`${r.appointmentId}:${r.patientIndex ?? 0}`, r]));

  const patientMap = new Map();
  for (const appt of appointments) {
    const entries = buildPatientEntriesForAppointment(appt, ownerMap, uniqueProfileLookup);
    for (const entry of entries) {
      const profile = entry.patientProfileId ? profileMap.get(entry.patientProfileId) : null;
      const rec = recordMap.get(`${appt.id}:${entry.patientIndex}`) || null;
      const mergedAllergies = dedupeStrings(entry.intake?.allergies, profile?.allergies);
      const mergedHistory = dedupeStrings(entry.intake?.medicalHistory, profile?.medicalHistory);

      if (!patientMap.has(entry.patientKey)) {
        patientMap.set(entry.patientKey, {
          patientKey: entry.patientKey,
          patientProfileId: entry.patientProfileId,
          fullName: profile?.fullName || entry.fullName,
          gender: profile?.gender || entry.gender,
          dob: profile?.dob || entry.dob,
          phoneNumber: profile?.phoneNumber || entry.phoneNumber,
          relationship: profile?.relationship || entry.relationship,
          allergies: mergedAllergies,
          medicalHistory: mergedHistory,
          visitCount: 0,
          completedCount: 0,
          latestVisitDate: appt.appointmentDate,
          latestVisitTime: appt.appointmentTime,
          latestStatus: appt.status,
          latestDiagnosis: rec?.diagnosis || null,
          latestIcd10Code: rec?.icd10Code || null,
          latestIcd10Name: rec?.icd10Name || null,
          latestFollowUpDate: rec?.followUpDate || null,
        });
      }

      const agg = patientMap.get(entry.patientKey);
      agg.visitCount += 1;
      if (appt.status === 'COMPLETED') agg.completedCount += 1;
      agg.allergies = dedupeStrings(agg.allergies, mergedAllergies);
      agg.medicalHistory = dedupeStrings(agg.medicalHistory, mergedHistory);
      if (!agg.latestDiagnosis && rec?.diagnosis) {
        agg.latestDiagnosis = rec.diagnosis;
        agg.latestIcd10Code = rec.icd10Code || null;
        agg.latestIcd10Name = rec.icd10Name || null;
      }
      if (!agg.latestFollowUpDate && rec?.followUpDate) {
        agg.latestFollowUpDate = rec.followUpDate;
      }
    }
  }

  let items = Array.from(patientMap.values());
  const search = normalizeFold(query.search || '');
  if (search) {
    items = items.filter((item) => {
      const haystacks = [
        item.fullName,
        item.phoneNumber,
        item.latestDiagnosis,
        item.latestIcd10Code,
        item.latestIcd10Name,
      ];
      return haystacks.some((h) => normalizeFold(h).includes(search));
    });
  }

  items.sort((a, b) => {
    const dateCmp = String(b.latestVisitDate || '').localeCompare(String(a.latestVisitDate || ''));
    if (dateCmp !== 0) return dateCmp;
    return String(b.latestVisitTime || '').localeCompare(String(a.latestVisitTime || ''));
  });

  const paging = parsePagination(query, { defaultLimit: 20, maxLimit: 100 });
  const pagedItems = items.slice(paging.skip, paging.skip + paging.limit);
  return {
    items: pagedItems,
    pagination: buildPaginationMeta({ page: paging.page, limit: paging.limit, total: items.length }),
  };
};

const getPatientHistory = async (doctor, rawPatientKey) => {
  const patientKey = String(rawPatientKey || '').trim();
  if (!patientKey.startsWith('profile:') && !patientKey.startsWith('inline:')) {
    throw new ApiError(400, 'Invalid patientKey format', 'INVALID_PATIENT_KEY');
  }

  const appointments = await Appointment.find({ doctorId: doctor.id })
    .sort({ appointmentDate: -1, appointmentTime: -1, id: -1 })
    .lean();

  const ownerIds = Array.from(new Set(appointments.map((a) => a.patientId).filter(Boolean)));
  const missingOwnerIds = Array.from(
    new Set(
      appointments
        .filter((a) => !Array.isArray(a.patients) || a.patients.length === 0)
        .map((a) => a.patientId)
        .filter(Boolean),
    ),
  );
  const explicitProfileIds = Array.from(
    new Set(
      appointments
        .flatMap((a) => (Array.isArray(a.patients) ? a.patients : []))
        .map((p) => Number(p?.id))
        .filter((id) => Number.isSafeInteger(id) && id >= 1),
    ),
  );

  const profileQueryOr = [];
  if (explicitProfileIds.length > 0) profileQueryOr.push({ id: { $in: explicitProfileIds } });
  if (ownerIds.length > 0) profileQueryOr.push({ ownerId: { $in: ownerIds } });

  const [owners, profiles] = await Promise.all([
    missingOwnerIds.length > 0
      ? User.find({ id: { $in: missingOwnerIds } }).select('id fullName gender phoneNumber').lean()
      : [],
    profileQueryOr.length > 0
      ? PatientProfile.find({ $or: profileQueryOr }).lean()
      : [],
  ]);

  const ownerMap = new Map(owners.map((o) => [o.id, o]));
  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const uniqueProfileLookup = buildUniqueProfileLookup(profiles);

  const matchedVisits = [];
  for (const appt of appointments) {
    const entries = buildPatientEntriesForAppointment(appt, ownerMap, uniqueProfileLookup);
    const matches = entries.filter((e) => e.patientKey === patientKey);
    for (const match of matches) {
      matchedVisits.push({ appointment: appt, entry: match });
    }
  }

  if (matchedVisits.length === 0) {
    throw new ApiError(404, 'Patient not found in your care history', 'PATIENT_NOT_FOUND');
  }

  const apptIds = Array.from(new Set(matchedVisits.map((v) => v.appointment.id)));
  const specialtyIds = Array.from(new Set(matchedVisits.map((v) => v.appointment.specialtyId).filter(Boolean)));
  const firstEntry = matchedVisits[0].entry;
  const profile = firstEntry.patientProfileId ? profileMap.get(firstEntry.patientProfileId) : null;

  for (const { appointment } of matchedVisits) {
    if (appointment.emrSyncPending && Object.keys(appointment.emrSyncPending).length > 0) {
      await reconcilePendingEmrForAppointment(appointment);
    }
    if (appointment.prescriptionSyncPending && Object.keys(appointment.prescriptionSyncPending).length > 0) {
      await reconcilePendingPrescriptionsForAppointment(appointment);
    }
  }

  const [specialties, records, prescriptions] = await Promise.all([
    specialtyIds.length > 0
      ? Specialty.find({ id: { $in: specialtyIds } }).select('id name').lean()
      : [],
    MedicalRecord.find({ appointmentId: { $in: apptIds }, doctorId: doctor.id, isCommitted: { $ne: false } }).lean(),
    Prescription.find({ appointmentId: { $in: apptIds }, isCommitted: { $ne: false } })
      .sort({ patientIndex: 1, version: -1, id: 1 })
      .lean(),
  ]);

  const specialtyMap = new Map(specialties.map((s) => [s.id, s.name]));
  const recordMap = new Map(records.map((r) => [`${r.appointmentId}:${r.patientIndex ?? 0}`, r]));
  const rxByApptAndPatient = new Map();
  for (const rx of prescriptions) {
    const key = `${rx.appointmentId}:${Number.isInteger(rx.patientIndex) ? rx.patientIndex : 0}`;
    if (!rxByApptAndPatient.has(key)) rxByApptAndPatient.set(key, []);
    rxByApptAndPatient.get(key).push(rx);
  }

  let allergies = dedupeStrings(profile?.allergies);
  let medicalHistory = dedupeStrings(profile?.medicalHistory);

  const visits = matchedVisits.map(({ appointment, entry }) => {
    allergies = dedupeStrings(allergies, entry.intake?.allergies);
    medicalHistory = dedupeStrings(medicalHistory, entry.intake?.medicalHistory);

    const rec = recordMap.get(`${appointment.id}:${entry.patientIndex}`) || null;
    const allRxRows = rxByApptAndPatient.get(`${appointment.id}:${entry.patientIndex}`) || [];
    const latestRxRows = filterLatestPerPatient(allRxRows);
    const versionCount = new Set(allRxRows.map((r) => r.version || 1)).size;

    return {
      appointmentId: appointment.id,
      appointmentNo: appointment.appointmentNo,
      appointmentDate: appointment.appointmentDate,
      appointmentTime: appointment.appointmentTime,
      status: appointment.status,
      type: appointment.type,
      reason: appointment.reason || null,
      specialtyName: specialtyMap.get(appointment.specialtyId) || null,
      patientIndex: entry.patientIndex,
      intake: entry.intake || null,
      medicalRecord: rec ? serializeRecord(rec, { isPatientView: false }) : null,
      prescriptions: serializePrescriptions(latestRxRows),
      prescriptionVersionCount: versionCount,
    };
  });

  return {
    patient: {
      patientKey,
      patientProfileId: firstEntry.patientProfileId,
      fullName: profile?.fullName || firstEntry.fullName,
      gender: profile?.gender || firstEntry.gender,
      dob: profile?.dob || firstEntry.dob,
      phoneNumber: profile?.phoneNumber || firstEntry.phoneNumber,
      relationship: profile?.relationship || firstEntry.relationship,
      allergies,
      medicalHistory,
      visitCount: visits.length,
    },
    visits,
  };
};

module.exports = {
  getPatientHistory,
  listPatients,
};
