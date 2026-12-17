const patientCheckinService = require('../services/patientCheckin.service');
const { getPrincipal } = require('../middlewares/auth.middleware');
const { sendSuccess } = require('../utils/response');

const issuePatientCheckinToken = async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  try {
    const actor = getPrincipal(req);
    const { appointmentId, patientIndex } = req.params;
    const data = await patientCheckinService.issuePatientCheckinToken(
      actor,
      appointmentId,
      patientIndex,
    );

    return sendSuccess(res, {
      statusCode: 200,
      message: 'Cấp mã QR check-in thành công',
      data,
    });
  } catch (error) {
    return next(error);
  }
};

const scanPatientCheckinToken = async (req, res, next) => {
  try {
    const actor = getPrincipal(req);
    const rawToken = req.body?.token;
    const result = await patientCheckinService.scanPatientCheckinToken(
      actor,
      rawToken,
      req,
    );

    return sendSuccess(res, {
      statusCode: 200,
      message: result.message,
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  issuePatientCheckinToken,
  scanPatientCheckinToken,
};
