const doctorPrescriptionService = require('../services/doctorPrescription.service');

const getByAppointment = async (req, res, next) => {
  try {
    const prescriptions = await doctorPrescriptionService.getByAppointment(
      req.user,
      req.params.appointmentId,
      req.query,
    );
    res.json({ success: true, message: 'Appointment prescriptions', data: prescriptions });
  } catch (err) {
    next(err);
  }
};

const checkSafety = async (req, res, next) => {
  try {
    const bodyObj = req.body && !Array.isArray(req.body) ? req.body : {};
    const data = Array.isArray(req.body)
      ? req.body
      : (bodyObj.items || bodyObj.medicines || bodyObj.prescriptions || []);
    const report = await doctorPrescriptionService.checkSafety(
      req.user,
      req.params.appointmentId,
      data,
      {
        patientIndex: bodyObj.patientIndex ?? req.query.patientIndex,
        patientProfileId: bodyObj.patientProfileId ?? req.query.patientProfileId,
      },
    );
    res.json({ success: true, message: 'Prescription safety check completed', data: report });
  } catch (err) {
    next(err);
  }
};

const createBatch = async (req, res, next) => {
  try {
    const bodyObj = req.body && !Array.isArray(req.body) ? req.body : {};
    const { items, medicines, prescriptions: reqPrescriptions, overrideAllergyConfirmation } = bodyObj;
    const data = items || medicines || reqPrescriptions || req.body;
    const { prescriptions, safetyReport } = await doctorPrescriptionService.createWithSafety(
      req.user,
      req.params.appointmentId,
      data,
      {
        patientIndex: bodyObj.patientIndex,
        patientProfileId: bodyObj.patientProfileId,
        overrideAllergyConfirmation: Boolean(overrideAllergyConfirmation),
        overrideReason: bodyObj.overrideReason ?? bodyObj.overrideAllergyReason,
        req,
      },
    );
    res.status(201).json({ success: true, message: 'Prescriptions created', data: prescriptions, meta: { safetyReport } });
  } catch (err) {
    next(err);
  }
};

const createSingle = async (req, res, next) => {
  try {
    const bodyObj = req.body && !Array.isArray(req.body) ? req.body : {};
    const { overrideAllergyConfirmation } = bodyObj;
    const { prescriptions, safetyReport } = await doctorPrescriptionService.createWithSafety(
      req.user,
      req.params.appointmentId,
      [req.body],
      {
        patientIndex: bodyObj.patientIndex,
        patientProfileId: bodyObj.patientProfileId,
        overrideAllergyConfirmation: Boolean(overrideAllergyConfirmation),
        overrideReason: bodyObj.overrideReason ?? bodyObj.overrideAllergyReason,
        req,
      },
    );
    res.status(201).json({ success: true, message: 'Prescription created', data: prescriptions[0], meta: { safetyReport } });
  } catch (err) {
    next(err);
  }
};

const updateBatch = async (req, res, next) => {
  try {
    const bodyObj = req.body && !Array.isArray(req.body) ? req.body : {};
    const { items, medicines, prescriptions: reqPrescriptions, overrideAllergyConfirmation } = bodyObj;
    const data = items || medicines || reqPrescriptions || req.body;
    const { prescriptions, safetyReport } = await doctorPrescriptionService.updateWithSafety(
      req.user,
      req.params.appointmentId,
      data,
      {
        patientIndex: bodyObj.patientIndex,
        patientProfileId: bodyObj.patientProfileId,
        overrideAllergyConfirmation: Boolean(overrideAllergyConfirmation),
        overrideReason: bodyObj.overrideReason ?? bodyObj.overrideAllergyReason,
        req,
      },
    );
    res.json({ success: true, message: 'Prescriptions updated', data: prescriptions, meta: { safetyReport } });
  } catch (err) {
    next(err);
  }
};

const amendBatch = async (req, res, next) => {
  try {
    const bodyObj = req.body && !Array.isArray(req.body) ? req.body : {};
    const { items, medicines, prescriptions: reqPrescriptions, overrideAllergyConfirmation } = bodyObj;
    const data = items || medicines || reqPrescriptions || [];
    const { prescriptions, safetyReport } = await doctorPrescriptionService.amendWithSafety(
      req.user,
      req.params.appointmentId,
      data,
      {
        patientIndex: bodyObj.patientIndex,
        patientProfileId: bodyObj.patientProfileId,
        amendmentReason: bodyObj.amendmentReason ?? bodyObj.reason,
        overrideAllergyConfirmation: Boolean(overrideAllergyConfirmation),
        overrideReason: bodyObj.overrideReason ?? bodyObj.overrideAllergyReason,
        req,
      },
    );
    res.status(201).json({ success: true, message: 'Prescription amended', data: prescriptions, meta: { safetyReport } });
  } catch (err) {
    next(err);
  }
};

module.exports = { amendBatch, checkSafety, createBatch, createSingle, getByAppointment, updateBatch };
