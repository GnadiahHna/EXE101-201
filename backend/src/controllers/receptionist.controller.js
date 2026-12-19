const { ROLES } = require('../constants/enums');
const userService = require('../services/user.service');
const { sendSuccess } = require('../utils/response');

const getAllReceptionists = async (req, res) => {
  const { items: receptionists, pagination } = await userService.listUsers({
    role: ROLES.RECEPTIONIST,
    includeDisabled: false,
    page: req.query.page,
    limit: req.query.limit,
    withPagination: true,
  });
  return sendSuccess(res, { data: receptionists, pagination });
};

const getReceptionistById = async (req, res) => {
  const receptionist = await userService.getUserById(req.params.id, {
    expectedRole: ROLES.RECEPTIONIST,
  });
  return sendSuccess(res, { data: receptionist });
};

const updateReceptionist = async (req, res) => {
  const updated = await userService.updateUser(req.user, req.params.id, req.body, {
    expectedCurrentRole: ROLES.RECEPTIONIST,
    req,
  });
  return sendSuccess(res, {
    message: 'Cập nhật thông tin lễ tân thành công',
    data: updated,
  });
};

const deleteReceptionist = async (req, res) => {
  const result = await userService.deleteStaff(req.user, req.params.id, {
    expectedRole: ROLES.RECEPTIONIST,
    req,
  });
  return sendSuccess(res, {
    message: result.message,
    data: result,
  });
};

module.exports = {
  getAllReceptionists,
  getReceptionistById,
  updateReceptionist,
  deleteReceptionist,
};

