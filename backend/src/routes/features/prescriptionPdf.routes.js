const { Router } = require('express');
const { authenticate } = require('../../middlewares/auth.middleware');
const prescriptionPdfService = require('../../services/prescriptionPdf.service');

const router = Router();

router.get('/history/:appointmentId', authenticate, async (req, res, next) => {
  try {
    const versions = await prescriptionPdfService.getHistory(
      req.user,
      req.params.appointmentId,
      req.query,
      req,
    );
    res.json({ success: true, data: versions });
  } catch (err) {
    next(err);
  }
});

router.get('/print-data/:appointmentId', authenticate, async (req, res, next) => {
  try {
    const data = await prescriptionPdfService.getPrintData(
      req.user,
      req.params.appointmentId,
      req.query,
      req,
    );
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

router.get('/pdf/:appointmentId', authenticate, async (req, res, next) => {
  try {
    const { buffer, fileName } = await prescriptionPdfService.exportPdf(
      req.user,
      req.params.appointmentId,
      req.query,
      req,
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.send(buffer);
  } catch (err) {
    next(err);
  }
});

module.exports = {
  basePath: '/prescriptions',
  router,
};
