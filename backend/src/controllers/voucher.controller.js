const voucherService = require('../services/voucher.service');
const { sendSuccess } = require('../utils/response');

const getPublicActiveVouchers = async (_req, res) => {
  const vouchers = await voucherService.listActivePublicVouchers();
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Lấy danh sách voucher đang hoạt động thành công',
    data: vouchers,
  });
};

const getAllVouchers = async (_req, res) => {
  const vouchers = await voucherService.getAllVouchers();
  return sendSuccess(res, { data: vouchers });
};

const getVoucherById = async (req, res) => {
  const voucher = await voucherService.getVoucherById(req.params.id, req.user);
  return sendSuccess(res, { data: voucher });
};

const createVoucher = async (req, res) => {
  const voucher = await voucherService.createVoucher(req.user, req.body, req);
  return sendSuccess(res, {
    statusCode: 201,
    message: 'Tạo voucher thành công',
    data: voucher,
  });
};

const updateVoucher = async (req, res) => {
  const voucher = await voucherService.updateVoucher(req.user, req.params.id, req.body, req);
  return sendSuccess(res, {
    message: 'Cập nhật voucher thành công',
    data: voucher,
  });
};

const deleteVoucher = async (req, res) => {
  const result = await voucherService.deleteVoucher(req.user, req.params.id, req);
  return sendSuccess(res, {
    message: result.message,
    data: result,
  });
};

const getMyVouchers = async (req, res) => {
  const vouchers = await voucherService.getMyVouchers(req.user);
  return sendSuccess(res, { data: vouchers });
};

const claimVoucher = async (req, res) => {
  const claimed = await voucherService.claimVoucherForPatient(
    req.user,
    req.params.voucherId,
    req,
  );
  return sendSuccess(res, {
    statusCode: 200,
    message: 'Lưu voucher ưu đãi thành công',
    data: claimed,
  });
};

const getAllUserVouchers = async (req, res) => {
  const allUserVouchers = await voucherService.getAllUserVouchers(req.user, req);
  return sendSuccess(res, { data: allUserVouchers });
};

const getVoucherOwners = async (req, res) => {
  const owners = await voucherService.getVoucherOwners(req.params.voucherId, req.user, req);
  return sendSuccess(res, { data: owners });
};

const getUserVouchers = async (req, res) => {
  const vouchers = await voucherService.getUserVouchers(req.params.userId, req.user, req);
  return sendSuccess(res, { data: vouchers });
};

const useVoucher = async (req, res) => {
  const userId = req.query.userId || req.body?.userId;
  const explicitUserVoucherId = req.query.userVoucherId || req.body?.userVoucherId;
  const explicitVoucherId = req.query.voucherId || req.body?.voucherId;
  const idType = String(req.query.idType || req.body?.idType || '').trim();

  let targetParam;
  if (explicitUserVoucherId && explicitVoucherId) {
    targetParam = { userVoucherId: explicitUserVoucherId, voucherId: explicitVoucherId };
  } else if (explicitUserVoucherId) {
    targetParam = { userVoucherId: explicitUserVoucherId };
  } else if (explicitVoucherId) {
    targetParam = { voucherId: explicitVoucherId };
  } else if (idType === 'userVoucher') {
    targetParam = { userVoucherId: req.params.voucherId };
  } else if (idType === 'voucher') {
    targetParam = { voucherId: req.params.voucherId };
  } else {
    targetParam = { legacyId: req.params.voucherId };
  }

  const result = await voucherService.useVoucher(req.user, targetParam, userId, req);
  return sendSuccess(res, {
    message: 'Sử dụng voucher thành công',
    data: result,
  });
};

module.exports = {
  getPublicActiveVouchers,
  getAllVouchers,
  getVoucherById,
  createVoucher,
  updateVoucher,
  deleteVoucher,
  getMyVouchers,
  claimVoucher,
  getAllUserVouchers,
  getVoucherOwners,
  getUserVouchers,
  useVoucher,
};
