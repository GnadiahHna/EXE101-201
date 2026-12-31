import crypto from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createRequire } from 'node:module';
import {
  StateGraph,
  MessagesAnnotation,
  START,
  END,
  interrupt,
  Command,
} from '@langchain/langgraph';
import {
  SystemMessage,
  HumanMessage,
  AIMessage,
  ToolMessage,
} from '@langchain/core/messages';

import { recentMessages, toolsForTurn } from './modelInput.mjs';
import { quickReply } from './quickReplies.mjs';
import { publicTools } from './tools/public.tools.mjs';
import { patientTools, WRITE_TOOL_NAMES } from './tools/patient.tools.mjs';
import { reportTools } from './tools/report.tools.mjs';
import { getCheckpointer, deleteThreadCheckpoints } from './checkpointer.mjs';
import {
  buildSystemPrompt,
  shouldRouteToComplexModel,
  getBoundClinicModel,
} from './prompts.mjs';

const require = createRequire(import.meta.url);
const mongoose = require('mongoose');
const {
  AiThread,
  Specialty,
  User,
  DoctorShift,
  PatientProfile,
  Appointment,
  Event,
} = require('../../models');
const voucherService = require('../voucher.service');
const { requireInPerson } = require('../appointmentMode');
const { ROLES } = require('../../constants/enums');
const { configService } = require('../../config/config.service');
const { consumeDailyBudgetWithStatus } = require('../gemini.client');
const { checkEmergencyTrigger, getEmergencyResponse } = require('../../utils/chatEmergency');
const logger = require('../../utils/logger');
const ApiError = require('../../utils/ApiError');

const GUEST_THREAD_TTL_MS = 24 * 60 * 60 * 1000;
const RESUME_LOCK_TTL_MS = 60 * 1000;

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Strip single-use PDF download tokens before persisting turns into MongoDB
 * (live HTTP response still delivers the raw downloadToken to the requesting patient).
 */
function sanitizeUiPayloadForStorage(cards) {
  if (!Array.isArray(cards) || cards.length === 0) return null;
  return cards.map((card) => {
    if (card && card.type === 'PDF_REPORT_CARD') {
      const { downloadToken: _token, downloadUrl: _url, ...safeRest } = card;
      return { ...safeRest, tokenRedacted: true };
    }
    return card;
  });
}

async function enforceAiAgentBudgetAndPolicy() {
  if (!configService.aiProcessingEnabled) {
    throw new ApiError(
      503,
      'Tính năng Trợ lý AI hiện đang tạm dừng bảo trì. Vui lòng thử lại sau.',
      'AI_DISABLED',
    );
  }
  if (process.env.NODE_ENV === 'test' && mongoose.connection.readyState !== 1) {
    return;
  }
  const budget = await consumeDailyBudgetWithStatus('ai_agent', configService.aiAgentDailyBudget);
  if (!budget.allowed) {
    throw new ApiError(
      429,
      'Trợ lý AI đã đạt giới hạn lượt phục vụ hôm nay. Vui lòng liên hệ hotline phòng khám hoặc thử lại vào ngày mai.',
      'AI_DAILY_BUDGET_EXCEEDED',
    );
  }
}

export const allClinicTools = [...publicTools, ...patientTools, ...reportTools];
const toolMap = new Map(allClinicTools.map((t) => [t.name, t]));

function normalizeViPhrase(rawText) {
  return String(rawText || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[.!?…,"'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Accept a complete decision only. Never infer consent from a word in a longer message.
const APPROVE = /^(?:da |toi )?(?:xac nhan|dong y|ok|oke|okay|yes|chot(?: lich)?|dat di|dat luon|duoc roi|vang)(?: dat lich| giup toi| nay)?(?: nhe| a)?$/;
const REJECT = /^(?:thoi )?(?:huy|huy bo|huy di|khong|thoi|cancel|no|tu choi|dung dat|khong dat nua|khong dong y)(?: giup toi| nhe)?$/;

export function matchVoiceConfirmDecision(rawText) {
  if (/[?？]/.test(rawText)) return null;
  const cleaned = normalizeViPhrase(rawText);
  if (REJECT.test(cleaned)) return 'reject';
  return APPROVE.test(cleaned) ? 'approve' : null;
}

export function extractAssistantText(message) {
  if (!message) return '';
  const content = message.content;
  if (typeof content === 'string') {
    return content.trim();
  }
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (typeof block === 'string') {
        parts.push(block);
      } else if (
        block &&
        typeof block === 'object' &&
        (block.type === 'text' || block.type === 'output_text') &&
        typeof block.text === 'string'
      ) {
        parts.push(block.text);
      }
    }
    return parts.join('\n').trim();
  }
  return '';
}

function extractUsageMetadata(message) {
  const usage = message?.usage_metadata || {};
  const inputTokens = Number(usage.input_tokens || 0);
  const outputTokens = Number(usage.output_tokens || 0);
  const cachedInputTokens = Number(
    usage.input_token_details?.cache_read ||
      message?.response_metadata?.usage?.input_tokens_details?.cached_tokens ||
      0,
  );
  return { inputTokens, outputTokens, cachedInputTokens };
}

async function previewVoucherDiscount(args, baseAmount, appointment = null, userId = null) {
  const { fields } = await voucherService.prepareBookingVouchers(args, baseAmount, appointment, userId);
  return {
    voucherCode: fields.appliedVouchers[0]?.code ?? null,
    appliedVouchers: fields.appliedVouchers.map(({ code, type, discountAmount }) => ({ code, type, discountAmount })),
    originalFee: baseAmount,
    discountAmount: fields.discountAmount,
    finalFee: fields.finalAmount,
  };
}

async function buildConfirmCardPayload(toolCalls, user) {
  const items = [];

  for (const tc of toolCalls) {
    const args = tc.args || {};

    if (tc.name === 'create_appointment') {
      const [specialty, shift] = await Promise.all([
        args.specialtyId ? Specialty.findOne({ id: Number(args.specialtyId) }).select('id name').lean() : null,
        args.shiftId ? DoctorShift.findOne({ id: Number(args.shiftId) }).lean() : null,
      ]);

      const resolvedDoctorId = args.doctorId || shift?.doctorId;
      const doctor = resolvedDoctorId
        ? await User.findOne({ id: Number(resolvedDoctorId) })
            .select('id fullName degree consultationFee')
            .lean()
        : null;

      let selectedSlot;
      let slotLabel = args.appointmentTime || '';
      if (shift && Array.isArray(shift.slots)) {
        const matchedSlot = args.slotId
          ? shift.slots.find((s) => s.id === Number(args.slotId))
          : args.appointmentTime
            ? shift.slots.find((s) => s.startTime === args.appointmentTime)
            : shift.slots.find((s) => s.status === 'AVAILABLE');
        if (matchedSlot) {
          selectedSlot = matchedSlot;
          slotLabel = `${matchedSlot.startTime} - ${matchedSlot.endTime}`;
        }
      }

      let patientNames = [];
      if (Array.isArray(args.profileIds) && args.profileIds.length > 0 && user?.id) {
        const profs = await PatientProfile.find({
          ownerId: Number(user.id),
          id: { $in: args.profileIds.map(Number) },
        })
          .select('id fullName relationship')
          .lean();
        patientNames = profs.map((p) =>
          p.relationship ? `${p.fullName} (${p.relationship})` : p.fullName,
        );
      } else if (args.inlinePatient?.fullName) {
        patientNames = [args.inlinePatient.fullName];
      }

      const patientCount = Math.max(1, patientNames.length || (args.profileIds?.length ?? 1));
      requireInPerson(args.appointmentType, args.type, shift?.type);
      const baseFee = 200000 * patientCount;
      const voucherPreview = await previewVoucherDiscount(args, baseFee, null, user?.id || null);

      items.push({
        actionType: 'CREATE_APPOINTMENT',
        selectedSlotId: selectedSlot?.id,
        selectedTime: selectedSlot?.startTime,
        toolName: tc.name,
        title: 'Xác nhận đặt lịch khám',
        summary: {
          specialtyName: specialty?.name || `Chuyên khoa #${args.specialtyId}`,
          doctorName: doctor
            ? `${doctor.degree || 'BS'} ${doctor.fullName}`
            : `Bác sĩ #${resolvedDoctorId || '—'}`,
          date: shift?.date || '—',
          time: slotLabel || 'Khung giờ trống đầu tiên trong ca',
          appointmentType: 'OFFLINE',
          patients: patientNames.length ? patientNames : ['Hồ sơ đã chọn'],
          symptoms: args.symptoms || args.reason || null,
          ...voucherPreview,
          estimatedFee: voucherPreview.finalFee,
        },
        args,
      });
    } else if (tc.name === 'cancel_appointment') {
      const appt = args.appointmentId
        ? await Appointment.findOne({ id: Number(args.appointmentId), patientId: Number(user?.id) }).lean()
        : null;
      const doctor = appt?.doctorId
        ? await User.findOne({ id: appt.doctorId }).select('fullName degree').lean()
        : null;

      items.push({
        actionType: 'CANCEL_APPOINTMENT',
        toolName: tc.name,
        title: 'Xác nhận hủy lịch hẹn',
        summary: {
          appointmentId: args.appointmentId,
          appointmentNo: appt?.appointmentNo || `#${args.appointmentId}`,
          doctorName: doctor ? `${doctor.degree || 'BS'} ${doctor.fullName}` : '—',
          date: appt?.appointmentDate || '—',
          time: appt?.appointmentTime || '—',
          reason: args.reason || 'Bệnh nhân yêu cầu hủy qua Trợ lý AI',
        },
        args,
      });
    } else if (tc.name === 'reschedule_appointment') {
      const [appt, newShift] = await Promise.all([
        args.appointmentId
          ? Appointment.findOne({ id: Number(args.appointmentId), patientId: Number(user?.id) }).lean()
          : null,
        args.newShiftId ? DoctorShift.findOne({ id: Number(args.newShiftId) }).lean() : null,
      ]);
      requireInPerson(appt?.type, newShift?.type);
      const matchedSlot =
        newShift && args.newSlotId
          ? (newShift.slots || []).find((s) => s.id === Number(args.newSlotId))
          : null;

      items.push({
        actionType: 'RESCHEDULE_APPOINTMENT',
        toolName: tc.name,
        title: 'Xác nhận đổi lịch hẹn',
        summary: {
          appointmentId: args.appointmentId,
          appointmentNo: appt?.appointmentNo || `#${args.appointmentId}`,
          oldDate: appt?.appointmentDate || '—',
          oldTime: appt?.appointmentTime || '—',
          newDate: newShift?.date || '—',
          newTime: matchedSlot ? `${matchedSlot.startTime} - ${matchedSlot.endTime}` : 'Slot trống trong ca mới',
          reason: args.reason || 'Bệnh nhân đổi lịch qua Trợ lý AI',
        },
        args,
      });
    } else if (tc.name === 'create_patient_profile') {
      items.push({
        actionType: 'CREATE_PATIENT_PROFILE',
        toolName: tc.name,
        title: 'Xác nhận tạo hồ sơ bệnh nhân',
        summary: {
          fullName: args.fullName,
          phoneNumber: args.phoneNumber || '—',
          dob: args.dob || '—',
          gender: args.gender || 'Other',
          relationship: args.relationship || 'Bản thân',
        },
        args,
      });
    } else if (tc.name === 'register_event') {
      const ev = args.eventId ? await Event.findOne({ id: Number(args.eventId) }).lean() : null;
      items.push({
        actionType: 'REGISTER_EVENT',
        toolName: tc.name,
        title: 'Xác nhận đăng ký sự kiện',
        summary: {
          eventId: args.eventId,
          eventTitle: ev?.title || `Sự kiện #${args.eventId}`,
          location: ev?.location || '—',
          startDate: ev?.startDate ? new Date(ev.startDate).toISOString() : null,
        },
        args,
      });
    } else if (tc.name === 'apply_voucher_to_appointment') {
      let apptFilter = null;
      if (args.appointmentId) {
        apptFilter = { id: Number(args.appointmentId), patientId: Number(user?.id) };
      } else if (args.appointmentNo) {
        apptFilter = {
          appointmentNo: String(args.appointmentNo).trim().toUpperCase(),
          patientId: Number(user?.id),
        };
      }
      const appt = apptFilter ? await Appointment.findOne(apptFilter).lean() : null;
      const [doctor, specialty] = await Promise.all([
        appt?.doctorId ? User.findOne({ id: appt.doctorId }).select('fullName degree').lean() : null,
        appt?.specialtyId ? Specialty.findOne({ id: appt.specialtyId }).select('name').lean() : null,
      ]);

      const patientCount = Math.max(
        1,
        Array.isArray(appt?.patients) && appt.patients.length > 0
          ? appt.patients.length
          : Array.isArray(appt?.slotIds) && appt.slotIds.length > 0
            ? appt.slotIds.length
            : 1,
      );
      requireInPerson(appt?.type);
      const originalFee =
        Number.isFinite(Number(appt?.originalAmount)) && Number(appt?.originalAmount) > 0
          ? Number(appt.originalAmount)
          : 200000 * patientCount;

      const voucherPreview = await previewVoucherDiscount(args, originalFee, appt, user?.id || null);

      items.push({
        actionType: 'APPLY_VOUCHER',
        toolName: tc.name,
        title: 'Xác nhận áp dụng ưu đãi',
        summary: {
          appointmentId: appt?.id ?? args.appointmentId ?? null,
          appointmentNo: appt?.appointmentNo || args.appointmentNo || `#${args.appointmentId || '—'}`,
          doctorName: doctor ? `${doctor.degree || 'BS'} ${doctor.fullName}` : '—',
          specialtyName: specialty?.name || '—',
          date: appt?.appointmentDate || '—',
          time: appt?.appointmentTime || '—',
          ...voucherPreview,
        },
        args,
      });
    }
  }

  return {
    type: 'CONFIRM_REQUIRED',
    items,
  };
}

let compiledGraphCache = null;
let compiledSaverRef = null;

export function getCompiledClinicGraph() {
  const checkpointer = getCheckpointer();
  if (compiledGraphCache && compiledSaverRef === checkpointer) {
    return compiledGraphCache;
  }

  const agentNode = async (state, config) => {
    const lastMessage = state.messages.at(-1);
    const { uiCollector, onProgress } = config.configurable;
    if (config.configurable.superseding && lastMessage?._getType() === 'tool') {
      return { messages: [new AIMessage('Đã đóng yêu cầu trước đó.')] };
    }
    if (lastMessage?._getType() === 'tool' && WRITE_TOOL_NAMES.has(lastMessage.name)) {
      const result = JSON.parse(lastMessage.content);
      if (lastMessage.tool_call_id?.startsWith('offer_')) {
        const appt = result.appointment;
        const content = result.ok
          ? (lastMessage.name === 'create_appointment' ? 'Đã ghi nhận lịch khám của bạn.' : 'Đã cập nhật ưu đãi cho lịch hẹn.')
          : result.message || 'Vui lòng kiểm tra lại thông tin lịch hẹn.';
        const clinicRefs = appt ? { appointments: [[appt.id, appt.appointmentNo, appt.appointmentDate]] } : {};
        return { messages: [new AIMessage({ content, additional_kwargs: { clinicRefs } })] };
      }
      if (!result.ok && result.code?.includes('VOUCHER')) return { messages: [new AIMessage(result.message)] };
    }
    if (lastMessage?._getType() === 'human') {
      const reply = await quickReply(lastMessage.content, config);
      if (reply) {
        if (uiCollector.length) onProgress?.('cards', uiCollector);
        return { messages: [reply] };
      }
    }
    const useComplex = Boolean(config?.configurable?.useComplexModel);
    const customLlm = config?.configurable?.llm || null;
    try {
      await enforceAiAgentBudgetAndPolicy();
    } catch (policyErr) {
      const last = state.messages.at(-1);
      if (last?._getType?.() === 'tool') {
        if (config.configurable?.uiCollector?.length) {
          return { messages: [new AIMessage('Vui lòng xem kết quả trong các thẻ bên dưới.')] };
        }
        if (WRITE_TOOL_NAMES.has(last.name)) {
          return {
            messages: [
              new AIMessage(
                'Thao tác đã hoàn tất. Bạn vui lòng kiểm tra lại thông tin lịch hẹn hoặc hồ sơ của mình.',
              ),
            ],
          };
        }
      }
      throw policyErr;
    }

    let model;
    let response;
    try {
      const context = recentMessages(state.messages);
      const tools = toolsForTurn(allClinicTools, context, useComplex);
      model = getBoundClinicModel({ tools, useComplexModel: useComplex, customLlm });
      const systemMsg = new SystemMessage(buildSystemPrompt(config));
      response = await model.invoke([systemMsg, ...context], config);
    } catch (err) {
      // Do not send SDK errors, request URLs or prompt contents to patients.
      const status = Number(err?.status || err?.response?.status || err?.statusCode || 0);
      logger.warn(
        { event: 'AI_AGENT_MODEL_ERROR', provider: model?.provider, model: model?.modelName, status },
        '[AiAgent] Unable to generate a reply',
      );

      // A tool can commit a change before the final model call fails. Finish the
      // turn with its actual result instead of asking the patient to approve twice.
      const last = state.messages.at(-1);
      if (last?._getType?.() === 'tool') {
        if (config.configurable?.uiCollector?.length) {
          return { messages: [new AIMessage('Vui lòng xem kết quả trong các thẻ bên dưới.')] };
        }
        if (WRITE_TOOL_NAMES.has(last.name)) {
          return { messages: [new AIMessage(
            'Trợ lý chưa thể tóm tắt kết quả. Bạn vui lòng kiểm tra lại thông tin trước khi thực hiện thao tác khác.',
          )] };
        }
      }

      throw new ApiError(
        503,
        'Trợ lý AI tạm thời chưa thể trả lời. Vui lòng thử lại sau ít phút.',
        'AI_MODEL_UNAVAILABLE',
      );
    }

    if (config?.configurable?.executionMeta) {
      config.configurable.executionMeta.provider =
        config.configurable.executionMeta.provider || model.provider;
      config.configurable.executionMeta.model =
        config.configurable.executionMeta.model || model.modelName;
    }

    const usage = extractUsageMetadata(response);
    if (config?.configurable?.usageAccumulator) {
      config.configurable.usageAccumulator.inputTokens += usage.inputTokens;
      config.configurable.usageAccumulator.outputTokens += usage.outputTokens;
      config.configurable.usageAccumulator.cachedInputTokens += usage.cachedInputTokens;
    }

    return { messages: [response] };
  };

  const confirmNode = async (state, config) => {
    const lastMsg = state.messages[state.messages.length - 1];
    const toolCalls = Array.isArray(lastMsg?.tool_calls) ? lastMsg.tool_calls : [];
    const user = config?.configurable?.user;

    // Guest attempting a write action -> immediately return REQUIRE_LOGIN without pausing graph
    if (!user || !user.id) {
      if (Array.isArray(config?.configurable?.uiCollector)) {
        config.configurable.uiCollector.push({
          type: 'REQUIRE_LOGIN',
          message: 'Vui lòng đăng nhập tài khoản bệnh nhân để xác nhận thao tác này.',
        });
      }
      return {
        messages: toolCalls.map(
          (tc) =>
            new ToolMessage({
              tool_call_id: tc.id,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                code: 'REQUIRE_LOGIN',
                requiresLogin: true,
                message: 'Người dùng chưa đăng nhập tài khoản bệnh nhân.',
              }),
            }),
        ),
      };
    }

    if (user.userType !== ROLES.PATIENT) {
      return {
        messages: toolCalls.map(
          (tc) =>
            new ToolMessage({
              tool_call_id: tc.id,
              name: tc.name,
              content: JSON.stringify({
                ok: false,
                code: 'FORBIDDEN_ROLE',
                message: 'Thao tác này chỉ dành cho vai trò Bệnh nhân.',
              }),
            }),
        ),
      };
    }

    const writeToolCalls = toolCalls.filter((tc) => WRITE_TOOL_NAMES.has(tc.name));
    // LangGraph rebuilds the preview even when rejecting an old interrupt.
    // Close obsolete calls as failed tool messages so the thread remains usable.
    let confirmPayload;
    let decision;
    try {
      confirmPayload = await buildConfirmCardPayload(writeToolCalls, user);
    } catch (err) {
      if (err.code !== 'IN_PERSON_ONLY' && !(err instanceof ApiError && err.code?.includes('VOUCHER'))) throw err;
      decision = { approved: false, code: err.code, reason: err.message };
    }
    if (confirmPayload) {
      decision = interrupt(confirmPayload);
      // Recompute on resume, but never commit a different offer from the one confirmed.
      const priorItems = config.configurable.previousConfirmation?.items;
      if (decision?.approved && (!priorItems || priorItems.length !== confirmPayload.items.length ||
          confirmPayload.items.some((item, i) => item.toolName !== priorItems[i].toolName ||
            item.selectedSlotId !== priorItems[i].selectedSlotId ||
            item.selectedTime !== priorItems[i].selectedTime ||
            !isDeepStrictEqual(item.args, priorItems[i].args)))) {
        throw new ApiError(409, 'Yêu cầu đã thay đổi, vui lòng kiểm tra lại.', 'STALE_CONFIRMATION');
      }
      if (decision?.approved && priorItems && confirmPayload.items.some(({ summary }, index) => {
        const before = priorItems[index]?.summary;
        if (!summary.appliedVouchers?.length && !before?.appliedVouchers?.length) return false;
        return before?.finalFee !== summary.finalFee ||
          before?.appliedVouchers?.length !== summary.appliedVouchers?.length ||
          summary.appliedVouchers?.some((v, i) => {
            const prev = before?.appliedVouchers?.[i];
            return prev?.code !== v.code || prev.type !== v.type || prev.discountAmount !== v.discountAmount;
          });
      })) {
        decision = { approved: false, code: 'VOUCHER_CHANGED', reason: 'Ưu đãi đã thay đổi. Vui lòng chọn lại để kiểm tra số tiền mới.' };
      }
    }

    if (decision && decision.approved === true) {
      return {};
    }

    return {
      messages: toolCalls.map(
        (tc) =>
          new ToolMessage({
            tool_call_id: tc.id,
            name: tc.name,
            content: JSON.stringify({
              ok: false,
              code: decision?.code || 'USER_CANCELLED',
              message:
                decision?.reason ||
                'Bệnh nhân đã từ chối / hủy xác nhận thao tác. Không thực hiện ghi vào cơ sở dữ liệu.',
            }),
          }),
      ),
    };
  };

  const toolNode = async (state, config) => {
    const lastMsg = state.messages[state.messages.length - 1];
    const toolCalls = Array.isArray(lastMsg?.tool_calls) ? lastMsg.tool_calls : [];
    const results = [];

    let writeIndex = 0;
    for (const tc of toolCalls) {
      const approvedItem = WRITE_TOOL_NAMES.has(tc.name)
        ? config.configurable.previousConfirmation?.items?.[writeIndex++] : null;
      const targetTool = toolMap.get(tc.name);
      if (!targetTool) {
        results.push(
          new ToolMessage({
            tool_call_id: tc.id,
            name: tc.name,
            content: JSON.stringify({
              ok: false,
              code: 'UNKNOWN_TOOL',
              message: `Tool '${tc.name}' không tồn tại.`,
            }),
          }),
        );
        continue;
      }

      try {
        const { uiCollector, onProgress } = config.configurable;
        const before = uiCollector.length;
        // A preview without an explicit slot still showed a concrete time to the patient.
        const args = tc.name === 'create_appointment' && approvedItem?.selectedSlotId
          ? { ...tc.args, slotId: approvedItem.selectedSlotId, appointmentTime: approvedItem.selectedTime }
          : tc.args;
        const output = await targetTool.invoke(args || {}, config);
        if (uiCollector.length > before) onProgress?.('cards', uiCollector);
        results.push(
          new ToolMessage({
            tool_call_id: tc.id,
            name: tc.name,
            content: typeof output === 'string' ? output : JSON.stringify(output),
          }),
        );
      } catch (err) {
        logger.warn(
          { event: 'AI_AGENT_TOOL_ERROR', tool: tc.name, errorType: err?.name },
          '[AiAgent] Tool execution error',
        );
        results.push(
          new ToolMessage({
            tool_call_id: tc.id,
            name: tc.name,
            content: JSON.stringify({
              ok: false,
              code: 'TOOL_EXECUTION_ERROR',
              message: 'Chưa thể xử lý thao tác này. Vui lòng kiểm tra lại thông tin hoặc liên hệ lễ tân.',
            }),
          }),
        );
      }
    }

    return { messages: results };
  };

  const routeAfterAgent = (state) => {
    const lastMsg = state.messages[state.messages.length - 1];
    const toolCalls = Array.isArray(lastMsg?.tool_calls) ? lastMsg.tool_calls : [];
    if (toolCalls.length === 0) {
      return END;
    }
    if (toolCalls.some((tc) => WRITE_TOOL_NAMES.has(tc.name))) {
      return 'confirm';
    }
    return 'tools';
  };

  const routeAfterConfirm = (state) => {
    const lastMsg = state.messages[state.messages.length - 1];
    if (lastMsg && typeof lastMsg._getType === 'function' && lastMsg._getType() === 'tool') {
      return 'agent';
    }
    return 'tools';
  };

  compiledGraphCache = new StateGraph(MessagesAnnotation)
    .addNode('agent', agentNode)
    .addNode('confirm', confirmNode)
    .addNode('tools', toolNode)
    .addEdge(START, 'agent')
    .addConditionalEdges('agent', routeAfterAgent, ['confirm', 'tools', END])
    .addConditionalEdges('confirm', routeAfterConfirm, ['tools', 'agent'])
    .addEdge('tools', 'agent')
    .compile({ checkpointer });

  compiledSaverRef = checkpointer;
  return compiledGraphCache;
}

async function resolveAndAuthorizeThread({
  threadId,
  user,
  guestSessionHash = null,
  initialTitleSeed = '',
}) {
  const numUserId = user?.id ? Number(user.id) : null;

  if (user && user.userType && user.userType !== ROLES.PATIENT) {
    throw new ApiError(
      403,
      'Trợ lý AI đặt khám chỉ dành cho vai trò Bệnh nhân hoặc Khách truy cập.',
      'FORBIDDEN_ROLE',
    );
  }

  const requestedThreadId =
    threadId && typeof threadId === 'string' && threadId.trim() ? threadId.trim() : null;

  if (requestedThreadId) {
    const threadDoc = await AiThread.findOne({
      threadId: requestedThreadId, isArchived: false,
      $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
    });
    if (!threadDoc) {
      throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện', 'THREAD_NOT_FOUND');
    }

    if (threadDoc.userId !== null) {
      if (!numUserId || Number(threadDoc.userId) !== numUserId) {
        throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện', 'THREAD_NOT_FOUND');
      }
      return threadDoc;
    }

    // Guest-owned thread: require matching signed guest session cookie to continue or adopt
    if (!timingSafeHexEqual(threadDoc.guestSessionHash, guestSessionHash)) {
      throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện', 'THREAD_NOT_FOUND');
    }

    if (numUserId) {
      // A second tab may have opened the same guest thread concurrently.
      const claimed = await AiThread.findOneAndUpdate(
        {
          _id: threadDoc._id, isArchived: false, userId: null, guestSessionHash,
          expiresAt: { $gt: new Date() },
        },
        { $set: { userId: numUserId, guestSessionHash: null, expiresAt: null } },
        { returnDocument: 'after' },
      );
      if (claimed) return claimed;
      const owned = await AiThread.findOne({ _id: threadDoc._id, userId: numUserId, isArchived: false });
      if (owned) return owned;
      throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện', 'THREAD_NOT_FOUND');
    }
    threadDoc.expiresAt = new Date(Date.now() + GUEST_THREAD_TTL_MS);
    return threadDoc;
  }

  const newThreadId = `thr_${crypto.randomUUID()}`;
  const title = initialTitleSeed
    ? String(initialTitleSeed).trim().slice(0, 80)
    : 'Cuộc trò chuyện mới';
  return AiThread.create({
    threadId: newThreadId,
    userId: numUserId,
    guestSessionHash: numUserId ? null : guestSessionHash || null,
    expiresAt: numUserId ? null : new Date(Date.now() + GUEST_THREAD_TTL_MS),
    title,
    lastMessagePreview: '',
    messageCount: 0,
    hasPendingInterrupt: false,
    pendingInterrupt: null,
    turns: [],
  });
}

function buildUserSnapshot(user) {
  if (!user || !user.id) return null;
  return {
    id: Number(user.id),
    userType: user.userType,
    email: user.email,
    fullName: user.fullName,
    phoneNumber: user.phoneNumber || null,
    gender: user.gender || null,
  };
}

function sanitizeUserDisplayText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\s*\([^)]*\)/g, (match) => {
      if (
        /\b(?:profileIds?|shiftId|slotId|specialtyId|doctorId|appointmentId|eventId|voucherCodes)\s*=/i.test(
          match,
        )
      ) {
        return '';
      }
      return match;
    })
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function settlePendingConfirmTurns(threadDoc, status) {
  if (!threadDoc || !Array.isArray(threadDoc.turns)) return false;
  let mutated = false;
  for (const turn of threadDoc.turns) {
    if (!Array.isArray(turn.uiPayload)) continue;
    let turnChanged = false;
    const nextPayload = turn.uiPayload.map((card) => {
      if (card && card.type === 'CONFIRM_REQUIRED' && !card.settledStatus) {
        turnChanged = true;
        return { ...card, settledStatus: status };
      }
      return card;
    });
    if (turnChanged) {
      turn.uiPayload = nextPayload;
      mutated = true;
    }
  }
  if (mutated && typeof threadDoc.markModified === 'function') {
    threadDoc.markModified('turns');
  }
  return mutated;
}

/**
 * Main conversational entry point: POST /api/ai-agent/chat
 */
export async function runClinicAgentChat({
  threadId,
  confirmationId,
  message,
  displayMessage = null,
  user = null,
  guestSessionHash = null,
  customLlm = null,
  onProgress = null,
}) {
  const cleanMessage = typeof message === 'string' ? message.trim() : '';
  if (!cleanMessage) {
    throw new ApiError(400, 'Nội dung tin nhắn không được để trống', 'EMPTY_MESSAGE');
  }
  if (cleanMessage.length > 2000) {
    throw new ApiError(400, 'Tin nhắn vượt quá giới hạn 2000 ký tự', 'MESSAGE_TOO_LONG');
  }

  const userDisplayText =
    typeof displayMessage === 'string' && displayMessage.trim()
      ? sanitizeUserDisplayText(displayMessage.trim())
      : sanitizeUserDisplayText(cleanMessage) || cleanMessage;

  const threadDoc = await resolveAndAuthorizeThread({
    threadId,
    user,
    guestSessionHash,
    initialTitleSeed: userDisplayText,
  });

  // Layer 0: Deterministic 115 Emergency Red-Flag Gate BEFORE calling OpenAI
  if (checkEmergencyTrigger(cleanMessage)) {
    const emergency = getEmergencyResponse();
    const now = new Date();
    const emergencyUi = [{ type: 'EMERGENCY_ALERT', actions: emergency.actions }];

    if (threadDoc.hasPendingInterrupt) {
      settlePendingConfirmTurns(threadDoc, 'SUPERSEDED');
      threadDoc.hasPendingInterrupt = false;
      threadDoc.pendingInterrupt = null;
    }

    threadDoc.turns.push(
      { turnId: crypto.randomUUID(), role: 'user', text: userDisplayText, createdAt: now },
      {
        turnId: crypto.randomUUID(),
        role: 'assistant',
        text: emergency.answer,
        uiPayload: emergencyUi,
        urgency: 'emergency',
        createdAt: now,
      },
    );
    if (threadDoc.turns.length > 80) {
      threadDoc.turns = threadDoc.turns.slice(-80);
    }
    threadDoc.messageCount += 2;
    threadDoc.lastMessagePreview = emergency.answer.slice(0, 200);
    await threadDoc.save();

    return {
      threadId: threadDoc.threadId,
      text: emergency.answer,
      urgency: 'emergency',
      uiPayload: emergencyUi,
      interruptState: null,
    };
  }

  if (threadDoc.hasPendingInterrupt) {
    const decision = matchVoiceConfirmDecision(cleanMessage);
    if (decision) {
      return resumeClinicAgent({
        threadId: threadDoc.threadId, confirmationId, approved: decision === 'approve',
        user, customLlm, onProgress, userConfirmText: cleanMessage,
      });
    }
  }

  const graph = getCompiledClinicGraph();
  const uiCollector = [];
  const usageAccumulator = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
  const executionMeta = { provider: null, model: null };
  const useComplexModel = shouldRouteToComplexModel(cleanMessage);

  const graphConfig = {
    configurable: {
      thread_id: threadDoc.threadId,
      user: buildUserSnapshot(user),
      uiCollector,
      usageAccumulator,
      executionMeta,
      useComplexModel,
      llm: customLlm,
      onProgress,
    },
  };

  // If user changed topic while an interrupt was open, close pending tool_calls cleanly first
  if (threadDoc.hasPendingInterrupt) {
    await graph.invoke(
      new Command({
        resume: {
          approved: false,
          reason: 'Bệnh nhân đã thay đổi yêu cầu.',
        },
      }),
      { ...graphConfig, configurable: { ...graphConfig.configurable, superseding: true, onProgress: null } },
    );
    uiCollector.length = 0;
    settlePendingConfirmTurns(threadDoc, 'SUPERSEDED');
    threadDoc.hasPendingInterrupt = false;
    threadDoc.pendingInterrupt = null;
  }

  const result = await graph.invoke(
    { messages: [new HumanMessage(cleanMessage)] },
    graphConfig,
  );

  const interrupts = Array.isArray(result?.__interrupt__) ? result.__interrupt__ : [];
  const interruptPayload = interrupts.length > 0
      ? { ...interrupts[0].value, confirmationId: crypto.randomUUID() } : null;

  let assistantText = '';
  if (interruptPayload) {
    assistantText =
      'Vui lòng kiểm tra kỹ thông tin trên thẻ xác nhận bên dưới và bấm **Xác nhận** để hoàn tất thao tác:';
    uiCollector.push(interruptPayload);
  } else {
    const lastMsg = result.messages[result.messages.length - 1];
    assistantText =
      extractAssistantText(lastMsg) ||
      'Tôi đã xử lý yêu cầu của bạn. Bạn có thể xem chi tiết ở thẻ thông tin bên dưới.';
  }

  logger.info(
    {
      event: 'AI_AGENT_CHAT_TURN',
      threadId: threadDoc.threadId,
      userId: user?.id || null,
      useComplexModel,
      hasInterrupt: Boolean(interruptPayload),
      tokenUsage: usageAccumulator,
    },
    '[AiAgent] Completed chat turn',
  );

  const now = new Date();
  threadDoc.turns.push(
    { turnId: crypto.randomUUID(), role: 'user', text: userDisplayText, createdAt: now },
    {
      turnId: crypto.randomUUID(),
      role: 'assistant',
      text: assistantText,
      uiPayload: sanitizeUiPayloadForStorage(uiCollector),
      urgency: 'normal',
      createdAt: now,
    },
  );
  if (threadDoc.turns.length > 80) {
    threadDoc.turns = threadDoc.turns.slice(-80);
  }
  threadDoc.messageCount += 2;
  threadDoc.lastMessagePreview = assistantText.slice(0, 200);
  threadDoc.hasPendingInterrupt = Boolean(interruptPayload);
  threadDoc.pendingInterrupt = interruptPayload || null;
  threadDoc.tokenUsage.inputTokens += usageAccumulator.inputTokens;
  threadDoc.tokenUsage.outputTokens += usageAccumulator.outputTokens;
  threadDoc.tokenUsage.cachedInputTokens += usageAccumulator.cachedInputTokens;
  await threadDoc.save();

  return {
    threadId: threadDoc.threadId,
    provider: executionMeta.provider,
    model: executionMeta.model,
    text: assistantText,
    urgency: 'normal',
    uiPayload: uiCollector,
    interruptState: interruptPayload,
  };
}

/**
 * Resume paused graph after Human-in-the-Loop Confirm Card: POST /api/ai-agent/resume
 */
export async function resumeClinicAgent({
  threadId,
  confirmationId,
  approved,
  user,
  customLlm = null,
  onProgress = null,
  userConfirmText = null,
}) {
  if (!user || !user.id || user.userType !== ROLES.PATIENT) {
    throw new ApiError(403, 'Chỉ bệnh nhân đã đăng nhập mới có thể xác nhận thao tác.', 'FORBIDDEN_ROLE');
  }
  if (!threadId || typeof threadId !== 'string') {
    throw new ApiError(400, 'Thiếu threadId cần tiếp tục', 'MISSING_THREAD_ID');
  }

  const cleanThreadId = threadId.trim();
  if (!confirmationId) {
    throw new ApiError(409, 'Vui lòng mở lại yêu cầu để xác nhận.', 'STALE_CONFIRMATION');
  }
  const staleCutoff = new Date(Date.now() - RESUME_LOCK_TTL_MS);

  // Atomic single-flight lock prevents duplicate write tool execution on concurrent double-resume
  const threadDoc = await AiThread.findOneAndUpdate(
    {
      threadId: cleanThreadId,
      userId: Number(user.id),
      isArchived: false,
      hasPendingInterrupt: true,
      'pendingInterrupt.confirmationId': confirmationId,
      $or: [{ isResuming: { $ne: true } }, { resumingAt: { $lt: staleCutoff } }],
    },
    {
      $set: { isResuming: true, resumingAt: new Date() },
    },
    { returnDocument: 'after' },
  );

  if (!threadDoc) {
    const existing = await AiThread.findOne({
      threadId: cleanThreadId,
      userId: Number(user.id),
      isArchived: false,
    })
      .select('hasPendingInterrupt isResuming')
      .lean();

    if (!existing) {
      throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện', 'THREAD_NOT_FOUND');
    }
    if (existing.hasPendingInterrupt && !existing.isResuming) {
      throw new ApiError(409, 'Thẻ đã thay đổi. Vui lòng mở lại hội thoại để kiểm tra.', 'STALE_CONFIRMATION');
    }
    if (existing.hasPendingInterrupt && existing.isResuming) {
      throw new ApiError(
        409,
        'Yêu cầu xác nhận đang được xử lý. Vui lòng đợi trong giây lát.',
        'RESUME_IN_PROGRESS',
      );
    }
    throw new ApiError(
      409,
      'Cuộc trò chuyện này hiện không có thao tác nào đang chờ xác nhận.',
      'NO_PENDING_INTERRUPT',
    );
  }

  try {
    // Confirmations saved before the removal of video visits may outlive a deployment.
    if (approved) {
      for (const item of threadDoc.pendingInterrupt?.items || []) {
        if (item.actionType === 'CREATE_APPOINTMENT') {
          requireInPerson(item.args?.appointmentType, item.args?.type, item.summary?.appointmentType);
        }
      }
    }

    const graph = getCompiledClinicGraph();
    const uiCollector = [];
    const usageAccumulator = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 };
    const executionMeta = { provider: null, model: null };

    const graphConfig = {
      configurable: {
        thread_id: threadDoc.threadId,
        previousConfirmation: threadDoc.pendingInterrupt,
        user: buildUserSnapshot(user),
        uiCollector,
        usageAccumulator,
        executionMeta,
        useComplexModel: false,
        llm: customLlm,
        onProgress,
      },
    };

    const result = await graph.invoke(
      new Command({
        resume: { approved: Boolean(approved) },
      }),
      graphConfig,
    );

    const interrupts = Array.isArray(result?.__interrupt__) ? result.__interrupt__ : [];
    const nextInterrupt = interrupts.length > 0
      ? { ...interrupts[0].value, confirmationId: crypto.randomUUID() } : null;

    let assistantText = '';
    if (nextInterrupt) {
      assistantText = 'Vui lòng kiểm tra và xác nhận bước tiếp theo bên dưới:';
      uiCollector.push(nextInterrupt);
    } else {
      const lastMsg = result.messages[result.messages.length - 1];
      assistantText =
        extractAssistantText(lastMsg) ||
        (approved
          ? 'Thao tác đã được thực hiện thành công.'
          : 'Đã hủy thao tác theo yêu cầu của bạn.');
    }

    logger.info(
      {
        event: 'AI_AGENT_RESUME_TURN',
        threadId: threadDoc.threadId,
        userId: user.id,
        approved: Boolean(approved),
        tokenUsage: usageAccumulator,
      },
      '[AiAgent] Resumed interrupted turn',
    );

    settlePendingConfirmTurns(threadDoc, approved ? 'APPROVED' : 'CANCELLED');

    const now = new Date();
    if (userConfirmText) {
      threadDoc.turns.push({
        turnId: crypto.randomUUID(),
        role: 'user',
        text: userConfirmText,
        createdAt: now,
      });
      threadDoc.messageCount += 1;
    }

    threadDoc.turns.push({
      turnId: crypto.randomUUID(),
      role: 'assistant',
      text: assistantText,
      uiPayload: sanitizeUiPayloadForStorage(uiCollector),
      urgency: 'normal',
      createdAt: now,
    });
    if (threadDoc.turns.length > 80) {
      threadDoc.turns = threadDoc.turns.slice(-80);
    }
    threadDoc.messageCount += 1;
    threadDoc.lastMessagePreview = assistantText.slice(0, 200);
    threadDoc.hasPendingInterrupt = Boolean(nextInterrupt);
    threadDoc.pendingInterrupt = nextInterrupt || null;
    threadDoc.isResuming = false;
    threadDoc.resumingAt = null;
    threadDoc.tokenUsage.inputTokens += usageAccumulator.inputTokens;
    threadDoc.tokenUsage.outputTokens += usageAccumulator.outputTokens;
    threadDoc.tokenUsage.cachedInputTokens += usageAccumulator.cachedInputTokens;
    await threadDoc.save();

    return {
      threadId: threadDoc.threadId,
      provider: executionMeta.provider,
      model: executionMeta.model,
      approved: Boolean(approved),
      text: assistantText,
      urgency: 'normal',
      uiPayload: uiCollector,
      interruptState: nextInterrupt,
    };
  } finally {
    await AiThread.updateOne(
      { threadId: cleanThreadId },
      { $set: { isResuming: false, resumingAt: null } },
    ).catch(() => {});
  }
}

export async function listPatientThreads(user) {
  if (!user || !user.id || user.userType !== ROLES.PATIENT) {
    throw new ApiError(403, 'Chỉ bệnh nhân mới có quyền xem lịch sử hội thoại', 'FORBIDDEN_ROLE');
  }

  const threads = await AiThread.find({
    userId: Number(user.id),
    messageCount: { $gt: 0 },
    isArchived: false,
  })
    .select('threadId title lastMessagePreview messageCount hasPendingInterrupt updatedAt createdAt')
    .sort({ updatedAt: -1 })
    .limit(50)
    .lean();

  return threads.map((t) => ({
    threadId: t.threadId,
    title: sanitizeUserDisplayText(t.title) || t.title,
    lastMessagePreview: t.lastMessagePreview,
    messageCount: t.messageCount,
    hasPendingInterrupt: Boolean(t.hasPendingInterrupt),
    updatedAt: t.updatedAt ? new Date(t.updatedAt).toISOString() : null,
    createdAt: t.createdAt ? new Date(t.createdAt).toISOString() : null,
  }));
}

export async function openPatientThread(user, threadId, guestSessionHash) {
  const cleanId = String(threadId || '').trim();
  if (!cleanId) throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện', 'THREAD_NOT_FOUND');
  await resolveAndAuthorizeThread({ user, threadId: cleanId, guestSessionHash });
  return getPatientThreadDetail(user, cleanId);
}

export async function getPatientThreadDetail(user, threadId) {
  if (!user || !user.id || user.userType !== ROLES.PATIENT) {
    throw new ApiError(403, 'Chỉ bệnh nhân mới có quyền xem hội thoại', 'FORBIDDEN_ROLE');
  }

  const thread = await AiThread.findOne({
    threadId: String(threadId || '').trim(),
    userId: Number(user.id),
    isArchived: false,
  }).lean();

  if (!thread) {
    throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện', 'THREAD_NOT_FOUND');
  }

  const rawTurns = Array.isArray(thread.turns) ? thread.turns : [];
  const hasPending = Boolean(thread.hasPendingInterrupt);
  let lastUnsettledConfirmIdx = -1;
  if (hasPending) {
    for (let i = rawTurns.length - 1; i >= 0; i -= 1) {
      const payload = rawTurns[i]?.uiPayload;
      if (
        Array.isArray(payload) &&
        payload.some((c) => c && c.type === 'CONFIRM_REQUIRED' && !c.settledStatus)
      ) {
        lastUnsettledConfirmIdx = i;
        break;
      }
    }
  }

  return {
    threadId: thread.threadId,
    title: sanitizeUserDisplayText(thread.title) || thread.title,
    hasPendingInterrupt: hasPending,
    pendingInterrupt: thread.pendingInterrupt || null,
    turns: rawTurns.map((turn, turnIdx) => {
      const normalizedPayload = Array.isArray(turn.uiPayload)
        ? sanitizeUiPayloadForStorage(turn.uiPayload).map((card) => {
            if (card && card.type === 'CONFIRM_REQUIRED' && !card.settledStatus) {
              if (!hasPending || turnIdx !== lastUnsettledConfirmIdx) {
                return { ...card, settledStatus: 'SUPERSEDED' };
              }
            }
            return card;
          })
        : turn.uiPayload || null;

      return {
        turnId: turn.turnId,
        role: turn.role,
        text: turn.role === 'user' ? sanitizeUserDisplayText(turn.text) || turn.text : turn.text,
        uiPayload: normalizedPayload,
        urgency: turn.urgency || 'normal',
        createdAt: turn.createdAt ? new Date(turn.createdAt).toISOString() : null,
      };
    }),
    updatedAt: thread.updatedAt ? new Date(thread.updatedAt).toISOString() : null,
  };
}

export async function deletePatientThread(user, threadId) {
  if (!user || !user.id || user.userType !== ROLES.PATIENT) {
    throw new ApiError(403, 'Chỉ bệnh nhân mới có quyền xóa hội thoại', 'FORBIDDEN_ROLE');
  }

  const cleanId = String(threadId || '').trim();
  const thread = await AiThread.findOne({
    threadId: cleanId,
    userId: Number(user.id),
    isArchived: false,
  });

  if (!thread) {
    throw new ApiError(404, 'Không tìm thấy cuộc trò chuyện', 'THREAD_NOT_FOUND');
  }

  const removed = await AiThread.deleteOne({
    _id: thread._id, userId: Number(user.id),
    $or: [{ isResuming: { $ne: true } }, { resumingAt: { $lt: new Date(Date.now() - RESUME_LOCK_TTL_MS) } }],
  });
  if (!removed.deletedCount) {
    throw new ApiError(409, 'Hội thoại đang được xử lý, vui lòng thử lại.', 'THREAD_BUSY');
  }
  // The cleanup job retries orphan removal if the checkpoint store is unavailable.
  await deleteThreadCheckpoints(cleanId);

  return { threadId: cleanId, deleted: true };
}
