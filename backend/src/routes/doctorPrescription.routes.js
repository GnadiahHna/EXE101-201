const { Router } = require('express');
const {
  amendBatch,
  checkSafety,
  createBatch,
  createSingle,
  getByAppointment,
  updateBatch,
} = require('../controllers/doctorPrescription.controller');
const { authenticate, authorize } = require('../middlewares/auth.middleware');
const { ROLES } = require('../constants/enums');

const router = Router();
router.get('/by-appointment/:appointmentId', authenticate, getByAppointment);
router.post('/safety-check/:appointmentId', authenticate, authorize(ROLES.DOCTOR), checkSafety);
router.post('/create/:appointmentId', authenticate, authorize(ROLES.DOCTOR), createSingle);
router.post('/batch-create/:appointmentId', authenticate, authorize(ROLES.DOCTOR), createBatch);
router.put('/update/:appointmentId', authenticate, authorize(ROLES.DOCTOR), updateBatch);
router.post('/amend/:appointmentId', authenticate, authorize(ROLES.DOCTOR), amendBatch);

module.exports = router;
