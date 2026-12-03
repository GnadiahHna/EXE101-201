const { Specialty, User, Voucher, KnowledgeEntry } = require('../models');
const { configService } = require('../config/config.service');
const { clock } = require('./clock.service');
const { matchesWordBoundary } = require('../utils/chatText');
const { normalizeScopeText } = require('./chatbotScope.service');
const { renderTemplate } = require('./aiReceptionist/knowledge.service');
const { isGenuineListSpecialtiesQuestion } = require('./aiReceptionist/specialtyResolver.service');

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

async function getClinicPricingData({ limitDoctors = 15 } = {}) {
  const doctors = await User.find({
    $or: [{ role: 'Doctor' }, { userType: 'Doctor' }],
    isEnable: true,
    isDeleted: { $ne: true },
  })
    .select('id fullName degree specialtyId consultationFee')
    .lean();

  const fees = doctors.map((d) => Number(d.consultationFee || 0)).filter((f) => Number.isFinite(f) && f > 0);
  const minFee = fees.length ? Math.min(...fees) : 150000;
  const maxFee = fees.length ? Math.max(...fees) : 500000;

  return {
    clinicName: configService.clinicName,
    minFee,
    maxFee,
    currency: 'VNĐ',
    doctorCount: doctors.length,
    doctors: doctors.slice(0, limitDoctors).map((d) => ({
      id: d.id,
      name: `${d.degree ? `${d.degree} ` : ''}${d.fullName}`,
      specialtyId: d.specialtyId || null,
      consultationFee: Number(d.consultationFee || 0),
    })),
  };
}

async function getActiveVouchersData({ limit = 5 } = {}) {
  const now = clock.now();
  const activeVouchers = await Voucher.find({
    enable: true,
    $or: [{ expiryDate: null }, { expiryDate: { $gt: now } }],
  })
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

function getBookingGuideData() {
  return {
    steps: [
      'Chọn chuyên khoa hoặc bác sĩ theo triệu chứng hay nhu cầu khám.',
      'Chọn ngày và khung giờ (slot) còn trống phù hợp.',
      'Điền thông tin bệnh nhân, lý do khám và mã voucher (nếu có).',
      'Thanh toán linh hoạt qua VNPay (QR Pay, thẻ nội địa/quốc tế) đối với khám Online hoặc thanh toán tại quầy lễ tân khi khám Offline.',
    ],
    paymentMethods: ['VNPay (QR Pay, ATM nội địa, thẻ quốc tế)', 'Tiền mặt / QR tại quầy lễ tân'],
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
 * Structured operational data provider shared across LLM tools and deterministic fallback.
 */
async function getClinicStructuredSnapshot({ topic = 'ALL' } = {}) {
  const normalizedTopic = String(topic || 'ALL').toUpperCase();
  const hours = getClinicHoursData();
  const address = getClinicAddressData();
  const guide = getBookingGuideData();

  const [parkingInfo, pricing, vouchersData, specialties] = await Promise.all([
    resolveDynamicParkingInfo(),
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
        }
      : {}),
    ...(vouchersData ? { activeVouchers: vouchersData.vouchers } : {}),
    ...(specialties ? { specialties } : {}),
    bookingSteps: guide.steps,
    paymentMethods: guide.paymentMethods,
  };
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
  if (matchesWordBoundary(expandedText, ['bang gia', 'gia kham', 'chi phi kham', 'phi kham', 'kham ton bao nhieu', 'gia tien', 'kham bao nhieu', 'bao nhieu tien'])) {
    const pricing = await getClinicPricingData();
    const formattedMin = pricing.minFee.toLocaleString('vi-VN');
    const formattedMax = pricing.maxFee.toLocaleString('vi-VN');

    return {
      urgency: 'info',
      intent: 'clinic_pricing',
      specialtyId: null,
      suggestedSlots: [],
      actions: [{ type: 'NAVIGATE', label: 'Xem danh sách bác sĩ & giá', value: '/doctors' }],
      answer: `💰 **Chi phí khám bệnh tại ${pricing.clinicName}:**\n\n- Giá khám chuyên khoa dao động từ **${formattedMin} VNĐ** đến **${formattedMax} VNĐ** (tùy theo học vị bác sĩ và hình thức khám trực tiếp hoặc trực tuyến).\n- Chi phí các dịch vụ xét nghiệm, chẩn đoán hình ảnh sẽ được bác sĩ tư vấn cụ thể theo chỉ định y khoa.\n\n*Thông tin mang tính tham khảo. Quý khách có thể xem giá chi tiết từng bác sĩ khi chọn lịch khám.*`,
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
    return {
      urgency: 'info',
      intent: 'clinic_booking_guide',
      specialtyId: null,
      suggestedSlots: [],
      actions: [{ type: 'NAVIGATE', label: 'Bắt đầu đặt lịch', value: '/booking' }],
      answer: `📋 **Quy trình đặt lịch & thanh toán:**\n\n1. **Chọn chuyên khoa & bác sĩ**: Tìm kiếm theo triệu chứng hoặc bác sĩ mong muốn.\n2. **Chọn ngày & khung giờ**: Chọn slot khám còn trống phù hợp với thời gian của bạn.\n3. **Điền thông tin bệnh nhân**: Họ tên, ngày sinh, lý do khám và áp dụng mã giảm giá (nếu có).\n4. **Thanh toán linh hoạt**: Hỗ trợ thanh toán online qua cổng VNPay (QR Pay, thẻ ngân hàng, ví điện tử) hoặc thanh toán tại quầy lễ tân khi đến khám.`,
    };
  }

  return null;
}

module.exports = {
  getClinicHoursData,
  getClinicAddressData,
  getClinicPricingData,
  getActiveVouchersData,
  getSpecialtiesData,
  getBookingGuideData,
  getClinicStructuredSnapshot,
  answerClinicOperations,
};
