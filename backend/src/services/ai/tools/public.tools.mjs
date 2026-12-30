import { createRequire } from 'node:module';
import { tool } from '@langchain/core/tools';

const require = createRequire(import.meta.url);
const z = require('zod');
const { User, Specialty, UserVoucher, Voucher } = require('../../../models');
const chatbotOpsService = require('../../chatbotOps.service');
const patientEventService = require('../../patientEvent.service');
const voucherService = require('../../voucher.service');
const { ROLES } = require('../../../constants/enums');
const { readCatalog } = require('../catalogCache');

function publicSpecialties() {
  return readCatalog('specialties', () => Specialty.find({ isEnable: { $ne: false } })
    .select('id name description imageId').sort({ id: 1 }).lean());
}

function publicDoctors() {
  return readCatalog('doctors', () => User.find({ userType: ROLES.DOCTOR, isEnable: { $ne: false } })
    .select('id fullName degree specialtyId description experience consultationFee imageId')
    .sort({ id: 1 }).lean());
}

function pushUiCard(config, card) {
  if (Array.isArray(config?.configurable?.uiCollector)) {
    config.configurable.uiCollector.push(card);
  }
}

export const getSpecialtiesTool = tool(
  async (_input, config) => {
    const list = await publicSpecialties();
    const items = list.map((s) => ({
      id: s.id,
      name: s.name,
      description: s.description || '',
      imageUrl: s.imageId ? `/api/images/${s.imageId}` : null,
    }));

    pushUiCard(config, {
      type: 'SPECIALTY_LIST',
      items,
    });

    return JSON.stringify({
      ok: true,
      count: items.length,
      specialties: items.map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description.slice(0, 180),
      })),
    });
  },
  {
    name: 'get_specialties',
    description:
      'Lấy danh sách các chuyên khoa đang hoạt động tại phòng khám (ID, tên chuyên khoa, mô tả).',
    schema: z.object({}),
  },
);

export const getDoctorsTool = tool(
  async ({ specialtyId, specialtyName, keyword, limit = 10 }, config) => {
    const [specialties, allDoctors] = await Promise.all([publicSpecialties(), publicDoctors()]);
    const specMap = new Map(specialties.map((s) => [Number(s.id), s.name]));

    let resolvedSpecId = specialtyId ? Number(specialtyId) : null;
    if (!resolvedSpecId && specialtyName && specialtyName.trim()) {
      const needle = specialtyName.trim().toLowerCase();
      const matched = specialties.find((s) => s.name.toLowerCase().includes(needle));
      if (matched) resolvedSpecId = Number(matched.id);
    }

    let doctors = resolvedSpecId
      ? allDoctors.filter((doctor) => Number(doctor.specialtyId) === resolvedSpecId)
      : allDoctors;

    if (keyword && keyword.trim()) {
      const kw = keyword.trim().toLowerCase();
      doctors = doctors.filter(
        (d) =>
          String(d.fullName || '').toLowerCase().includes(kw) ||
          String(d.description || '').toLowerCase().includes(kw) ||
          String(specMap.get(Number(d.specialtyId)) || '').toLowerCase().includes(kw),
      );
    }

    const capped = doctors.slice(0, Math.max(1, Math.min(20, Number(limit) || 10)));
    const items = capped.map((d) => ({
      id: d.id,
      fullName: d.fullName,
      degree: d.degree || 'BS',
      specialtyId: d.specialtyId || null,
      specialtyName: d.specialtyId ? specMap.get(Number(d.specialtyId)) || 'Đa khoa' : 'Đa khoa',
      consultationFee: Number(d.consultationFee || 200000),
      experience: d.experience || '',
      description: d.description || '',
      avatarUrl: d.imageId ? `/api/images/${d.imageId}` : null,
    }));

    pushUiCard(config, {
      type: 'DOCTOR_LIST',
      specialtyId: resolvedSpecId,
      items,
    });

    return JSON.stringify({
      ok: true,
      count: items.length,
      doctors: items.map((d) => ({
        id: d.id,
        fullName: d.fullName,
        degree: d.degree,
        specialtyId: d.specialtyId,
        specialtyName: d.specialtyName,
        consultationFee: d.consultationFee,
        experience: d.experience.slice(0, 120),
      })),
    });
  },
  {
    name: 'get_doctors',
    description:
      'Tra cứu danh sách bác sĩ của phòng khám, có thể lọc theo specialtyId, tên chuyên khoa (specialtyName) hoặc tên bác sĩ (keyword).',
    schema: z.object({
      specialtyId: z.number().int().min(1).optional().describe('ID chuyên khoa'),
      specialtyName: z.string().optional().describe('Tên chuyên khoa cần lọc'),
      keyword: z.string().optional().describe('Từ khóa tên bác sĩ hoặc kinh nghiệm'),
      limit: z.number().int().min(1).max(20).optional().describe('Số lượng bác sĩ tối đa trả về'),
    }),
  },
);

export const getClinicInfoTool = tool(
  async (_input, config) => {
    const hours = chatbotOpsService.getClinicHoursData();
    const address = chatbotOpsService.getClinicAddressData();
    const [parkingInfo, pricing] = await readCatalog('clinic', () => Promise.all([
      chatbotOpsService.resolveDynamicParkingInfo(),
      chatbotOpsService.getClinicPricingData({ limitDoctors: 8 }),
    ]));

    const infoPayload = {
      clinicName: hours.clinicName,
      address: address.clinicAddress,
      hotline: address.clinicHotline,
      openHours: hours.clinicOpenHours,
      checkinEarlyMinutes: hours.checkinEarlyMinutes,
      parkingInfo: parkingInfo || address.parkingInfo || '',
      minFee: pricing.minFee,
      maxFee: pricing.maxFee,
      currency: pricing.currency,
      bySpecialty: pricing.bySpecialty,
    };

    pushUiCard(config, {
      type: 'CLINIC_INFO',
      ...infoPayload,
    });

    return JSON.stringify({
      ok: true,
      ...infoPayload,
    });
  },
  {
    name: 'get_clinic_info',
    description:
      'Lấy thông tin giới thiệu phòng khám: tên phòng khám, địa chỉ, hotline, giờ mở cửa, gửi xe và khung giá khám theo chuyên khoa.',
    schema: z.object({}),
  },
);

function formatVoucherSummaryForLlm(v) {
  const isServiceTicket = String(v.type || '').toUpperCase() === 'SERVICE_TICKET';
  const rawVal = Number(v.discountValue);
  let benefitText = isServiceTicket ? 'Vé dịch vụ ưu đãi' : 'Ưu đãi giảm giá';
  if (Number.isFinite(rawVal) && rawVal > 0) {
    if (isServiceTicket) {
      const monetary = rawVal < 1000 ? rawVal * 1000 : rawVal;
      benefitText = `Trị giá ${Math.round(monetary).toLocaleString('vi-VN')}đ`;
    } else {
      benefitText = `Giảm ${rawVal}%`;
    }
  }
  return {
    ...v,
    typeLabel: isServiceTicket ? 'Vé dịch vụ' : 'Mã giảm giá',
    benefitText,
  };
}

export const getEventsVouchersTool = tool(
  async (_input, config) => {
    const user = config?.configurable?.user || null;
    const [events, publicVouchers] = await Promise.all([
      patientEventService.getAvailableEvents(user),
      voucherService.listActivePublicVouchers(),
    ]);

    let myVouchers = [];
    if (user && user.id && user.userType === ROLES.PATIENT) {
      const owned = await UserVoucher.find({
        userId: Number(user.id),
        used: false,
      })
        .sort({ id: -1 })
        .lean();

      if (owned.length > 0) {
        const vIds = [...new Set(owned.map((uv) => uv.voucherId).filter(Boolean))];
        const vDocs = vIds.length ? await Voucher.find({ id: { $in: vIds } }).lean() : [];
        const vMap = new Map(vDocs.map((v) => [v.id, v]));
        myVouchers = owned.map((uv) => {
          const v = vMap.get(uv.voucherId) || {};
          return {
            id: uv.id,
            voucherId: uv.voucherId,
            code: uv.voucherCode || v.code || '',
            name: uv.voucherName || v.name || 'Voucher ưu đãi',
            discountValue: uv.discountValue ?? v.discountValue ?? null,
            type: uv.type || v.type || 'DISCOUNT',
            expiryDate: uv.expiryDate || v.expiryDate || null,
          };
        });
      }
    }

    pushUiCard(config, {
      type: 'EVENTS_VOUCHERS',
      events,
      publicVouchers,
      myVouchers,
    });

    const formattedPublicVouchers = publicVouchers.slice(0, 12).map(formatVoucherSummaryForLlm);
    const formattedMyVouchers = myVouchers.slice(0, 12).map(formatVoucherSummaryForLlm);
    const serviceTicketCount = formattedPublicVouchers.filter(
      (v) => String(v.type || '').toUpperCase() === 'SERVICE_TICKET',
    ).length;
    const discountVoucherCount = formattedPublicVouchers.length - serviceTicketCount;

    return JSON.stringify({
      ok: true,
      eventCount: events.length,
      events: events.slice(0, 12).map((e) => ({
        id: e.id,
        title: e.title,
        location: e.location,
        startDate: e.startDate,
        endDate: e.endDate,
        voucherCode: e.voucherCode,
        registrationStatus: e.registrationStatus || null,
      })),
      publicVoucherCount: publicVouchers.length,
      serviceTicketCount,
      discountVoucherCount,
      publicVouchers: formattedPublicVouchers,
      myVoucherCount: myVouchers.length,
      myVouchers: formattedMyVouchers,
    });
  },
  {
    name: 'get_events_vouchers',
    description:
      'Tra cứu dữ liệu MỚI NHẤT từ cơ sở dữ liệu về danh sách sự kiện đang mở, mã giảm giá (DISCOUNT) và vé dịch vụ (SERVICE_TICKET) của phòng khám (bao gồm cả voucher/vé dịch vụ trong ví cá nhân nếu đã đăng nhập). Luôn gọi lại tool này mỗi khi người dùng hỏi về sự kiện, voucher hoặc vé dịch vụ.',
    schema: z.object({}),
  },
);

export const publicTools = [
  getSpecialtiesTool,
  getDoctorsTool,
  getClinicInfoTool,
  getEventsVouchersTool,
];
