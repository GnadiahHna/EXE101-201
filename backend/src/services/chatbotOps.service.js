const { Specialty, User, Voucher, Event, KnowledgeEntry } = require('../models');
const { configService } = require('../config/config.service');
const { clock } = require('./clock.service');
const { matchesWordBoundary, hasPricingQuery, formatDoctorDisplayName } = require('../utils/chatText');
const { normalizeScopeText } = require('./chatbotScope.service');
const { renderTemplate } = require('./aiReceptionist/knowledge.service');
const {
  isGenuineListSpecialtiesQuestion,
  matchActiveSpecialtyFromQuery,
} = require('./aiReceptionist/specialtyResolver.service');

function getClinicHoursData() {
  return {
    clinicName: configService.clinicName,
    clinicOpenHours: configService.clinicOpenHours,
    checkinEarlyMinutes: configService.checkinEarlyMinutes || 60,
  };
}

function getClinicAddressData() {
  return {
    clinicName: configService.clinicName,
    clinicAddress: configService.clinicAddress,
    clinicHotline: configService.clinicHotline,
    parkingInfo: configService.clinicParkingInfo || '',
  };
}

/**
 * Resolve parking info uniformly from runtime config (`CLINIC_PARKING_INFO`) or active DB FAQ entry.
 * Returns empty string when neither exists so callers omit the line cleanly instead of showing placeholders.
 */
async function resolveDynamicParkingInfo() {
  if (configService.clinicParkingInfo) {
    return configService.clinicParkingInfo;
  }
  const kbEntry = await KnowledgeEntry.findOne({
    isActive: true,
    requiresApproval: { $ne: true },
    tags: { $in: ['dau xe', 'do xe', 'gui xe', 'bai xe', 'parking', 'đỗ xe', 'gửi xe'] },
  })
    .select('answer')
    .sort({ id: 1 })
    .lean();

  if (kbEntry?.answer) {
    return renderTemplate(kbEntry.answer);
  }
  return '';
}

async function getClinicPricingData({ limitDoctors = 20 } = {}) {
  const [doctors, specialties] = await Promise.all([
    User.find({
      $or: [{ role: 'Doctor' }, { userType: 'Doctor' }],
      isEnable: true,
      isDeleted: { $ne: true },
    })
      .select('id fullName degree specialtyId consultationFee')
      .sort({ id: 1 })
      .lean(),
    Specialty.find({ isEnable: true }).select('id name').sort({ id: 1 }).lean(),
  ]);

  const specNameMap = new Map(specialties.map((s) => [Number(s.id), s.name]));
  const fees = doctors.map((d) => Number(d.consultationFee || 0)).filter((f) => Number.isFinite(f) && f > 0);
  const minFee = fees.length ? Math.min(...fees) : 150000;
  const maxFee = fees.length ? Math.max(...fees) : 500000;

  const normalizedDoctors = doctors.map((d) => ({
    id: d.id,
    name: formatDoctorDisplayName(d, 'Bác sĩ chuyên khoa'),
    specialtyId: d.specialtyId || null,
    specialtyName: d.specialtyId ? specNameMap.get(Number(d.specialtyId)) || null : null,
    consultationFee: Number(d.consultationFee || 0),
  }));

  const groupedBySpec = new Map();
  for (const doc of normalizedDoctors) {
    if (!doc.specialtyId || !doc.specialtyName) continue;
    const sid = Number(doc.specialtyId);
    if (!groupedBySpec.has(sid)) {
      groupedBySpec.set(sid, {
        specialtyId: sid,
        specialtyName: doc.specialtyName,
        doctors: [],
      });
    }
    groupedBySpec.get(sid).doctors.push({
      id: doc.id,
      name: doc.name,
      consultationFee: doc.consultationFee,
    });
  }

  const bySpecialty = Array.from(groupedBySpec.values()).map((grp) => {
    const specFees = grp.doctors.map((d) => Number(d.consultationFee || 0)).filter((f) => Number.isFinite(f) && f > 0);
    return {
      specialtyId: grp.specialtyId,
      specialtyName: grp.specialtyName,
      minFee: specFees.length ? Math.min(...specFees) : minFee,
      maxFee: specFees.length ? Math.max(...specFees) : maxFee,
      doctorCount: grp.doctors.length,
      doctors: grp.doctors.slice(0, 6),
    };
  });

  return {
    clinicName: configService.clinicName,
    minFee,
    maxFee,
    currency: 'VNĐ',
    doctorCount: doctors.length,
    doctors: normalizedDoctors.slice(0, limitDoctors),
    bySpecialty,
  };
}

function formatClinicPricingBlock(
  clinicInfo,
  { requestedSpecialtyId = null, requestedSpecialtyName = null } = {},
) {
  if (!clinicInfo || !clinicInfo.feeRange) return [];
  const currency = clinicInfo.feeRange.currency || 'VNĐ';
  const lines = [];
  const bySpec = Array.isArray(clinicInfo.bySpecialty) ? clinicInfo.bySpecialty : [];

  let matchedSpec = null;
  if (requestedSpecialtyId) {
    matchedSpec = bySpec.find((s) => Number(s.specialtyId) === Number(requestedSpecialtyId)) || null;
  }
  if (!matchedSpec && requestedSpecialtyName) {
    const cleanReq = String(requestedSpecialtyName).toLowerCase().trim();
    matchedSpec = bySpec.find((s) => String(s.specialtyName || '').toLowerCase().trim() === cleanReq) || null;
  }

  if (matchedSpec) {
    const specFeeText =
      matchedSpec.minFee === matchedSpec.maxFee
        ? `${Number(matchedSpec.minFee).toLocaleString('vi-VN')} ${currency}`
        : `${Number(matchedSpec.minFee).toLocaleString('vi-VN')} - ${Number(matchedSpec.maxFee).toLocaleString('vi-VN')} ${currency}`;
    lines.push(`- Phí khám chuyên khoa **${matchedSpec.specialtyName}**: **${specFeeText}**`);
    for (const d of (matchedSpec.doctors || []).slice(0, 3)) {
      if (d?.consultationFee > 0) {
        lines.push(`  • ${d.name}: ${Number(d.consultationFee).toLocaleString('vi-VN')} ${currency}`);
      }
    }
    lines.push(
      `- Khung giá khám toàn phòng khám: ${Number(clinicInfo.feeRange.minFee).toLocaleString('vi-VN')} - ${Number(clinicInfo.feeRange.maxFee).toLocaleString('vi-VN')} ${currency}`,
    );
    return lines;
  }

  lines.push(
    `- Chi phí khám tham khảo: ${Number(clinicInfo.feeRange.minFee).toLocaleString('vi-VN')} - ${Number(clinicInfo.feeRange.maxFee).toLocaleString('vi-VN')} ${currency}`,
  );
  if (bySpec.length > 0) {
    const specParts = bySpec.slice(0, 5).map((s) => {
      const range =
        s.minFee === s.maxFee
          ? `${Number(s.minFee).toLocaleString('vi-VN')} ${currency}`
          : `${Number(s.minFee).toLocaleString('vi-VN')} - ${Number(s.maxFee).toLocaleString('vi-VN')} ${currency}`;
      return `${s.specialtyName}: ${range}`;
    });
    lines.push(`- Theo chuyên khoa: ${specParts.join('; ')}`);
  }
  return lines;
}

async function getActiveVouchersData({ limit = 5 } = {}) {
  const now = clock.now();
  const eventVoucherIds = (await Event.distinct('voucherId', { voucherId: { $ne: null } }))
    .map(Number)
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  const filter = {
    enable: true,
    $or: [{ expiryDate: null }, { expiryDate: { $gt: now } }],
  };
  if (eventVoucherIds.length > 0) {
    filter.id = { $nin: eventVoucherIds };
  }
  const activeVouchers = await Voucher.find(filter)
    .select('id code name discountValue discountType expiryDate')
    .limit(limit)
    .lean();

  return {
    count: activeVouchers.length,
    vouchers: activeVouchers.map((v) => ({
      id: v.id,
      code: v.code,
      name: v.name || 'Ưu đãi khám bệnh',
      discountType: v.discountType || 'FIXED',
      discountValue: Number(v.discountValue || 0),
      expiryDate: v.expiryDate ? new Date(v.expiryDate).toISOString().slice(0, 10) : null,
    })),
  };
}

async function getSpecialtiesData() {
  const specialties = await Specialty.find({ isEnable: true })
    .select('id name description triageHints')
    .sort({ id: 1 })
    .lean();

  return specialties.map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description || 'Khám và điều trị chuyên sâu',
    triageHints: Array.isArray(s.triageHints) ? s.triageHints : [],
  }));
}

const DEFAULT_BOOKING_STEPS = [
  'Chọn chuyên khoa hoặc bác sĩ theo triệu chứng hay nhu cầu khám.',
  'Chọn ngày và khung giờ còn trống phù hợp.',
  'Điền thông tin bệnh nhân, lý do khám và mã ưu đãi (nếu có).',
  'Đặt lịch trên web và đến khám trực tiếp tại phòng khám. Vui lòng liên hệ quầy lễ tân để được hỗ trợ thanh toán.',
];

const DEFAULT_PAYMENT_METHODS = [
  'VNPay (QR Pay, ATM nội địa, thẻ quốc tế)',
  'Tiền mặt / QR tại quầy lễ tân',
];

function extractBookingStepsFromText(renderedText = '') {
  const lines = String(renderedText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const numbered = [];
  for (const line of lines) {
    const match = /^\d+[.)]\s*(.+)$/.exec(line);
    if (match && match[1]) {
      numbered.push(match[1].trim());
    }
  }
  if (numbered.length > 0) return numbered;
  return lines.slice(0, 6);
}

function getBookingGuideData() {
  const cfgSteps = configService.clinicBookingSteps;
  const cfgPayments = configService.clinicPaymentMethods;
  return {
    steps: cfgSteps.length > 0 ? cfgSteps : [...DEFAULT_BOOKING_STEPS],
    paymentMethods: cfgPayments.length > 0 ? cfgPayments : [...DEFAULT_PAYMENT_METHODS],
    policy: {
      cancelMinHours: configService.cancelMinHours || 24,
      maxPatientReschedules: configService.maxPatientReschedules || 2,
      cancelLockThreshold: configService.cancelLockThreshold || 3,
      bookingLockDurationHours: configService.bookingLockDurationHours || 24,
      maxPatientsPerAppointment: configService.maxPatientsPerAppointment || 4,
      paymentPendingTtlMinutes: configService.paymentPendingTtlMinutes || 15,
    },
  };
}

/**
 * Resolve booking steps & payment info dynamically from runtime config (`CLINIC_BOOKING_STEPS`,
 * `CLINIC_PAYMENT_METHODS`) or active DB KB entries before falling back to defaults.
 */
async function resolveDynamicBookingGuide() {
  const base = getBookingGuideData();
  let steps = base.steps;
  let paymentMethods = base.paymentMethods;
  let stepsSource = configService.clinicBookingSteps.length > 0 ? 'config' : 'default';
  let bookingGuideKbId = null;

  if (configService.clinicBookingSteps.length === 0) {
    const guideKb = await KnowledgeEntry.findOne({
      ...KnowledgeEntry.patientFilter(),
      tags: { $in: ['quy trinh dat lich', 'huong dan dat lich', 'cach dat lich', 'cac buoc dat lich'] },
    })
      .select('id answer')
      .sort({ id: 1 })
      .lean();

    if (guideKb?.answer) {
      const renderedGuide = renderTemplate(guideKb.answer);
      const parsedSteps = extractBookingStepsFromText(renderedGuide);
      if (parsedSteps.length > 0) {
        steps = parsedSteps;
        stepsSource = 'kb';
        bookingGuideKbId = guideKb.id;
      }
    }
  }

  if (configService.clinicPaymentMethods.length === 0) {
    const payKb = await KnowledgeEntry.findOne({
      ...KnowledgeEntry.patientFilter(),
      tags: { $in: ['vnpay', 'hinh thuc thanh toan', 'thanh toan'] },
    })
      .select('id answer')
      .sort({ id: 1 })
      .lean();

    if (payKb?.answer) {
      paymentMethods = [renderTemplate(payKb.answer)];
    }
  }

  return {
    steps,
    paymentMethods,
    policy: base.policy,
    stepsSource,
    bookingGuideKbId,
  };
}

/**
 * Structured operational data provider shared across LLM tools and deterministic fallback.
 */
async function getClinicStructuredSnapshot({ topic = 'ALL' } = {}) {
  const normalizedTopic = String(topic || 'ALL').toUpperCase();
  const hours = getClinicHoursData();
  const address = getClinicAddressData();

  const [parkingInfo, guide, pricing, vouchersData, specialties] = await Promise.all([
    resolveDynamicParkingInfo(),
    resolveDynamicBookingGuide(),
    ['ALL', 'PRICING', 'DOCTORS'].includes(normalizedTopic) ? getClinicPricingData() : null,
    ['ALL', 'VOUCHERS'].includes(normalizedTopic) ? getActiveVouchersData() : null,
    ['ALL', 'SPECIALTIES', 'DOCTORS'].includes(normalizedTopic) ? getSpecialtiesData() : null,
  ]);

  return {
    topic: normalizedTopic,
    clinicName: configService.clinicName,
    clinicAddress: address.clinicAddress,
    clinicHotline: address.clinicHotline,
    clinicOpenHours: hours.clinicOpenHours,
    checkinEarlyMinutes: hours.checkinEarlyMinutes,
    parkingInfo,
    cancelMinHours: guide.policy.cancelMinHours,
    maxPatientReschedules: guide.policy.maxPatientReschedules,
    cancelLockThreshold: guide.policy.cancelLockThreshold,
    bookingLockDurationHours: guide.policy.bookingLockDurationHours,
    paymentPendingTtlMinutes: guide.policy.paymentPendingTtlMinutes,
    ...(pricing
      ? {
          feeRange: { minFee: pricing.minFee, maxFee: pricing.maxFee, currency: pricing.currency },
          doctors: pricing.doctors,
          bySpecialty: pricing.bySpecialty,
        }
      : {}),
    ...(vouchersData ? { activeVouchers: vouchersData.vouchers } : {}),
    ...(specialties ? { specialties } : {}),
    bookingSteps: guide.steps,
    paymentMethods: guide.paymentMethods,
    bookingGuideSource: guide.stepsSource,
    ...(bookingGuideKbIdField(guide)),
  };
}

function bookingGuideKbIdField(guide) {
  return guide?.bookingGuideKbId ? { bookingGuideKbId: guide.bookingGuideKbId } : {};
}

/**
 * Handle operational questions with fixed templates ONLY for fallback / rollback (`CHAT_LLM_FIRST=false`).
 * Uses the exact same structured getters as LLM tools (zero duplicate DB queries).
 */
async function answerClinicOperations(
  text,
  activeSpecialties = null,
  { enforceGenuineCatalogOnly = configService.chatLlmFirst } = {},
) {
  if (!text) return null;
  const expandedText = normalizeScopeText(text).expandedClean || text;

  // 1. Giờ làm việc / Giờ mở cửa
  if (matchesWordBoundary(expandedText, ['gio lam viec', 'gio mo cua', 'mo cua luc may gio', 'mo cua may gio', 'may gio dong cua', 'kham chu nhat khong', 'lich lam viec phong kham', 'gio kham cua phong kham'])) {
    const hours = getClinicHoursData();
    return {
      urgency: 'info',
      intent: 'clinic_hours',
      specialtyId: null,
      suggestedSlots: [],
      actions: [{ type: 'NAVIGATE', label: 'Xem lịch khám', value: '/doctors' }],
      answer: `🕒 **Thời gian làm việc của ${hours.clinicName}:**\n\n- ${hours.clinicOpenHours}\n\nQuý khách có thể đặt hẹn trước qua website để được phục vụ chu đáo nhất và không phải chờ đợi.`,
    };
  }

  // 2. Địa chỉ / Vị trí / Đậu xe
  if (matchesWordBoundary(expandedText, ['dia chi', 'o dau', 'cho nao', 'vi tri phong kham', 'dia diem', 'duong di', 'dau xe', 'do xe', 'gui xe', 'bai xe', 'de xe'])) {
    const addr = getClinicAddressData();
    const parkingInfo = await resolveDynamicParkingInfo();
    const parkingLine = parkingInfo
      ? `- Khu vực đỗ xe: ${parkingInfo}`
      : `- Khu vực đỗ xe: Vui lòng liên hệ bộ phận lễ tân qua hotline ${addr.clinicHotline} để được hướng dẫn trực tiếp.`;
    return {
      urgency: 'info',
      intent: 'clinic_address',
      specialtyId: null,
      suggestedSlots: [],
      actions: [
        { type: 'CALL', label: `Hotline: ${addr.clinicHotline}`, value: `tel:${addr.clinicHotline}` },
      ],
      answer: `📍 **Địa chỉ phòng khám:**\n\n**${addr.clinicName}**\n- Địa chỉ: ${addr.clinicAddress}\n- Hotline hỗ trợ: ${addr.clinicHotline}\n${parkingLine}`,
    };
  }

  // 3. Bảng giá khám / Chi phí khám bệnh
  if (hasPricingQuery(text)) {
    const pricing = await getClinicPricingData();
    const specialties =
      Array.isArray(activeSpecialties) && activeSpecialties.length > 0
        ? activeSpecialties
        : await getSpecialtiesData();
    const matchedSpec = matchActiveSpecialtyFromQuery(text, specialties, { allowOpsModifiers: true });
    const pricingLines = formatClinicPricingBlock(
      {
        clinicName: pricing.clinicName,
        feeRange: { minFee: pricing.minFee, maxFee: pricing.maxFee, currency: pricing.currency },
        doctors: pricing.doctors,
        bySpecialty: pricing.bySpecialty,
      },
      {
        requestedSpecialtyId: matchedSpec?.id || null,
        requestedSpecialtyName: matchedSpec?.name || null,
      },
    );

    return {
      urgency: 'info',
      intent: 'clinic_pricing',
      specialtyId: matchedSpec?.id || null,
      suggestedSlots: [],
      actions: [{ type: 'NAVIGATE', label: 'Xem danh sách bác sĩ & giá', value: '/doctors' }],
      answer: `💰 **Chi phí khám bệnh tại ${pricing.clinicName}:**\n\n${pricingLines.join('\n')}\n- Chi phí các dịch vụ xét nghiệm, chẩn đoán hình ảnh sẽ được bác sĩ tư vấn cụ thể theo chỉ định y khoa.\n\n*Thông tin mang tính tham khảo. Quý khách có thể xem giá chi tiết từng bác sĩ khi chọn lịch khám.*`,
    };
  }

  // 4. Mã giảm giá / Voucher ưu đãi
  if (matchesWordBoundary(expandedText, ['voucher', 'ma giam gia', 'khuyen mai', 'uu dai', 'co giam gia khong'])) {
    const { vouchers } = await getActiveVouchersData({ limit: 5 });

    let voucherText = 'Hiện tại phòng khám chưa có mã giảm giá công khai mới.';
    if (vouchers.length > 0) {
      const list = vouchers.map((v) => {
        const valStr = v.discountType === 'PERCENT' ? `${v.discountValue}%` : `${(v.discountValue || 0).toLocaleString('vi-VN')} VNĐ`;
        const expStr = v.expiryDate ? ` (Hạn dùng: ${new Date(v.expiryDate).toLocaleDateString('vi-VN')})` : '';
        return `- **${v.code}**: ${v.name || 'Ưu đãi khám bệnh'} (Giảm ${valStr})${expStr}`;
      }).join('\n');
      voucherText = `Các mã ưu đãi đang áp dụng tại phòng khám:\n\n${list}\n\n*Nhập mã tại bước thanh toán khi đặt lịch hẹn.*`;
    }

    return {
      urgency: 'info',
      intent: 'clinic_voucher',
      specialtyId: null,
      suggestedSlots: [],
      actions: [{ type: 'NAVIGATE', label: 'Đặt lịch ngay', value: '/booking' }],
      answer: `🎁 **Thông tin ưu đãi:**\n\n${voucherText}`,
    };
  }

  // 5. Danh sách chuyên khoa (CHỈ trả lời khi thực sự hỏi danh sách chung, KHÔNG trả lời khi hỏi chuyên khoa/thời gian cụ thể)
  if (matchesWordBoundary(expandedText, ['chuyen khoa', 'cac khoa', 'kham nhung khoa nao', 'co nhung chuyen khoa gi'])) {
    const specialties =
      Array.isArray(activeSpecialties) && activeSpecialties.length > 0
        ? activeSpecialties
        : await getSpecialtiesData();
    if (enforceGenuineCatalogOnly && !isGenuineListSpecialtiesQuestion(text, specialties)) {
      return null;
    }
    let specList = 'Nội tổng quát, Ngoại khoa, Nhi khoa, Sản phụ khoa, Tai mũi họng, Răng hàm mặt, Da liễu, Mắt...';
    if (specialties.length > 0) {
      specList = specialties.map((s) => `- **${s.name}**: ${s.description || 'Khám và điều trị chuyên sâu'}`).join('\n');
    }

    return {
      urgency: 'info',
      intent: 'clinic_specialties',
      specialtyId: null,
      suggestedSlots: [],
      actions: [{ type: 'NAVIGATE', label: 'Xem chi tiết chuyên khoa', value: '/specialties' }],
      answer: `🏥 **Các chuyên khoa tại ${configService.clinicName}:**\n\n${specList}\n\nBạn có thể nhấn vào để xem thông tin bác sĩ phụ trách từng khoa.`,
    };
  }

  // 6. Quy trình đặt lịch và thanh toán
  if (matchesWordBoundary(expandedText, ['quy trinh dat lich', 'huong dan dat lich', 'cach dat lich', 'thanh toan nhu the nao', 'hinh thuc thanh toan'])) {
    const guide = await resolveDynamicBookingGuide();
    const stepLines = guide.steps.map((s, idx) => `${idx + 1}. ${s}`).join('\n');
    const paymentLine = guide.paymentMethods.join('; ');
    return {
      urgency: 'info',
      intent: 'clinic_booking_guide',
      specialtyId: null,
      suggestedSlots: [],
      actions: [{ type: 'NAVIGATE', label: 'Bắt đầu đặt lịch', value: '/booking' }],
      answer: `📋 **Quy trình đặt lịch & thanh toán:**\n\n${stepLines}\n\n💳 **Hình thức thanh toán:** ${paymentLine}.`,
    };
  }

  return null;
}

module.exports = {
  getClinicHoursData,
  getClinicAddressData,
  getClinicPricingData,
  formatClinicPricingBlock,
  getActiveVouchersData,
  getSpecialtiesData,
  getBookingGuideData,
  resolveDynamicBookingGuide,
  resolveDynamicParkingInfo,
  getClinicStructuredSnapshot,
  answerClinicOperations,
};
