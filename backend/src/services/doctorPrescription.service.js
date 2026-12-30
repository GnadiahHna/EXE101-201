const { Appointment, Prescription, PatientProfile } = require('../models');
const { ROLES, AUDIT_ACTIONS } = require('../constants/enums');
const ApiError = require('../utils/ApiError');
const { checkDrugAllergies } = require('../utils/drugAllergyChecker');
const { recordAudit } = require('./audit.service');

const numericId = (value) => { const id = Number(value); if (!Number.isSafeInteger(id) || id < 1) throw new ApiError(400, 'Invalid numeric ID'); return id; };
const getAppointment = async (user, appointmentId, requiredStatus) => {
  const id = numericId(appointmentId);
  const query = { id };
  const actorRole = user?.userType || user?.role;
  if (actorRole === ROLES.DOCTOR) query.doctorId = user.id;
  else if (actorRole === ROLES.PATIENT) query.patientId = user.id;
  else if (actorRole !== ROLES.ADMIN) {
    throw new ApiError(
      403,
      'Chỉ Bác sĩ phụ trách, Bệnh nhân sở hữu lịch khám hoặc Quản trị viên mới có quyền xem đơn thuốc lâm sàng',
      'FORBIDDEN_PRESCRIPTION_ACCESS',
    );
  }
  const appointment = await Appointment.findOne(query).lean();
  if (!appointment) throw new ApiError(404, 'Appointment not found');
  if (requiredStatus && appointment.status !== requiredStatus) throw new ApiError(409, 'Prescriptions can only be managed while the appointment is IN_PROGRESS');
  return appointment;
};
const validateItems = (input) => {
  if (!Array.isArray(input) || input.length < 1 || input.length > 50) throw new ApiError(400, 'Provide between 1 and 50 prescription items');
  return input.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ApiError(400, `Prescription item ${index + 1} must be an object`);
    const medicineName = typeof item.medicineName === 'string' ? item.medicineName.trim() : '';
    if (!medicineName || medicineName.length > 255) throw new ApiError(400, `Prescription item ${index + 1} requires a medicineName of at most 255 characters`);
    const text = (key, required = false) => {
      const value = item[key];
      if (value == null || value === '') { if (required) throw new ApiError(400, `Prescription item ${index + 1} requires ${key}`); return null; }
      if (typeof value !== 'string' || value.trim().length > 255) throw new ApiError(400, `${key} must be a string of at most 255 characters`);
      return value.trim() || null;
    };
    return {
      medicineName,
      dosage: text('dosage', true),
      duration: text('duration', true),
      instructions: text('instructions'),
      strength: text('strength'),
      dosageForm: text('dosageForm'),
      dose: text('dose'),
      frequency: text('frequency'),
      durationDays: typeof item.durationDays === 'number' ? item.durationDays : null,
      route: text('route') || 'Uống',
      activeIngredient: text('activeIngredient'),
      allergyWarningAcknowledged: Boolean(item.allergyWarningAcknowledged),
    };
  });
};

/**
 * Verify drug allergies against appointment intake & patient profile allergies.
 */
const verifyAllergies = async (appointment, items, overrideConfirmation) => {
  const patientProfile = await PatientProfile.findOne({ ownerId: appointment.patientId, isArchived: false }).lean();
  const patientAllergies = [
    ...(appointment.intake?.allergies || []),
    ...(patientProfile?.allergies || []),
  ];

  const warnings = checkDrugAllergies(items, patientAllergies);
  if (warnings.length > 0 && !overrideConfirmation) {
    const message = warnings.map((w) => w.message).join(' | ');
    throw new ApiError(
      409,
      `CẢNH BÁO DỊ ỨNG THUỐC: ${message}. Vui lòng xác nhận bỏ qua (overrideAllergyConfirmation: true) nếu đây là chủ đích điều trị.`,
      'ALLERGY_WARNING',
      warnings,
    );
  }
};

const serialize = (rows) => rows.map((item) => ({
  id: item.id,
  medicineName: item.medicineName,
  dosage: item.dosage,
  duration: item.duration,
  instructions: item.instructions,
  strength: item.strength,
  dosageForm: item.dosageForm,
  dose: item.dose,
  frequency: item.frequency,
  durationDays: item.durationDays,
  route: item.route,
  activeIngredient: item.activeIngredient,
  allergyWarningAcknowledged: item.allergyWarningAcknowledged,
  createdAt: item.createdAt?.toISOString(),
  appointmentId: item.appointmentId,
}));

const same = (left, right) => left.length === right.length && left.every((item, i) => ['medicineName', 'dosage', 'duration', 'instructions'].every((key) => (item[key] || null) === (right[i][key] || null)));
const getByAppointment = async (user, appointmentId, req = null) => {
  const a = await getAppointment(user, appointmentId);
  const rows = serialize(await Prescription.find({ appointmentId: a.id }).sort({ id: 1 }).lean());
  const actorRole = user?.userType || user?.role;
  if (actorRole === ROLES.DOCTOR || actorRole === ROLES.ADMIN) {
    await recordAudit({
      actor: user,
      action: AUDIT_ACTIONS.VIEW_PRESCRIPTION,
      targetType: 'Appointment',
      targetId: a.id,
      reason: `${actorRole} #${user.id} xem đơn thuốc lịch hẹn #${a.id} (${rows.length} thuốc)`,
      req,
    });
  }
  return rows;
};

const create = async (doctor, appointmentId, input, options = {}) => {
  const items = validateItems(input);
  const appointment = await getAppointment(doctor, appointmentId, 'IN_PROGRESS');

  await verifyAllergies(appointment, items, options.overrideAllergyConfirmation);

  const existing = await Prescription.find({ appointmentId: appointment.id }).sort({ id: 1 }).lean();
  if (existing.length) { if (same(existing, items)) return serialize(existing); throw new ApiError(409, 'A prescription already exists; use the update endpoint'); }
  try {
    const created = await Prescription.insertMany(items.map((item) => ({ ...item, appointmentId: appointment.id })), { ordered: true });
    await recordAudit({
      actor: doctor,
      action: AUDIT_ACTIONS.CREATE_PRESCRIPTION,
      targetType: 'Appointment',
      targetId: appointment.id,
      reason: `Bác sĩ #${doctor.id} kê đơn thuốc (${created.length} thuốc) cho lịch hẹn #${appointment.id}`,
      req: options.req || null,
    });
    return serialize(created);
  } catch (error) {
    if (error.code === 11000) throw new ApiError(409, 'Could not create prescriptions; refresh and retry');
    throw error;
  }
};

const update = async (doctor, appointmentId, input, options = {}) => {
  const items = validateItems(input);
  const appointment = await getAppointment(doctor, appointmentId, 'IN_PROGRESS');

  await verifyAllergies(appointment, items, options.overrideAllergyConfirmation);

  const existing = await Prescription.find({ appointmentId: appointment.id }).sort({ id: 1 }).lean();
  if (!existing.length) throw new ApiError(404, 'Prescription not found for this appointment');
  // Preserve IDs and createdAt for existing rows where possible, replacing values in order.
  const common = Math.min(existing.length, items.length);
  for (let i = 0; i < common; i += 1) await Prescription.updateOne({ id: existing[i].id, appointmentId: appointment.id }, { $set: items[i] }, { runValidators: true });
  if (items.length < existing.length) await Prescription.deleteMany({ appointmentId: appointment.id, id: { $in: existing.slice(items.length).map((row) => row.id) } });
  if (items.length > existing.length) await Prescription.insertMany(items.slice(existing.length).map((item) => ({ ...item, appointmentId: appointment.id })));
  await recordAudit({
    actor: doctor,
    action: AUDIT_ACTIONS.UPDATE_PRESCRIPTION,
    targetType: 'Appointment',
    targetId: appointment.id,
    reason: `Bác sĩ #${doctor.id} cập nhật đơn thuốc (${items.length} thuốc) cho lịch hẹn #${appointment.id}`,
    req: options.req || null,
  });
  return serialize(await Prescription.find({ appointmentId: appointment.id }).sort({ id: 1 }).lean());
};
module.exports = { create, getByAppointment, update };
