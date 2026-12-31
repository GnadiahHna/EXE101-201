const {
  Voucher,
  UserVoucher,
  Event,
  User,
} = require('../models');
const ApiError = require('../utils/ApiError');
const { parseFlexibleDate } = require('../utils/dateParser');
const { parsePositiveInt, escapeRegex } = require('../utils/normalizers');
const { maskEmail, maskPhone } = require('../utils/masking');
const { ROLES, VOUCHER_TYPES, AUDIT_ACTIONS } = require('../constants/enums');
const { recordAudit, buildAuditDiff, sanitizeSnapshot } = require('./audit.service');
const { clock } = require('./clock.service');
const logger = require('../utils/logger');

const serializeVoucher = (voucher) => {
  const v = voucher.toJSON ? voucher.toJSON() : voucher;
  return {
    id: v.id,
    code: v.code,
    name: v.name || '',
    discountValue: v.discountValue,
    type: v.type,
    enable: typeof v.enable === 'boolean' ? v.enable : true,
    expiryDate: v.expiryDate instanceof Date ? v.expiryDate.toISOString() : (v.expiryDate || null),
  };
};

const serializeUserVoucher = (uv, voucher, user, { maskPii = false } = {}) => {
  const uvObj = uv.toJSON ? uv.toJSON() : uv;
  const v = voucher || {};
  const u = user || {};

  return {
    id: uvObj.id,
    voucherId: uvObj.voucherId,
    voucherCode: uvObj.voucherCode || v.code || '',
    voucherName: uvObj.voucherName ?? v.name ?? null,
    discountValue: uvObj.discountValue !== undefined && uvObj.discountValue !== null
      ? uvObj.discountValue
      : (v.discountValue !== undefined ? v.discountValue : null),
    type: uvObj.type || v.type || VOUCHER_TYPES.SERVICE_TICKET,
    expiryDate: (uvObj.expiryDate || v.expiryDate) instanceof Date
      ? (uvObj.expiryDate || v.expiryDate).toISOString()
      : (uvObj.expiryDate || v.expiryDate || null),
    issuedAt: uvObj.issuedAt instanceof Date ? uvObj.issuedAt.toISOString() : (uvObj.issuedAt || null),
    used: Boolean(uvObj.used),
    usedAt: uvObj.usedAt instanceof Date ? uvObj.usedAt.toISOString() : (uvObj.usedAt || null),
    userId: uvObj.userId,
    userFullName: u.fullName || null,
    userEmail: maskPii ? maskEmail(u.email) : (u.email || null),
    userPhone: maskPii ? maskPhone(u.phoneNumber) : (u.phoneNumber || null),
  };
};

async function getEventExclusiveVoucherIds() {
  const ids = await Event.distinct('voucherId', { voucherId: { $ne: null } });
  return ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
}

async function isEventExclusiveVoucher(voucherId) {
  const numId = Number(voucherId);
  if (!Number.isSafeInteger(numId) || numId <= 0) return false;
  const linked = await Event.exists({ voucherId: numId });
  return Boolean(linked);
}

/**
 * Fetch all vouchers for Admin & Receptionist.
 */
const getAllVouchers = async () => {
  const vouchers = await Voucher.find({}).sort({ createdAt: -1 });
  return vouchers.map(serializeVoucher);
};

/**
 * List active, non-expired public vouchers for Home page (Guest & Patient).
 * Excludes event-exclusive vouchers so patients cannot scrape/claim event reward codes freely.
 */
const listActivePublicVouchers = async () => {
  const now = clock.now();
  const eventVoucherIds = await getEventExclusiveVoucherIds();
  const filter = {
    enable: true,
    $or: [{ expiryDate: null }, { expiryDate: { $gt: now } }],
  };
  if (eventVoucherIds.length > 0) {
    filter.id = { $nin: eventVoucherIds };
  }
  const vouchers = await Voucher.find(filter).sort({ expiryDate: 1, id: -1 });
  return vouchers.map(serializeVoucher);
};

/**
 * Fetch voucher details by ID.
 * Non-staff users (Patients/Doctors) may only inspect active public vouchers or vouchers they own.
 */
const getVoucherById = async (idParam, actor = null) => {
  const id = parsePositiveInt(idParam, 'Voucher ID');
  const voucher = await Voucher.findOne({ id });
  if (!voucher) {
    throw new ApiError(404, `Không tìm thấy voucher #${id}`);
  }

  const actorRole = actor?.userType || actor?.role;
  if (actor && ![ROLES.ADMIN, ROLES.RECEPTIONIST].includes(actorRole)) {
    const now = clock.now();
    const isActive =
      voucher.enable !== false &&
      (!voucher.expiryDate || new Date(voucher.expiryDate).getTime() > now.getTime());
    const isEventOnly = await isEventExclusiveVoucher(voucher.id);
    if (!isActive || isEventOnly) {
      const ownsVoucher = actor.id
        ? await UserVoucher.exists({ userId: Number(actor.id), voucherId: voucher.id })
        : false;
      if (!ownsVoucher) {
        throw new ApiError(404, `Không tìm thấy voucher #${id}`);
      }
    }
  }

  return serializeVoucher(voucher);
};

/**
 * Admin creates a new voucher.
 * Validates unique code, type, discountValue, and expiryDate.
 */
const createVoucher = async (actor, payload, req) => {
  if (!payload || typeof payload !== 'object') {
    throw new ApiError(400, 'Dữ liệu voucher không hợp lệ');
  }

  const rawCode = payload.code ? String(payload.code).trim().toUpperCase() : '';
  if (!rawCode) {
    throw new ApiError(400, 'Mã voucher (code) không được để trống');
  }
  if (!/^[A-Z0-9_-]{3,50}$/.test(rawCode)) {
    throw new ApiError(400, 'Mã voucher phải từ 3 đến 50 ký tự (chữ hoa, số, gạch nối hoặc gạch dưới)');
  }

  // Check unique code constraint
  const existing = await Voucher.findOne({ code: rawCode }).lean();
  if (existing) {
    throw new ApiError(409, `Mã voucher '${rawCode}' đã tồn tại trong hệ thống`);
  }

  const rawType = payload.type ? String(payload.type).toUpperCase() : VOUCHER_TYPES.SERVICE_TICKET;
  if (![VOUCHER_TYPES.DISCOUNT, VOUCHER_TYPES.SERVICE_TICKET].includes(rawType)) {
    throw new ApiError(400, 'Loại voucher phải là DISCOUNT hoặc SERVICE_TICKET');
  }

  let discountValue = null;
  if (payload.discountValue !== undefined && payload.discountValue !== null && payload.discountValue !== '') {
    discountValue = Number(payload.discountValue);
    if (Number.isNaN(discountValue) || discountValue < 0) {
      throw new ApiError(400, 'Giá trị giảm (discountValue) phải là số dương');
    }
    if (rawType === VOUCHER_TYPES.DISCOUNT && (discountValue < 1 || discountValue > 100)) {
      throw new ApiError(400, 'Voucher giảm giá (DISCOUNT) phải có giá trị từ 1% đến 100%');
    }
  }

  const expiryDate = parseFlexibleDate(payload.expiryDate, 'Hạn sử dụng', false);
  if (expiryDate && expiryDate.getTime() <= Date.now()) {
    throw new ApiError(400, 'Hạn sử dụng voucher phải là thời gian trong tương lai');
  }

  const enable = payload.enable !== undefined ? Boolean(payload.enable) : true;
  const name = payload.name ? String(payload.name).trim() : null;

  const voucher = await Voucher.create({
    code: rawCode,
    name,
    discountValue,
    type: rawType,
    enable,
    expiryDate,
  });

  if (actor) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.VOUCHER_CREATE,
      targetType: 'Voucher',
      targetId: voucher.id,
      reason: `Tạo voucher mới [${voucher.code}]`,
      changes: { after: sanitizeSnapshot(voucher) },
      req,
    });
  }

  // In-App Notification: Bắn chuông thông báo voucher ưu đãi mới đến bệnh nhân
  try {
    const { notificationService } = require('./notification.service');
    const discountText = voucher.type === 'PERCENT'
      ? `${voucher.discountValue}%`
      : `${voucher.discountValue.toLocaleString('vi-VN')} VNĐ`;
    await notificationService.broadcastToRole({
      role: 'PATIENT',
      title: `Ưu đãi mới: Mã giảm giá ${voucher.code}`,
      message: `Nhận ngay ưu đãi giảm ${discountText} cho lịch khám của bạn. Nhập mã ${voucher.code} khi thanh toán đặt lịch.`,
      type: 'VOUCHER',
      link: `/ai-assistant?prompt=${encodeURIComponent(`Tôi muốn xem và sử dụng mã giảm giá ${voucher.code}`)}`,
      metadata: {
        voucherId: voucher.id,
        code: voucher.code,
        discountValue: voucher.discountValue,
        type: voucher.type,
      },
    });
  } catch (notifErr) {
    console.warn('[voucherService] Broadcast notification error:', notifErr.message);
  }

  return serializeVoucher(voucher);
};

/**
 * Admin updates an existing voucher.
 */
const updateVoucher = async (actor, idParam, payload, req) => {
  const id = parsePositiveInt(idParam, 'Voucher ID');
  const voucher = await Voucher.findOne({ id });
  if (!voucher) {
    throw new ApiError(404, `Không tìm thấy voucher #${id}`);
  }

  const beforeSnap = sanitizeSnapshot(voucher);

  // Update code with unique check
  if (payload?.code !== undefined) {
    const rawCode = String(payload.code).trim().toUpperCase();
    if (!rawCode) {
      throw new ApiError(400, 'Mã voucher (code) không được để trống');
    }
    if (!/^[A-Z0-9_-]{3,50}$/.test(rawCode)) {
      throw new ApiError(400, 'Mã voucher phải từ 3 đến 50 ký tự (chữ hoa, số, gạch nối hoặc gạch dưới)');
    }
    if (rawCode !== voucher.code) {
      const existing = await Voucher.findOne({ code: rawCode, id: { $ne: id } }).lean();
      if (existing) {
        throw new ApiError(409, `Mã voucher '${rawCode}' đã được sử dụng bởi voucher khác`);
      }
      voucher.code = rawCode;
    }
  }

  if (payload?.name !== undefined) {
    voucher.name = payload.name ? String(payload.name).trim() : null;
  }

  if (payload?.type !== undefined) {
    const rawType = String(payload.type).toUpperCase();
    if (![VOUCHER_TYPES.DISCOUNT, VOUCHER_TYPES.SERVICE_TICKET].includes(rawType)) {
      throw new ApiError(400, 'Loại voucher phải là DISCOUNT hoặc SERVICE_TICKET');
    }
    voucher.type = rawType;
  }

  if (payload?.discountValue !== undefined) {
    if (payload.discountValue === null || payload.discountValue === '') {
      voucher.discountValue = null;
    } else {
      const val = Number(payload.discountValue);
      if (Number.isNaN(val) || val < 0) {
        throw new ApiError(400, 'Giá trị giảm (discountValue) phải là số dương');
      }
      if (voucher.type === VOUCHER_TYPES.DISCOUNT && (val < 1 || val > 100)) {
        throw new ApiError(400, 'Voucher giảm giá (DISCOUNT) phải có giá trị từ 1% đến 100%');
      }
      voucher.discountValue = val;
    }
  }

  if (payload?.expiryDate !== undefined) {
    const parsedExpiry = parseFlexibleDate(payload.expiryDate, 'Hạn sử dụng', false);
    if (parsedExpiry && parsedExpiry.getTime() <= Date.now()) {
      throw new ApiError(400, 'Hạn sử dụng voucher phải là thời gian trong tương lai');
    }
    voucher.expiryDate = parsedExpiry;
  }

  let statusChanged = false;
  if (payload?.enable !== undefined) {
    const newEnable = Boolean(payload.enable);
    if (voucher.enable !== newEnable) {
      voucher.enable = newEnable;
      statusChanged = true;
    }
  }

  await voucher.save();

  if (actor) {
    let action = AUDIT_ACTIONS.VOUCHER_UPDATE;
    if (statusChanged) {
      action = voucher.enable ? AUDIT_ACTIONS.VOUCHER_ENABLE : AUDIT_ACTIONS.VOUCHER_DISABLE;
    }
    await recordAudit({
      actor,
      action,
      targetType: 'Voucher',
      targetId: voucher.id,
      reason: `Cập nhật voucher [${voucher.code}]`,
      changes: buildAuditDiff(beforeSnap, voucher),
      req,
    });
  }

  return serializeVoucher(voucher);
};

/**
 * Admin deletes a voucher.
 * Constraint: If voucher has redemption history or linked events, DO NOT HARD DELETE.
 * Instead, automatically soft-disable to preserve redemption records.
 */
const deleteVoucher = async (actor, idParam, req) => {
  const id = parsePositiveInt(idParam, 'Voucher ID');
  const voucher = await Voucher.findOne({ id });
  if (!voucher) {
    throw new ApiError(404, `Không tìm thấy voucher #${id}`);
  }

  const userVoucherCount = await UserVoucher.countDocuments({ voucherId: id });
  const eventCount = await Event.countDocuments({ voucherId: id });

  if (userVoucherCount > 0 || eventCount > 0) {
    // Preserve redemption & distribution history
    voucher.enable = false;
    await voucher.save();

    if (actor) {
      await recordAudit({
        actor,
        action: AUDIT_ACTIONS.VOUCHER_DISABLE,
        targetType: 'Voucher',
        targetId: voucher.id,
        reason: `Vô hiệu hóa voucher do đã có ${userVoucherCount} lượt cấp / ${eventCount} sự kiện liên kết`,
        changes: { after: { enable: false, reason: 'PRESERVE_REDEMPTION_HISTORY' } },
        req,
      });
    }

    return {
      success: true,
      softDeleted: true,
      message: `Voucher đã phát sinh ${userVoucherCount} lượt cấp và ${eventCount} sự kiện liên kết. Hệ thống đã tự động vô hiệu hóa để bảo toàn lịch sử redemption.`,
    };
  }

  // Safe to hard delete because no redemption history exists
  await Voucher.deleteOne({ id });

  if (actor) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.VOUCHER_DELETE,
      targetType: 'Voucher',
      targetId: id,
      reason: `Xóa voucher #${id} [${voucher.code}] (chưa phát sinh giao dịch)`,
      changes: { before: sanitizeSnapshot(voucher) },
      req,
    });
  }

  return {
    success: true,
    deleted: true,
    message: 'Xóa voucher thành công',
  };
};

/**
 * Patient fetches personal vouchers.
 */
const getMyVouchers = async (patientUser) => {
  const userVouchers = await UserVoucher.find({ userId: patientUser.id }).sort({ createdAt: -1 });
  if (userVouchers.length === 0) return [];

  const voucherIds = [...new Set(userVouchers.map((uv) => uv.voucherId))];
  const vouchers = await Voucher.find({ id: { $in: voucherIds } });
  const voucherMap = new Map(vouchers.map((v) => [v.id, v]));

  return userVouchers.map((uv) => serializeUserVoucher(uv, voucherMap.get(uv.voucherId), patientUser));
};

/**
 * Fetch all users who own any vouchers (Admin & Receptionist).
 * Receptionist receives masked PII and bounded result set to prevent bulk PII scraping.
 */
const getAllUserVouchers = async (actor = null, req = null) => {
  const actorRole = actor?.userType || actor?.role;
  const isReceptionist = actorRole === ROLES.RECEPTIONIST;
  let query = UserVoucher.find({}).sort({ createdAt: -1 });
  if (isReceptionist) {
    query = query.limit(200);
  }
  const userVouchers = await query;
  if (userVouchers.length === 0) return [];

  const voucherIds = [...new Set(userVouchers.map((uv) => uv.voucherId))];
  const userIds = [...new Set(userVouchers.map((uv) => uv.userId))];

  const [vouchers, users] = await Promise.all([
    Voucher.find({ id: { $in: voucherIds } }),
    User.find({ id: { $in: userIds } }, 'id fullName email phoneNumber').lean(),
  ]);

  const voucherMap = new Map(vouchers.map((v) => [v.id, v]));
  const userMap = new Map(users.map((u) => [u.id, u]));

  if (actor) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.VIEW_VOUCHER_OWNERS,
      targetType: 'UserVoucher',
      targetId: null,
      reason: `${actorRole} xem danh sách người sở hữu voucher (${userVouchers.length} bản ghi)`,
      req,
    });
  }

  return userVouchers.map((uv) =>
    serializeUserVoucher(uv, voucherMap.get(uv.voucherId), userMap.get(uv.userId), {
      maskPii: isReceptionist,
    }),
  );
};

/**
 * Fetch all users who own a specific voucher (Admin & Receptionist).
 */
const getVoucherOwners = async (voucherIdParam, actor = null, req = null) => {
  const voucherId = parsePositiveInt(voucherIdParam, 'Voucher ID');
  const voucher = await Voucher.findOne({ id: voucherId });
  if (!voucher) {
    throw new ApiError(404, `Không tìm thấy voucher #${voucherId}`);
  }

  const actorRole = actor?.userType || actor?.role;
  const isReceptionist = actorRole === ROLES.RECEPTIONIST;
  let query = UserVoucher.find({ voucherId }).sort({ createdAt: -1 });
  if (isReceptionist) {
    query = query.limit(200);
  }
  const userVouchers = await query;
  if (userVouchers.length === 0) return [];

  const userIds = [...new Set(userVouchers.map((uv) => uv.userId))];
  const users = await User.find({ id: { $in: userIds } }, 'id fullName email phoneNumber').lean();
  const userMap = new Map(users.map((u) => [u.id, u]));

  if (actor) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.VIEW_VOUCHER_OWNERS,
      targetType: 'Voucher',
      targetId: voucherId,
      reason: `${actorRole} xem danh sách người sở hữu voucher #${voucherId} (${userVouchers.length} bản ghi)`,
      req,
    });
  }

  return userVouchers.map((uv) =>
    serializeUserVoucher(uv, voucher, userMap.get(uv.userId), {
      maskPii: isReceptionist,
    }),
  );
};

/**
 * Fetch all vouchers belonging to a specific user (Admin & Receptionist).
 */
const getUserVouchers = async (userIdParam, actor = null, req = null) => {
  const userId = parsePositiveInt(userIdParam, 'User ID');
  const targetUser = await User.findOne({ id: userId }).lean();
  if (!targetUser) {
    throw new ApiError(404, `Không tìm thấy người dùng #${userId}`);
  }

  const actorRole = actor?.userType || actor?.role;
  const isReceptionist = actorRole === ROLES.RECEPTIONIST;

  const userVouchers = await UserVoucher.find({ userId }).sort({ createdAt: -1 });
  let result = [];
  if (userVouchers.length > 0) {
    const voucherIds = [...new Set(userVouchers.map((uv) => uv.voucherId))];
    const vouchers = await Voucher.find({ id: { $in: voucherIds } });
    const voucherMap = new Map(vouchers.map((v) => [v.id, v]));
    result = userVouchers.map((uv) =>
      serializeUserVoucher(uv, voucherMap.get(uv.voucherId), targetUser, {
        maskPii: isReceptionist,
      }),
    );
  }

  if (actor) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.VIEW_USER_VOUCHERS,
      targetType: 'UserVoucher',
      targetId: userId,
      reason: `Xem danh sách voucher của người dùng #${userId} (${result.length} vouchers)`,
      changes: { userId, voucherCount: result.length },
      req,
    });
  }

  return result;
};

/**
 * Shared atomic voucher redemption core for staff & named internal callers.
 */
const _executeVoucherRedemption = async ({
  userVoucherId = null,
  voucherId = null,
  legacyId = null,
  userIdParam,
  actor,
  auditReason = null,
  req = null,
}) => {
  const userId = parsePositiveInt(userIdParam, 'User ID');
  const user = await User.findOne({ id: userId }).lean();
  if (!user) {
    throw new ApiError(404, `Không tìm thấy người dùng #${userId}`);
  }

  let userVoucher = null;
  let idLabel = '';

  if (userVoucherId !== null && userVoucherId !== undefined && userVoucherId !== '') {
    const parsedUvId = parsePositiveInt(userVoucherId, 'UserVoucher ID');
    idLabel = `#${parsedUvId}`;
    userVoucher = await UserVoucher.findOne({ id: parsedUvId, userId });
  } else if (voucherId !== null && voucherId !== undefined && voucherId !== '') {
    const parsedVId = parsePositiveInt(voucherId, 'Voucher ID');
    idLabel = `#${parsedVId}`;
    userVoucher = await UserVoucher.findOne({ voucherId: parsedVId, userId, used: false });
    if (!userVoucher) {
      userVoucher = await UserVoucher.findOne({ voucherId: parsedVId, userId });
    }
  } else {
    const paramId = parsePositiveInt(legacyId, 'Voucher ID');
    idLabel = `#${paramId}`;
    logger.warn(
      { caller: req?.originalUrl || 'service', paramId, userId },
      '[voucher.service] DEPRECATED: ambiguous positional ID in useVoucher; pass explicit { userVoucherId } or { voucherId } instead',
    );
    userVoucher = await UserVoucher.findOne({ id: paramId, userId });
    if (!userVoucher) {
      userVoucher = await UserVoucher.findOne({ voucherId: paramId, userId, used: false });
    }
    if (!userVoucher) {
      userVoucher = await UserVoucher.findOne({ voucherId: paramId, userId });
    }
  }

  if (!userVoucher) {
    throw new ApiError(404, 'Không tìm thấy voucher của người dùng', 'VOUCHER_NOT_FOUND');
  }

  const voucher = userVoucher.voucherId
    ? await Voucher.findOne({ id: userVoucher.voucherId })
    : null;

  if (userVoucher.used) {
    throw new ApiError(400, `Người dùng #${userId} không sở hữu hoặc đã sử dụng voucher này`, 'VOUCHER_ALREADY_USED');
  }

  const now = clock.now();
  if (voucher && voucher.enable === false) {
    throw new ApiError(400, `Voucher [${voucher.code}] đã bị vô hiệu hóa`, 'VOUCHER_DISABLED');
  }

  const effectiveExpiry = voucher?.expiryDate || userVoucher.expiryDate;
  if (effectiveExpiry && new Date(effectiveExpiry).getTime() < now.getTime()) {
    const label = voucher?.code || userVoucher.voucherCode || idLabel;
    throw new ApiError(400, `Voucher [${label}] đã hết hạn sử dụng`, 'VOUCHER_EXPIRED');
  }

  const updatedUserVoucher = await UserVoucher.findOneAndUpdate(
    { _id: userVoucher._id, used: false },
    { $set: { used: true, usedAt: now } },
    { returnDocument: 'after' },
  );

  if (!updatedUserVoucher) {
    throw new ApiError(400, `Người dùng #${userId} không sở hữu hoặc đã sử dụng voucher này`, 'VOUCHER_ALREADY_USED');
  }

  const codeLabel = voucher?.code || updatedUserVoucher.voucherCode || `#${updatedUserVoucher.voucherId || idLabel}`;
  await recordAudit({
    actor,
    action: AUDIT_ACTIONS.VOUCHER_REDEEM,
    targetType: 'UserVoucher',
    targetId: updatedUserVoucher.id,
    reason: auditReason || `Sử dụng voucher [${codeLabel}] cho bệnh nhân #${userId} (${user.fullName})`,
    changes: { after: { used: true, usedAt: updatedUserVoucher.usedAt } },
    req,
  });

  const actorRole = actor?.userType || actor?.role;
  return serializeUserVoucher(updatedUserVoucher, voucher, user, {
    maskPii: actorRole === ROLES.RECEPTIONIST,
  });
};

/**
 * Receptionist / Admin marks a user voucher as used (fail-closed RBAC).
 * Accepts either explicit `{ userVoucherId }` / `{ voucherId }` or legacy single ID (deprecated).
 */
const useVoucher = async (actor, voucherTargetParam, userIdParam, req) => {
  const actorRole = actor?.role || actor?.userType;
  const actorId = actor?.id ?? actor?.userId;
  if (!actor || !actorId || ![ROLES.ADMIN, ROLES.RECEPTIONIST].includes(actorRole)) {
    throw new ApiError(403, 'Chỉ Lễ tân hoặc Quản trị viên mới có quyền đánh dấu sử dụng voucher', 'FORBIDDEN_ROLE');
  }

  if (voucherTargetParam && typeof voucherTargetParam === 'object' && !Array.isArray(voucherTargetParam)) {
    const hasUvId = voucherTargetParam.userVoucherId !== undefined && voucherTargetParam.userVoucherId !== null && voucherTargetParam.userVoucherId !== '';
    const hasVId = voucherTargetParam.voucherId !== undefined && voucherTargetParam.voucherId !== null && voucherTargetParam.voucherId !== '';
    if (hasUvId && hasVId) {
      throw new ApiError(400, 'Chỉ truyền một trong hai: userVoucherId hoặc voucherId', 'INVALID_VOUCHER_TARGET');
    }
    if (!hasUvId && !hasVId && (voucherTargetParam.legacyId === undefined || voucherTargetParam.legacyId === null || voucherTargetParam.legacyId === '')) {
      throw new ApiError(400, 'Thiếu định danh voucher (userVoucherId hoặc voucherId)', 'INVALID_VOUCHER_TARGET');
    }
    return _executeVoucherRedemption({
      userVoucherId: hasUvId ? voucherTargetParam.userVoucherId : null,
      voucherId: hasVId ? voucherTargetParam.voucherId : null,
      legacyId: !hasUvId && !hasVId ? voucherTargetParam.legacyId : null,
      userIdParam,
      actor,
      req,
    });
  }

  return _executeVoucherRedemption({
    legacyId: voucherTargetParam,
    userIdParam,
    actor,
    req,
  });
};

/**
 * Named internal path for automated system flows (never mounted directly as HTTP route).
 */
const useVoucherInternal = async ({
  userVoucherId = null,
  voucherId = null,
  userId,
  reason = 'Hệ thống đánh dấu sử dụng voucher nội bộ',
  actor = null,
  req = null,
} = {}) => {
  const hasUvId = userVoucherId !== undefined && userVoucherId !== null && userVoucherId !== '';
  const hasVId = voucherId !== undefined && voucherId !== null && voucherId !== '';
  if (hasUvId === hasVId) {
    throw new ApiError(400, 'Đường nội bộ yêu cầu truyền chính xác một trong hai: userVoucherId hoặc voucherId', 'INVALID_VOUCHER_TARGET');
  }

  return _executeVoucherRedemption({
    userVoucherId: hasUvId ? userVoucherId : null,
    voucherId: hasVId ? voucherId : null,
    userIdParam: userId,
    actor: actor || { userId: 'SYSTEM', id: 'SYSTEM', role: 'SYSTEM' },
    auditReason: reason,
    req,
  });
};

/**
 * Issue/claim a voucher for a specific user (idempotent if already owned).
 */
const issueVoucherToUser = async (
  userIdParam,
  voucherIdParam,
  { actor = null, req = null, reason = 'Nhận voucher ưu đãi' } = {},
) => {
  const parsedUserId = parsePositiveInt(userIdParam, 'User ID');
  const parsedVoucherId = parsePositiveInt(voucherIdParam, 'Voucher ID');

  const [user, voucher] = await Promise.all([
    User.findOne({ id: parsedUserId }).lean(),
    Voucher.findOne({ id: parsedVoucherId }).lean(),
  ]);

  if (!user) {
    throw new ApiError(404, 'Người dùng không tồn tại');
  }
  if (!voucher) {
    throw new ApiError(404, 'Voucher không tồn tại');
  }
  if (!voucher.enable) {
    throw new ApiError(400, 'Voucher này hiện đã bị vô hiệu hóa');
  }

  const now = clock.now();
  if (voucher.expiryDate && new Date(voucher.expiryDate) <= now) {
    throw new ApiError(400, 'Voucher này đã hết hạn sử dụng');
  }

  let userVoucher = await UserVoucher.findOne({
    userId: parsedUserId,
    voucherId: voucher.id,
  });

  let isNewlyClaimed = false;
  if (!userVoucher) {
    if (await isEventExclusiveVoucher(voucher.id)) {
      throw new ApiError(
        403,
        `Mã voucher '${voucher.code}' chỉ dành cho bệnh nhân đã được cấp qua sự kiện liên kết`,
        'VOUCHER_NOT_OWNED',
      );
    }
    try {
      userVoucher = await UserVoucher.create({
        userId: parsedUserId,
        voucherId: voucher.id,
        issuedAt: now,
        used: false,
      });
      isNewlyClaimed = true;
    } catch (err) {
      if (err.code === 11000) {
        userVoucher = await UserVoucher.findOne({
          userId: parsedUserId,
          voucherId: voucher.id,
        });
      } else {
        throw err;
      }
    }
  }

  if (isNewlyClaimed && actor) {
    await recordAudit({
      actor,
      action: AUDIT_ACTIONS.VOUCHER_CLAIM,
      targetType: 'UserVoucher',
      targetId: userVoucher.id,
      reason,
      changes: {
        userId: parsedUserId,
        voucherId: voucher.id,
        voucherCode: voucher.code,
      },
      req,
    });
  }

  return serializeUserVoucher(userVoucher, voucher, user);
};

/**
 * Patient claims an active public voucher from Home page or Voucher page.
 * Event-exclusive vouchers cannot be self-claimed directly; they must be granted via confirmed event attendance.
 */
const claimVoucherForPatient = async (actor, voucherId, req = null) => {
  if (!actor || actor.userType !== ROLES.PATIENT) {
    throw new ApiError(403, 'Chỉ tài khoản bệnh nhân mới có thể lưu và sử dụng voucher');
  }
  const parsedVoucherId = parsePositiveInt(voucherId, 'Voucher ID');
  if (await isEventExclusiveVoucher(parsedVoucherId)) {
    throw new ApiError(
      403,
      'Voucher này chỉ được cấp cho bệnh nhân tham dự sự kiện liên kết',
      'EVENT_EXCLUSIVE_VOUCHER',
    );
  }
  return issueVoucherToUser(actor.id, parsedVoucherId, {
    actor,
    req,
    reason: 'Bệnh nhân lưu voucher từ trang chủ',
  });
};

/**
 * Calculate discount amount for an appointment total given a Voucher.
 */
const calculateVoucherDiscount = (voucher, totalAmount) => {
  if (!voucher || !Number.isFinite(totalAmount) || totalAmount <= 0) {
    return { discountAmount: 0, finalAmount: Math.max(0, totalAmount || 0) };
  }

  const rawVal = Number(voucher.discountValue) || 0;
  if (rawVal <= 0) {
    return { discountAmount: 0, finalAmount: totalAmount };
  }

  let discountAmount = 0;
  if (voucher.type === VOUCHER_TYPES.DISCOUNT) {
    const pct = Math.min(100, Math.max(0, rawVal));
    discountAmount = Math.round((totalAmount * pct) / 100);
  } else {
    const monetaryValue = rawVal < 1000 ? rawVal * 1000 : rawVal;
    discountAmount = Math.min(totalAmount, Math.round(monetaryValue));
  }

  const finalAmount = Math.max(0, totalAmount - discountAmount);
  return { discountAmount, finalAmount };
};

async function findBookingVoucher({ voucherId, voucherCode }) {
  let voucher = null;

  if (voucherId) {
    const vId = parsePositiveInt(voucherId, 'voucherId');
    voucher = await Voucher.findOne({ id: vId }).lean();
  } else if (typeof voucherCode === 'string' && voucherCode.trim()) {
    const cleanCode = voucherCode.trim().toUpperCase();
    voucher = await Voucher.findOne({
      code: { $regex: `^${escapeRegex(cleanCode)}$`, $options: 'i' },
    }).lean();
  }

  if (!voucher) {
    throw new ApiError(404, 'Mã voucher không tồn tại', 'VOUCHER_NOT_FOUND');
  }
  return voucher;
}

function checkBookingVoucher(voucher, now) {
  if (!voucher.enable) {
    throw new ApiError(400, 'Voucher này hiện không còn hoạt động', 'VOUCHER_DISABLED');
  }
  if (voucher.expiryDate && new Date(voucher.expiryDate) <= now) {
    throw new ApiError(400, 'Voucher này đã hết hạn sử dụng', 'VOUCHER_EXPIRED');
  }
}

async function consumeResolvedVoucher(userId, voucher, totalAmount) {
  const now = clock.now();
  checkBookingVoucher(voucher, now);
  let userVoucher = await UserVoucher.findOne({
    userId,
    voucherId: voucher.id,
  });

  if (userVoucher?.expiryDate && new Date(userVoucher.expiryDate) <= now) {
    throw new ApiError(409, 'Voucher này đã hết hạn sử dụng', 'VOUCHER_EXPIRED');
  }
  if (userVoucher && userVoucher.used) {
    throw new ApiError(409, `Bạn đã sử dụng mã voucher '${voucher.code}' trước đó`, 'VOUCHER_ALREADY_USED');
  }

  if (!userVoucher) {
    if (await isEventExclusiveVoucher(voucher.id)) {
      throw new ApiError(
        403,
        `Mã voucher '${voucher.code}' chỉ dành cho bệnh nhân đã được cấp qua sự kiện liên kết`,
        'VOUCHER_NOT_OWNED',
      );
    }
    try {
      userVoucher = await UserVoucher.create({
        userId,
        voucherId: voucher.id,
        issuedAt: now,
        used: true,
        usedAt: now,
      });
    } catch (err) {
      if (err.code === 11000) {
        const consumed = await UserVoucher.findOneAndUpdate(
          { userId, voucherId: voucher.id, used: false },
          { $set: { used: true, usedAt: now } },
          { returnDocument: 'after' },
        );
        if (!consumed) {
          throw new ApiError(409, `Mã voucher '${voucher.code}' đã được sử dụng`, 'VOUCHER_ALREADY_USED');
        }
        userVoucher = consumed;
      } else {
        throw err;
      }
    }
  } else {
    const consumed = await UserVoucher.findOneAndUpdate(
      { id: userVoucher.id, used: false },
      { $set: { used: true, usedAt: now } },
      { returnDocument: 'after' },
    );
    if (!consumed) {
      throw new ApiError(409, `Mã voucher '${voucher.code}' đã được sử dụng`, 'VOUCHER_ALREADY_USED');
    }
    userVoucher = consumed;
  }

  const { discountAmount, finalAmount } = calculateVoucherDiscount(voucher, totalAmount);

  return {
    voucher,
    userVoucher,
    discountAmount,
    originalAmount: totalAmount,
    finalAmount,
  };
};

async function consumeVoucherForBooking({ userId, voucherId, voucherCode, totalAmount }) {
  if (!voucherId && !voucherCode) return null;
  const voucher = await findBookingVoucher({ voucherId, voucherCode });
  return consumeResolvedVoucher(userId, voucher, totalAmount);
}

function bookingVoucherRequests(input) {
  const voucherId = input.voucherId ?? input.appointment?.voucherId;
  const voucherCode = input.voucherCode ?? input.appointment?.voucherCode;
  const codes = input.voucherCodes ?? input.appointment?.voucherCodes;
  if (codes == null) return voucherId || voucherCode ? [{ voucherId, voucherCode }] : [];
  if (voucherCode || voucherId || !Array.isArray(codes) || codes.length > 2 ||
      codes.some((c) => typeof c !== 'string' || !c.trim() || c.trim().length > 50)) {
    throw new ApiError(400, 'Chỉ chọn tối đa một mã giảm giá và một vé dịch vụ.', 'INVALID_VOUCHER_SELECTION');
  }
  return codes.map((code) => ({ voucherCode: code }));
}

async function existingVouchers(appointment) {
  if (appointment?.appliedVouchers?.length) return appointment.appliedVouchers;
  if (!appointment?.voucherId && !appointment?.voucherCode && !appointment?.userVoucherId) return [];
  // Old bookings only stored the first code. Preserve the actual amount already granted.
  const voucher = await findBookingVoucher(appointment);
  const saved = appointment.discountAmount;
  return [{
    voucherId: voucher.id, userVoucherId: appointment.userVoucherId, code: voucher.code,
    type: voucher.type, discountValue: voucher.discountValue, discountAmount: saved,
  }];
}

// Preview and commit share ordering and rounding, regardless of the order selected.
async function prepareBookingVouchers(input, totalAmount, appointment = null, userId = null) {
  const requests = bookingVoucherRequests(input);
  if (!requests.length && appointment) {
    throw new ApiError(400, 'Vui lòng cung cấp mã ưu đãi.', 'MISSING_VOUCHER');
  }
  const prior = await existingVouchers(appointment);
  const vouchers = await Promise.all(requests.map(findBookingVoucher));
  const items = [...prior, ...vouchers.map((v) => ({
    voucherId: v.id, code: v.code, type: v.type, discountValue: v.discountValue,
  }))];
  const types = new Set(items.map((v) => v.type));
  if (types.size !== items.length || items.some((v) => !Object.values(VOUCHER_TYPES).includes(v.type))) {
    throw new ApiError(409, 'Mỗi lịch hẹn chỉ dùng được một mã giảm giá và một vé dịch vụ.',
      prior.length ? 'VOUCHER_ALREADY_APPLIED' : 'VOUCHER_TYPE_CONFLICT');
  }
  for (const voucher of vouchers) {
    checkBookingVoucher(voucher, clock.now());
    if (await isEventExclusiveVoucher(voucher.id)) {
      const effectiveUserId = userId ?? appointment?.patientId ?? null;
      const ownsUnused = effectiveUserId
        ? await UserVoucher.exists({
            userId: Number(effectiveUserId),
            voucherId: voucher.id,
            used: false,
          })
        : false;
      if (!ownsUnused) {
        throw new ApiError(
          403,
          `Mã voucher '${voucher.code}' chỉ dành cho bệnh nhân đã được cấp qua sự kiện liên kết`,
          'VOUCHER_NOT_OWNED',
        );
      }
    }
  }
  items.sort((a, b) => Number(a.type === VOUCHER_TYPES.SERVICE_TICKET) - Number(b.type === VOUCHER_TYPES.SERVICE_TICKET));
  let finalAmount = totalAmount;
  const appliedVouchers = items.map((item) => {
    const discountAmount = item.discountAmount != null
      ? Math.min(finalAmount, item.discountAmount)
      : calculateVoucherDiscount(item, finalAmount).discountAmount;
    finalAmount -= discountAmount;
    return { ...item, discountAmount };
  });
  return {
    vouchers,
    fields: {
      appliedVouchers, originalAmount: totalAmount, discountAmount: totalAmount - finalAmount, finalAmount,
    },
  };
}

async function consumeBookingVouchers(userId, input, totalAmount, appointment = null) {
  const { vouchers, fields } = await prepareBookingVouchers(input, totalAmount, appointment, userId);
  const newIds = [];
  try {
    for (const voucher of vouchers) {
      const { userVoucher } = await consumeResolvedVoucher(userId, voucher, totalAmount);
      newIds.push(userVoucher.id);
      fields.appliedVouchers.find((v) => v.voucherId === voucher.id).userVoucherId = userVoucher.id;
    }
    // Keep the scalar fields readable by older clients.
    const first = fields.appliedVouchers[0];
    fields.voucherId = first?.voucherId ?? null;
    fields.voucherCode = first?.code ?? null;
    fields.userVoucherId = first?.userVoucherId ?? null;
    return { fields, newIds };
  } catch (err) {
    await rollbackBookingVouchers(newIds);
    throw err;
  }
}

async function rollbackBookingVouchers(ids) {
  await Promise.all(ids.map((id) => releaseConsumedUserVoucher(id)));
}

async function linkBookingVouchers(ids, appointmentId) {
  if (!ids.length) return;
  await UserVoucher.updateMany(
    { id: { $in: ids }, used: true, appointmentId: null },
    { $set: { appointmentId } },
  );
}

/**
 * Rollback a consumed UserVoucher if appointment creation fails or is cancelled.
 */
const releaseConsumedUserVoucher = async (userVoucherId) => {
  if (!userVoucherId) return;
  try {
    await UserVoucher.updateOne(
      { id: userVoucherId },
      { $set: { used: false, usedAt: null, appointmentId: null } },
    );
  } catch (err) {
    console.error('[releaseConsumedUserVoucher] Failed to rollback userVoucher:', err);
  }
};

module.exports = {
  getAllVouchers,
  listAllVouchers: getAllVouchers,
  listActivePublicVouchers,
  getVoucherById,
  createVoucher,
  updateVoucher,
  deleteVoucher,
  getMyVouchers,
  issueVoucherToUser,
  claimVoucherForPatient,
  getAllUserVouchers,
  getVoucherOwners,
  getUserVouchers,
  useVoucher,
  useVoucherInternal,
  markVoucherUsedForUser: useVoucher,
  calculateVoucherDiscount,
  prepareBookingVouchers,
  consumeBookingVouchers,
  rollbackBookingVouchers,
  linkBookingVouchers,
  consumeVoucherForBooking,
  releaseConsumedUserVoucher,
  serializeVoucher,
  serializeUserVoucher,
};
