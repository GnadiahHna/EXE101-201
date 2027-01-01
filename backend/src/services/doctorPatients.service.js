const { Appointment, MedicalRecord, PatientProfile, Prescription, Specialty, User } = require('../models');
const ApiError = require('../utils/ApiError');
const { parsePagination, buildPaginationMeta } = require('../utils/pagination');
const { filterLatestPerPatient, serialize: serializePrescriptions } = require('./doctorPrescription.service');
const { serializeRecord } = require('./emr.service');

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

const buildPatientEntriesForAppointment = (appointment, ownerUserMap) => {
  const patients = Array.isArray(appointment.patients) ? appointment.patients : [];
  if (patients.length === 0) {
    const owner = ownerUserMap.get(appointment.patientId);
    const fullName = owner?.fullName || 'Bệnh nhân';
    return [
      {
        patientKey: `inline:${appointment.patientId}:${slugName(fullName)}`,
        patientIndex: 0,
        patientProfileId: null,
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
  return patients.map((p, idx) => {
    const pid = Number(p?.id);
    const hasProfile = Number.isSafeInteger(pid) && pid >= 1;
    const fullName = typeof p?.fullName === 'string' && p.fullName.trim() ? p.fullName.trim() : `Bệnh nhân #${idx + 1}`;
    return {
      patientKey: hasProfile ? `profile:${pid}` : `inline:${appointment.patientId}:${slugName(fullName)}`,
      patientIndex: idx,
      patientProfileId: hasProfile ? pid : null,
      ownerId: appointment.patientId,
      fullName,
      gender: p?.gender || 'Other',
      dob: p?.dob || null,
      phoneNumber: p?.phoneNumber || null,
      relationship: p?.relationship || null,
      intake: p?.intake || null,
    };
  });
};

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
  const missingOwnerIds = Array.from(
    new Set(
      appointments
        .filter((a) => !Array.isArray(a.patients) || a.patients.length === 0)
        .map((a) => a.patientId)
        .filter(Boolean),
    ),
  );
  const profileIds = Array.from(
    new Set(
      appointments
        .flatMap((a) => (Array.isArray(a.patients) ? a.patients : []))
        .map((p) => Number(p?.id))
        .filter((id) => Number.isSafeInteger(id) && id >= 1),
    ),
  );

  const [owners, profiles, records] = await Promise.all([
    missingOwnerIds.length > 0
      ? User.find({ id: { $in: missingOwnerIds } }).select('id fullName gender phoneNumber').lean()
      : [],
    profileIds.length > 0
      ? PatientProfile.find({ id: { $in: profileIds }, isArchived: false }).lean()
      : [],
    MedicalRecord.find({ appointmentId: { $in: apptIds }, doctorId: doctor.id })
      .select('appointmentId patientIndex diagnosis icd10Code icd10Name followUpDate updatedAt')
      .lean(),
  ]);

  const ownerMap = new Map(owners.map((o) => [o.id, o]));
  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const recordMap = new Map(records.map((r) => [`${r.appointmentId}:${r.patientIndex ?? 0}`, r]));

  const patientMap = new Map();
  for (const appt of appointments) {
    const entries = buildPatientEntriesForAppointment(appt, ownerMap);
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

  const missingOwnerIds = Array.from(
    new Set(
      appointments
        .filter((a) => !Array.isArray(a.patients) || a.patients.length === 0)
        .map((a) => a.patientId)
        .filter(Boolean),
    ),
  );
  const owners = missingOwnerIds.length > 0
    ? await User.find({ id: { $in: missingOwnerIds } }).select('id fullName gender phoneNumber').lean()
    : [];
  const ownerMap = new Map(owners.map((o) => [o.id, o]));

  const matchedVisits = [];
  for (const appt of appointments) {
    const entries = buildPatientEntriesForAppointment(appt, ownerMap);
    const match = entries.find((e) => e.patientKey === patientKey);
    if (match) matchedVisits.push({ appointment: appt, entry: match });
  }

  if (matchedVisits.length === 0) {
    throw new ApiError(404, 'Patient not found in your care history', 'PATIENT_NOT_FOUND');
  }

  const apptIds = matchedVisits.map((v) => v.appointment.id);
  const specialtyIds = Array.from(new Set(matchedVisits.map((v) => v.appointment.specialtyId).filter(Boolean)));
  const firstEntry = matchedVisits[0].entry;

  const [profile, specialties, records, prescriptions] = await Promise.all([
    firstEntry.patientProfileId
      ? PatientProfile.findOne({ id: firstEntry.patientProfileId }).lean()
      : null,
    specialtyIds.length > 0
      ? Specialty.find({ id: { $in: specialtyIds } }).select('id name').lean()
      : [],
    MedicalRecord.find({ appointmentId: { $in: apptIds }, doctorId: doctor.id }).lean(),
    Prescription.find({ appointmentId: { $in: apptIds } })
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
