const doctorAppointmentService = require('../services/doctorAppointment.service');

const getMyByStatus = async (req, res) => {
  const { items, pagination } = await doctorAppointmentService.getMyByStatus(
    req.user,
    req.params.status,
    req.query.date,
    { page: req.query.page, limit: req.query.limit, withPagination: true },
  );
  res.json({ success: true, message: 'Your appointments', data: items, pagination });
};

const getByMyShift = async (req, res) => {
  const { items, pagination } = await doctorAppointmentService.getByMyShift(
    req.user,
    req.params.shiftId,
    { page: req.query.page, limit: req.query.limit, withPagination: true },
  );
  res.json({ success: true, message: 'Appointments for your shift', data: items, pagination });
};

const getMyDetail = async (req, res) => {
  const appointment = await doctorAppointmentService.getMyDetail(req.user, req.params.appointmentId);
  res.json({ success: true, message: 'Appointment details', data: appointment });
};

const startAppointment = async (req, res) => {
  const appointment = await doctorAppointmentService.startAppointment(req.user, req.params.appointmentId);
  res.json({ success: true, message: 'Appointment started', data: appointment });
};

const completeAppointment = async (req, res) => {
  const appointment = await doctorAppointmentService.completeAppointment(
    req.user,
    req.params.appointmentId,
    req.body || {},
    req,
  );
  res.json({ success: true, message: 'Appointment completed', data: appointment });
};

module.exports = { getMyByStatus, getByMyShift, getMyDetail, startAppointment, completeAppointment };
