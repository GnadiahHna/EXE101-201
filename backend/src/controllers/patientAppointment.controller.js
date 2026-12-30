const patientAppointmentService = require('../services/patientAppointment.service');
const { sendSuccess } = require('../utils/response');

const createAppointment = async (req, res) => {
  const result = await patientAppointmentService.bookAppointment(
    req.user,
    req.query,
    req.body,
  );
  return sendSuccess(res, {
    statusCode: 201,
    message: 'Đặt lịch khám thành công',
    data: result,
  });
};

const getMyUpcomingAppointments = async (req, res) => {
  const { items, pagination } = await patientAppointmentService.getMyUpcomingAppointments(
    req.user,
    { ...req.query, _withPagination: true },
  );
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Lấy danh sách lịch hẹn sắp tới thành công',
    data: items,
    pagination,
  });
};

const getMyCompletedAppointments = async (req, res) => {
  const { items, pagination } = await patientAppointmentService.getMyCompletedAppointments(
    req.user,
    { ...req.query, _withPagination: true },
  );
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Lấy danh sách lịch sử lịch hẹn thành công',
    data: items,
    pagination,
  });
};

const getAppointmentDetail = async (req, res) => {
  const result = await patientAppointmentService.getPatientAppointmentDetail(
    req.user,
    req.params.id,
  );
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Lấy chi tiết lịch hẹn thành công',
    data: result,
  });
};

const cancelAppointment = async (req, res) => {
  const result = await patientAppointmentService.cancelPatientAppointment(
    req.user,
    req.params.id,
    req.body,
    req,
  );
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Hủy lịch khám thành công',
    data: result,
  });
};

const sendConfirmationEmail = async (req, res) => {
  const appointmentTarget =
    req.params.appointmentNo ||
    req.params.id ||
    req.body?.appointmentNo ||
    req.body?.id;

  const result = await patientAppointmentService.sendAppointmentConfirmationEmail(
    req.user,
    appointmentTarget,
  );
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Đã gửi email xác nhận lịch khám thành công',
    data: result,
  });
};

const applyVoucher = async (req, res) => {
  const result = await patientAppointmentService.applyVoucherToAppointment(
    req.user,
    req.params.id,
    req.body,
    req,
  );
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Áp dụng mã giảm giá thành công',
    data: result,
  });
};

module.exports = {
  createAppointment,
  getMyUpcomingAppointments,
  getMyCompletedAppointments,
  getAppointmentDetail,
  cancelAppointment,
  sendConfirmationEmail,
  applyVoucher,
};
