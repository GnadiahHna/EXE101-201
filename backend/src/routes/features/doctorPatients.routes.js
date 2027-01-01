const { Router } = require('express');
const { authenticate, authorize } = require('../../middlewares/auth.middleware');
const { ROLES } = require('../../constants/enums');
const doctorPatientsService = require('../../services/doctorPatients.service');

const router = Router();
router.use(authenticate, authorize(ROLES.DOCTOR));

router.get('/', async (req, res, next) => {
  try {
    const result = await doctorPatientsService.listPatients(req.user, req.query);
    res.json({ success: true, data: result.items, pagination: result.pagination });
  } catch (err) {
    next(err);
  }
});

router.get('/:patientKey/history', async (req, res, next) => {
  try {
    const data = await doctorPatientsService.getPatientHistory(req.user, req.params.patientKey);
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

module.exports = {
  basePath: '/doctor/patients',
  router,
};
