import { createRequire } from 'node:module';
import { tool } from '@langchain/core/tools';

const require = createRequire(import.meta.url);
const z = require('zod');
const ApiError = require('../../../utils/ApiError');
const { DoctorShift, User, Specialty } = require('../../../models');
const patientShiftService = require('../../patientShift.service');
const chatbotSlotService = require('../../chatbotSlot.service');
const patientProfileService = require('../../patientProfile.service');
const patientAppointmentService = require('../../patientAppointment.service');
const patientEventService = require('../../patientEvent.service');
const { clock } = require('../../clock.service');
const { ROLES } = require('../../../constants/enums');

export const WRITE_TOOL_NAMES = new Set([
  'create_patient_profile',
  'create_appointment',
  'cancel_appointment',
  'reschedule_appointment',
  'register_event',
  'apply_voucher_to_appointment',
]);

function pushUiCard(config, card) {
  if (Array.isArray(config?.configurable?.uiCollector)) {
    config.configurable.uiCollector.push(card);
  }
}

function ensurePatientPrincipal(config, actionLabel) {
  const user = config?.configurable?.user;
  if (!user || !user.id) {
    pushUiCard(config, {
      type: 'REQUIRE_LOGIN',
      message: `Vui lòng đăng nhập tài khoản bệnh nhân để ${actionLabel}.`,
    });
    return {
      ok: false,
      responseJson: JSON.stringify({
        ok: false,
        code: 'REQUIRE_LOGIN',
        requiresLogin: true,
        message: `Người dùng chưa đăng nhập nên chưa thể ${actionLabel}. Hãy mời người dùng bấm nút Đăng nhập bên dưới để tiếp tục.`,
      }),
    };
  }

  if (user.userType !== ROLES.PATIENT) {
    return {
      ok: false,
      responseJson: JSON.stringify({
        ok: false,
        code: 'FORBIDDEN_ROLE',
        message: 'Tính năng này chỉ dành cho tài khoản Bệnh nhân (Patient).',
      }),
    };
  }

  return { ok: true, user };
}

export const getAvailableSlotsTool = tool(
  async ({ doctorId, specialtyId, date, shiftType, limit = 8 }, config) => {
    const cap = Math.max(1, Math.min(20, Number(limit) || 8));
    const slots = [];

    if (doctorId && date) {
      const shifts = await patientShiftService.getShiftsByDoctorAndDate(doctorId, date);
      const doc = await User.findOne({ id: Number(doctorId) }).select('specialtyId degree fullName').lean();
      const spec = doc?.specialtyId
        ? await Specialty.findOne({ id: doc.specialtyId }).select('id name').lean()
        : null;

      for (const sh of shifts) {
        if (shiftType && String(sh.shiftType || sh.shift).toUpperCase() !== shiftType.toUpperCase()) {
          continue;
        }
        for (const sl of sh.slots || []) {
          if (sl.status === 'AVAILABLE') {
            slots.push({
              shiftId: sh.id,
              slotId: sl.id,
              slotNumber: sl.slotNumber,
              date: sh.date,
              startTime: sl.startTime,
              endTime: sl.endTime,
              shiftType: sh.shiftType || sh.shift,
              doctorId: sh.doctorId,
              doctorName: doc?.degree ? `${doc.degree} ${sh.doctorName}` : sh.doctorName,
              specialtyId: spec?.id || doc?.specialtyId || null,
              specialtyName: spec?.name || '',
            });
          }
        }
      }
    } else if (doctorId && !date) {
      const today = patientShiftService.getTodayString();
      const currentTime = patientShiftService.getCurrentTimeString();
      const doc = await User.findOne({
        id: Number(doctorId),
        userType: ROLES.DOCTOR,
        isEnable: true,
      })
        .select('id fullName degree specialtyId')
        .lean();

      if (!doc) {
        return JSON.stringify({ ok: false, message: 'Không tìm thấy bác sĩ đang hoạt động.' });
      }
      const spec = doc.specialtyId
        ? await Specialty.findOne({ id: doc.specialtyId }).select('id name').lean()
        : null;

      const upcomingShifts = await DoctorShift.find({
        doctorId: doc.id,
        date: { $gte: today },
        status: 'ACTIVE',
      })
        .sort({ date: 1, startTime: 1 })
        .limit(10)
        .lean();

      for (const sh of upcomingShifts) {
        if (shiftType && String(sh.shift).toUpperCase() !== shiftType.toUpperCase()) {
          continue;
        }
        for (const sl of sh.slots || []) {
          if (sl.status !== 'AVAILABLE') continue;
          if (sh.date === today && sl.startTime <= currentTime) continue;
          slots.push({
            shiftId: sh.id,
            slotId: sl.id,
            slotNumber: sl.slotNumber,
            date: sh.date,
            startTime: sl.startTime,
            endTime: sl.endTime,
            shiftType: sh.shift,
            doctorId: doc.id,
            doctorName: doc.degree ? `${doc.degree} ${doc.fullName}` : doc.fullName,
            specialtyId: spec?.id || doc.specialtyId || null,
            specialtyName: spec?.name || '',
          });
          if (slots.length >= cap) break;
        }
        if (slots.length >= cap) break;
      }
    } else if (specialtyId) {
      if (date) {
        const docs = await User.find({
          userType: ROLES.DOCTOR,
          specialtyId: Number(specialtyId),
          isEnable: true,
        })
          .select('id fullName degree')
          .lean();
        const spec = await Specialty.findOne({ id: Number(specialtyId) }).select('id name').lean();
        for (const doc of docs) {
          const shifts = await patientShiftService.getShiftsByDoctorAndDate(doc.id, date);
          for (const sh of shifts) {
            if (shiftType && String(sh.shiftType || sh.shift).toUpperCase() !== shiftType.toUpperCase()) {
              continue;
            }
            for (const sl of sh.slots || []) {
              if (sl.status === 'AVAILABLE') {
                slots.push({
                  shiftId: sh.id,
                  slotId: sl.id,
                  slotNumber: sl.slotNumber,
                  date: sh.date,
                  startTime: sl.startTime,
                  endTime: sl.endTime,
                  shiftType: sh.shiftType || sh.shift,
                  doctorId: doc.id,
                  doctorName: doc.degree ? `${doc.degree} ${doc.fullName}` : doc.fullName,
                  specialtyId: Number(specialtyId),
                  specialtyName: spec?.name || '',
                });
              }
            }
          }
        }
      } else {
        const suggested = await chatbotSlotService.getSuggestedSlotsForSpecialty(
          Number(specialtyId),
          cap,
        );
        for (const s of suggested) {
          if (shiftType && String(s.shiftType).toUpperCase() !== shiftType.toUpperCase()) {
            continue;
          }
          slots.push({
            ...s,
            specialtyId: Number(specialtyId),
          });
        }
      }
    } else {
      return JSON.stringify({
        ok: false,
        message: 'Vui lòng truyền ít nhất specialtyId hoặc doctorId để tìm lịch trống.',
      });
    }

    const resultSlots = slots.slice(0, cap);
    pushUiCard(config, {
      type: 'SLOT_LIST',
      slots: resultSlots,
    });

    return JSON.stringify({
      ok: true,
      count: resultSlots.length,
      slots: resultSlots,
    });
  },
  {
    name: 'get_available_slots',
    description:
      'Tìm các ca trực và khung giờ khám còn trống (AVAILABLE) theo bác sĩ (doctorId) hoặc chuyên khoa (specialtyId), có thể lọc theo ngày YYYY-MM-DD và buổi (MORNING, AFTERNOON, EVENING).',
    schema: z.object({
      specialtyId: z.number().int().min(1).optional().describe('ID chuyên khoa'),
      doctorId: z.number().int().min(1).optional().describe('ID bác sĩ'),
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('Ngày khám định dạng YYYY-MM-DD'),
      shiftType: z.enum(['MORNING', 'AFTERNOON', 'EVENING']).optional().describe('Buổi khám'),
      limit: z.number().int().min(1).max(20).optional().describe('Số khung giờ tối đa'),
    }),
  },
);

export const getPatientProfilesTool = tool(
  async (_input, config) => {
    const auth = ensurePatientPrincipal(config, 'xem hồ sơ bệnh nhân');
    if (!auth.ok) return auth.responseJson;

    const profiles = await patientProfileService.getMyProfiles(auth.user.id);
    const accountOwnerHint = {
      fullName: auth.user.fullName || '',
      email: auth.user.email || '',
      phoneNumber: auth.user.phoneNumber || null,
      gender: auth.user.gender || 'Other',
    };

    pushUiCard(config, {
      type: 'PATIENT_PROFILES',
      profiles,
      accountOwnerHint,
    });

    // Never send sensitive PII/PHI (phoneNumber, email, dob, allergies, medicalHistory) to external LLM providers.
    // The full profile stays strictly in the direct UI card returned to the patient's browser.
    return JSON.stringify({
      ok: true,
      count: profiles.length,
      profiles: profiles.map((p) => ({
        id: p.id,
        gender: p.gender,
        relationship: p.relationship || 'Bản thân',
        hasDob: Boolean(p.dob),
        hasPhoneNumber: Boolean(p.phoneNumber),
        hasAllergies: Array.isArray(p.allergies) && p.allergies.length > 0,
        hasMedicalHistory: Array.isArray(p.medicalHistory) && p.medicalHistory.length > 0,
      })),
      accountOwnerHint: {
        gender: auth.user.gender || 'Other',
      },
    });
  },
  {
    name: 'get_patient_profiles',
    description:
      'Lấy danh sách hồ sơ bệnh nhân (bản thân & người thân) thuộc tài khoản đang đăng nhập để chọn khi đặt lịch hoặc xuất báo cáo.',
    schema: z.object({}),
  },
);

export const getMyAppointmentsTool = tool(
  async ({ filter = 'all' }, config) => {
    const auth = ensurePatientPrincipal(config, 'xem danh sách lịch hẹn');
    if (!auth.ok) return auth.responseJson;

    let upcoming = [];
    let history = [];

    if (filter === 'upcoming' || filter === 'all') {
      const today = clock.today();
      const appointments = await patientAppointmentService.getMyUpcomingAppointments(auth.user);
      upcoming = appointments.filter((a) =>
        a.appointmentDate >= today && !['CANCELLED', 'EXPIRED'].includes(a.status));
    }
    if (filter === 'history' || filter === 'all') {
      history = await patientAppointmentService.getMyCompletedAppointments(auth.user);
    }

    const combined = [...upcoming, ...history];
    pushUiCard(config, {
      type: 'MY_APPOINTMENTS',
      filter,
      appointments: combined.slice(0, 15),
    });

    return JSON.stringify({
      ok: true,
      count: combined.length,
      appointments: combined.slice(0, 12).map((a) => ({
        id: a.id,
        appointmentNo: a.appointmentNo,
        appointmentDate: a.appointmentDate,
        appointmentTime: a.appointmentTime,
        status: a.status,
        type: a.type,
        doctorId: a.doctorId,
        doctorName: a.doctorName,
        specialtyId: a.specialtyId,
        specialtyName: a.specialtyName,
        profileIds: (a.patients || []).map((p) => p.id).filter(Boolean),
        voucherCode: a.voucherCode || null,
        appliedVouchers: a.appliedVouchers?.map(({ code, type, discountAmount }) => ({ code, type, discountAmount })),
        originalAmount: a.originalAmount ?? null,
        discountAmount: a.discountAmount ?? 0,
        finalAmount: a.finalAmount,
      })),
    });
  },
  {
    name: 'get_my_appointments',
    description:
      'Xem danh sách lịch hẹn sắp tới và lịch sử khám bệnh của tài khoản bệnh nhân đang đăng nhập.',
    schema: z.object({
      filter: z
        .enum(['upcoming', 'history', 'all'])
        .optional()
        .describe('upcoming: lịch sắp tới/đã hủy, history: lịch đã khám xong, all: tất cả'),
    }),
  },
);

export const createPatientProfileTool = tool(
  async (input, config) => {
    const auth = ensurePatientPrincipal(config, 'tạo hồ sơ bệnh nhân mới');
    if (!auth.ok) return auth.responseJson;

    try {
      const created = await patientProfileService.createProfile(auth.user, input);
      pushUiCard(config, {
        type: 'PROFILE_CREATED',
        profile: created,
      });

      return JSON.stringify({
        ok: true,
        profile: {
          id: created.id,
          gender: created.gender,
          relationship: created.relationship,
        },
      });
    } catch (err) {
      if (!(err instanceof ApiError) || err.statusCode >= 500) throw err;
      return JSON.stringify({
        ok: false,
        code: err.code || 'CREATE_PROFILE_FAILED',
        message: err.message || 'Không thể tạo hồ sơ bệnh nhân',
      });
    }
  },
  {
    name: 'create_patient_profile',
    description:
      'Tạo một hồ sơ bệnh nhân mới (bản thân hoặc người thân) vào cơ sở dữ liệu. Tool này thuộc nhóm ghi dữ liệu và sẽ yêu cầu người dùng xác nhận.',
    schema: z.object({
      fullName: z.string().min(1).max(255).describe('Họ và tên đầy đủ của người khám'),
      phoneNumber: z.string().optional().describe('Số điện thoại 10 số, ví dụ 0901234567'),
      dob: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('Ngày sinh YYYY-MM-DD'),
      gender: z.enum(['Male', 'Female', 'Other']).optional().describe('Giới tính'),
      relationship: z.string().optional().describe('Mối quan hệ, ví dụ: Bản thân, Con, Mẹ'),
      allergies: z.array(z.string()).optional().describe('Danh sách dị ứng thuốc/thực phẩm'),
      medicalHistory: z.array(z.string()).optional().describe('Tiền sử bệnh nền'),
    }),
  },
);

export const createAppointmentTool = tool(
  async (input, config) => {
    const auth = ensurePatientPrincipal(config, 'đặt lịch khám');
    if (!auth.ok) return auth.responseJson;

    const patientsPayload = [];
    if (Array.isArray(input.profileIds) && input.profileIds.length > 0) {
      for (const pid of input.profileIds) {
        patientsPayload.push({
          id: pid,
          ...(input.symptoms ? { intake: { symptoms: input.symptoms } } : {}),
        });
      }
    } else if (input.inlinePatient) {
      patientsPayload.push({
        ...input.inlinePatient,
        ...(input.symptoms ? { intake: { symptoms: input.symptoms } } : {}),
      });
    } else {
      return JSON.stringify({
        ok: false,
        message: 'Cần cung cấp ít nhất 1 hồ sơ bệnh nhân (profileIds) hoặc thông tin người khám (inlinePatient).',
      });
    }

    try {
      if (input.slotId || input.appointmentTime) {
        const shiftCheck = await DoctorShift.findOne({
          id: Number(input.shiftId),
          status: 'ACTIVE',
        }).lean();
        if (shiftCheck && Array.isArray(shiftCheck.slots)) {
          const targetSlot = input.slotId
            ? shiftCheck.slots.find((s) => s.id === Number(input.slotId))
            : shiftCheck.slots.find((s) => s.startTime === input.appointmentTime);
          if (!targetSlot || targetSlot.status !== 'AVAILABLE') {
            return JSON.stringify({
              ok: false,
              code: 'SLOT_ALREADY_BOOKED',
              message:
                'Khung giờ bạn chọn vừa được đặt hết. Vui lòng chọn một khung giờ trống khác.',
            });
          }
        }
      }

      const booked = await patientAppointmentService.bookAppointment(
        auth.user,
        {
          specialtyId: input.specialtyId,
          ...(input.doctorId ? { doctorId: input.doctorId } : {}),
        },
        {
          shiftId: input.shiftId,
          ...(input.slotId ? { slotId: input.slotId } : {}),
          ...(input.appointmentTime ? { appointmentTime: input.appointmentTime } : {}),
          voucherCode: input.voucherCode || undefined,
        voucherCodes: input.voucherCodes,
          patients: patientsPayload,
          appointment: {
            type: 'OFFLINE',
            reason: input.reason || input.symptoms || 'Đặt lịch qua Trợ lý AI',
          },
          ...(input.symptoms ? { intake: { symptoms: input.symptoms } } : {}),
        },
      );

      pushUiCard(config, {
        type: 'APPOINTMENT_BOOKED',
        appointment: booked,
      });

      return JSON.stringify({
        ok: true,
        appointment: {
          id: booked.id,
          appointmentNo: booked.appointmentNo,
          appointmentDate: booked.appointmentDate,
          appointmentTime: booked.appointmentTime,
          status: booked.status,
          type: booked.type,
          doctorName: booked.doctorName,
          specialtyName: booked.specialtyName,
          finalAmount: booked.finalAmount,
          requiresPayment: booked.status === 'PENDING_PAYMENT',
        },
      });
    } catch (err) {
      if (!(err instanceof ApiError) || err.statusCode >= 500) throw err;
      return JSON.stringify({
        ok: false,
        code: err.code || 'BOOKING_FAILED',
        message: err.message || 'Không thể đặt lịch khám',
        ...(err.details ? { details: err.details } : {}),
      });
    }
  },
  {
    name: 'create_appointment',
    description:
      'Đặt lịch khám mới cho bệnh nhân (hỗ trợ tối đa 4 người/ca khám, dùng voucherCodes cho một mã giảm giá và một vé dịch vụ cùng lúc). Bắt buộc gọi get_available_slots và get_patient_profiles trước để có shiftId, slotId và profileIds chính xác.',
    schema: z.object({
      specialtyId: z.number().int().min(1).describe('ID chuyên khoa'),
      doctorId: z.number().int().min(1).optional().describe('ID bác sĩ'),
      shiftId: z.number().int().min(1).describe('ID ca trực'),
      slotId: z.number().int().min(1).optional().describe('ID khung giờ cụ thể trong ca trực'),
      appointmentTime: z.string().optional().describe('Giờ bắt đầu HH:mm nếu không truyền slotId'),
      profileIds: z
        .array(z.number().int().min(1))
        .min(1)
        .max(4)
        .optional()
        .describe('Danh sách ID hồ sơ bệnh nhân đã có'),
      inlinePatient: z
        .object({
          fullName: z.string().min(1),
          phoneNumber: z.string().optional(),
          dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
          gender: z.enum(['Male', 'Female', 'Other']).optional(),
          relationship: z.string().optional(),
        })
        .optional()
        .describe('Thông tin người khám mới nếu chưa có profileId'),
      // Gemini's function parameters support enum, but z.literal emits an unsupported const.
      appointmentType: z.enum(['OFFLINE']).optional().describe('Chỉ khám tại phòng khám'),
      symptoms: z.string().optional().describe('Triệu chứng tiền khám của bệnh nhân'),
      reason: z.string().optional().describe('Lý do khám bệnh'),
      voucherCode: z.string().optional().describe('Chỉ dùng cho một mã, không dùng cùng voucherCodes'),
      voucherCodes: z.array(z.string().trim().min(1).max(50)).min(1).max(2).optional()
        .describe('Chọn tối đa một DISCOUNT và một SERVICE_TICKET, gửi cả hai trong cùng một lần gọi'),
    }),
  },
);

export const cancelAppointmentTool = tool(
  async ({ appointmentId, reason }, config) => {
    const auth = ensurePatientPrincipal(config, 'hủy lịch hẹn');
    if (!auth.ok) return auth.responseJson;

    try {
      const cancelled = await patientAppointmentService.cancelPatientAppointment(
        auth.user,
        appointmentId,
        { reason: reason || 'Bệnh nhân yêu cầu hủy qua Trợ lý AI' },
        null,
        { actionSource: 'chatbot', actorType: 'AI_AGENT' },
      );

      pushUiCard(config, {
        type: 'APPOINTMENT_CANCELLED',
        appointment: cancelled,
      });

      const updatedUser = await User.findOne({ id: auth.user.id })
        .select('isBookingLocked bookingLockedUntil')
        .lean();
      const lockUntil = updatedUser?.bookingLockedUntil ? new Date(updatedUser.bookingLockedUntil) : null;
      const isNowBookingLocked = Boolean(lockUntil && lockUntil > clock.now());

      return JSON.stringify({
        ok: true,
        appointment: {
          id: cancelled.id,
          appointmentNo: cancelled.appointmentNo,
          status: cancelled.status,
          appointmentDate: cancelled.appointmentDate,
          appointmentTime: cancelled.appointmentTime,
        },
        ...(isNowBookingLocked
          ? {
              bookingLocked: true,
              bookingLockedUntil: lockUntil.toISOString(),
              bookingLockedUntilDisplay: patientAppointmentService.formatClinicDateTimeVi(lockUntil),
            }
          : {}),
      });
    } catch (err) {
      if (!(err instanceof ApiError) || err.statusCode >= 500) throw err;
      return JSON.stringify({
        ok: false,
        code: err.code || 'CANCEL_FAILED',
        message: err.message || 'Không thể hủy lịch hẹn',
      });
    }
  },
  {
    name: 'cancel_appointment',
    description:
      'Hủy một lịch hẹn sắp tới của bệnh nhân theo appointmentId (tuân thủ quy định hủy trước giờ khám tối thiểu 24h).',
    schema: z.object({
      appointmentId: z.number().int().min(1).describe('ID số của lịch hẹn cần hủy'),
      reason: z.string().min(2).max(500).optional().describe('Lý do hủy lịch'),
    }),
  },
);

export const rescheduleAppointmentTool = tool(
  async ({ appointmentId, newShiftId, newSlotId, reason }, config) => {
    const auth = ensurePatientPrincipal(config, 'đổi lịch hẹn');
    if (!auth.ok) return auth.responseJson;

    try {
      const result = await patientAppointmentService.rescheduleAppointmentByPatient(
        auth.user,
        appointmentId,
        {
          newShiftId,
          newSlotId: newSlotId ?? null,
          reason: reason || 'Bệnh nhân đổi lịch qua Trợ lý AI',
          actorType: 'AI_AGENT',
          source: 'chatbot',
        },
      );

      const newAppt = result?.newAppointment || result?.appointment || result;
      pushUiCard(config, {
        type: 'APPOINTMENT_RESCHEDULED',
        appointment: newAppt,
      });

      return JSON.stringify({
        ok: true,
        result: {
          id: newAppt?.id,
          appointmentNo: newAppt?.appointmentNo,
          appointmentDate: newAppt?.appointmentDate,
          appointmentTime: newAppt?.appointmentTime,
          status: newAppt?.status,
        },
      });
    } catch (err) {
      if (!(err instanceof ApiError) || err.statusCode >= 500) throw err;
      return JSON.stringify({
        ok: false,
        code: err.code || 'RESCHEDULE_FAILED',
        message: err.message || 'Không thể đổi lịch hẹn',
      });
    }
  },
  {
    name: 'reschedule_appointment',
    description:
      'Đổi ngày/giờ cho một lịch hẹn hiện có sang ca trực mới (newShiftId, newSlotId) của cùng bác sĩ.',
    schema: z.object({
      appointmentId: z.number().int().min(1).describe('ID lịch hẹn hiện tại cần đổi'),
      newShiftId: z.number().int().min(1).describe('ID ca trực mới'),
      newSlotId: z.number().int().min(1).optional().describe('ID khung giờ mới'),
      reason: z.string().max(500).optional().describe('Lý do đổi lịch'),
    }),
  },
);

export const registerEventTool = tool(
  async ({ eventId }, config) => {
    const auth = ensurePatientPrincipal(config, 'đăng ký tham gia sự kiện');
    if (!auth.ok) return auth.responseJson;

    try {
      const reg = await patientEventService.registerEvent(auth.user, eventId);
      pushUiCard(config, {
        type: 'EVENT_REGISTERED',
        registration: reg,
      });

      return JSON.stringify({
        ok: true,
        registration: reg,
      });
    } catch (err) {
      if (!(err instanceof ApiError) || err.statusCode >= 500) throw err;
      return JSON.stringify({
        ok: false,
        code: err.code || 'EVENT_REGISTER_FAILED',
        message: err.message || 'Không thể đăng ký sự kiện',
      });
    }
  },
  {
    name: 'register_event',
    description: 'Đăng ký tham gia sự kiện sức khỏe của phòng khám cho bệnh nhân đang đăng nhập.',
    schema: z.object({
      eventId: z.number().int().min(1).describe('ID của sự kiện muốn đăng ký'),
    }),
  },
);

export const applyVoucherToAppointmentTool = tool(
  async ({ appointmentId, appointmentNo, voucherCode, voucherCodes }, config) => {
    const auth = ensurePatientPrincipal(config, 'áp dụng mã giảm giá cho lịch hẹn');
    if (!auth.ok) return auth.responseJson;

    const target = appointmentId ?? appointmentNo;
    if (!target) {
      return JSON.stringify({
        ok: false,
        code: 'MISSING_APPOINTMENT',
        message: 'Vui lòng cung cấp appointmentId hoặc mã lịch hẹn (appointmentNo). Hãy gọi get_my_appointments trước nếu chưa biết mã lịch.',
      });
    }

    try {
      const updated = await patientAppointmentService.applyVoucherToAppointment(
        auth.user,
        target,
        { voucherCode, voucherCodes },
        null,
        { actionSource: 'chatbot', actorType: 'AI_AGENT' },
      );

      pushUiCard(config, {
        type: 'VOUCHER_APPLIED',
        appointment: updated,
      });

      return JSON.stringify({
        ok: true,
        appointment: {
          id: updated.id,
          appointmentNo: updated.appointmentNo,
          appointmentDate: updated.appointmentDate,
          appointmentTime: updated.appointmentTime,
          voucherCode: updated.voucherCode,
          appliedVouchers: updated.appliedVouchers?.map(({ code, type, discountAmount }) => ({ code, type, discountAmount })),
          originalAmount: updated.originalAmount,
          discountAmount: updated.discountAmount,
          finalAmount: updated.finalAmount,
        },
      });
    } catch (err) {
      if (!(err instanceof ApiError) || err.statusCode >= 500) throw err;
      return JSON.stringify({
        ok: false,
        code: err.code || 'APPLY_VOUCHER_FAILED',
        message: err.message || 'Không thể áp dụng mã giảm giá cho lịch hẹn này',
      });
    }
  },
  {
    name: 'apply_voucher_to_appointment',
    description:
      'Áp một mã giảm giá và/hoặc một vé dịch vụ trong một lần gọi cho lịch hẹn chưa thanh toán. Nếu đã có một loại, chỉ gửi loại còn thiếu.',
    schema: z.object({
      appointmentId: z.number().int().min(1).optional().describe('ID số của lịch hẹn đã đặt'),
      appointmentNo: z.string().trim().min(3).max(40).optional().describe('Mã lịch hẹn, ví dụ OFF39079CE4'),
      voucherCode: z.string().trim().min(1).max(50).optional().describe('Một mã, không dùng cùng voucherCodes'),
      voucherCodes: z.array(z.string().trim().min(1).max(50)).min(1).max(2).optional()
        .describe('Các mã muốn thêm, tối đa một DISCOUNT và một SERVICE_TICKET'),
    }),
  },
);

export const patientTools = [
  getAvailableSlotsTool,
  getPatientProfilesTool,
  getMyAppointmentsTool,
  createPatientProfileTool,
  createAppointmentTool,
  cancelAppointmentTool,
  rescheduleAppointmentTool,
  registerEventTool,
  applyVoucherToAppointmentTool,
];
