const { Router } = require('express');
const { authenticate, authorize } = require('../../middlewares/auth.middleware');
const { ROLES } = require('../../constants/enums');
const emrService = require('../../services/emr.service');

const router = Router();

router.get('/icd10', authenticate, (req, res) => {
  const data = emrService.searchIcd10(req.query.q || '');
  res.json({ success: true, data });
});

router.get('/appointments/:appointmentId', authenticate, async (req, res, next) => {
  try {
    const records = await emrService.getByAppointment(req.user, req.params.appointmentId, req);
    res.json({ success: true, data: records });
  } catch (err) {
    next(err);
  }
});

router.put('/appointments/:appointmentId', authenticate, authorize(ROLES.DOCTOR), async (req, res, next) => {
  try {
    const record = await emrService.upsertRecord(req.user, req.params.appointmentId, req.body || {}, req);
    res.json({ success: true, message: 'Medical record saved', data: record });
  } catch (err) {
    next(err);
  }
});

router.post('/appointments/:appointmentId/addendum', authenticate, authorize(ROLES.DOCTOR), async (req, res, next) => {
  try {
    const record = await emrService.addAddendum(req.user, req.params.appointmentId, req.body || {}, req);
    res.status(201).json({ success: true, message: 'Medical record addendum added', data: record });
  } catch (err) {
    next(err);
  }
});

module.exports = {
  basePath: '/emr',
  router,
};
