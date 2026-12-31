const crypto = require('crypto');
const z = require('zod');
const ApiError = require('../utils/ApiError');
const { sendSuccess } = require('../utils/response');
const { ROLES } = require('../constants/enums');
const { configService } = require('../config/config.service');
const { consumeAndBuildMedicalPdfBuffer } = require('../services/ai/pdfReport.service');
const {
  MAX_TTS_TEXT_LENGTH,
  synthesizeFemaleSpeechBuffer,
  transcribeAudioBuffer,
} = require('../services/ai/speech.service');

const GUEST_SESSION_COOKIE = 'ai_guest_sid';
const GUEST_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function signGuestSessionId(rawId) {
  const sig = crypto
    .createHmac('sha256', configService.aiGuestSessionSecret)
    .update(rawId)
    .digest('hex')
    .slice(0, 32);
  return `${rawId}.${sig}`;
}

function extractVerifiedGuestSessionId(req) {
  const rawCookie = req.cookies?.[GUEST_SESSION_COOKIE];
  if (typeof rawCookie !== 'string' || !rawCookie.includes('.')) {
    return null;
  }
  const dotIdx = rawCookie.lastIndexOf('.');
  const rawId = rawCookie.slice(0, dotIdx);
  const providedSig = rawCookie.slice(dotIdx + 1);
  if (!/^gs_[a-f0-9]{48}$/.test(rawId) || !/^[a-f0-9]{32}$/.test(providedSig)) {
    return null;
  }
  const expectedSig = crypto
    .createHmac('sha256', configService.aiGuestSessionSecret)
    .update(rawId)
    .digest('hex')
    .slice(0, 32);
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  return rawId;
}

function hashGuestSessionId(rawId) {
  return crypto.createHash('sha256').update(String(rawId)).digest('hex');
}

function resolveGuestSessionHash(req, res) {
  let sid = extractVerifiedGuestSessionId(req);
  if (!sid && !req.user) {
    sid = `gs_${crypto.randomBytes(24).toString('hex')}`;
    res.cookie(GUEST_SESSION_COOKIE, signGuestSessionId(sid), {
      httpOnly: true,
      secure: configService.isProduction,
      sameSite: 'lax',
      path: '/api/ai-agent',
      maxAge: GUEST_SESSION_TTL_MS,
    });
  }
  return sid ? hashGuestSessionId(sid) : null;
}

let graphModulePromise = null;
function loadClinicGraphModule() {
  if (!graphModulePromise) {
    graphModulePromise = import('../services/ai/clinic.graph.mjs').catch((err) => {
      graphModulePromise = null;
      throw err;
    });
  }
  return graphModulePromise;
}

const chatSchema = z.object({
  confirmationId: z.string().uuid().optional(),
  threadId: z.string().trim().max(120).optional().nullable(),
  message: z.string().trim().min(1, 'Nội dung tin nhắn không được để trống').max(2000),
  displayMessage: z.string().trim().max(2000).optional().nullable(),
});

const resumeSchema = z.object({
  confirmationId: z.string().uuid().optional(),
  threadId: z.string().trim().min(1, 'Thiếu threadId').max(120),
  approved: z.boolean(),
});

const ttsSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Nội dung cần đọc không được để trống')
    .max(MAX_TTS_TEXT_LENGTH, `Nội dung đọc tối đa ${MAX_TTS_TEXT_LENGTH} ký tự`),
});

function getTestCustomLlm(req) {
  if (process.env.NODE_ENV === 'test' && req.app?.locals?.__testAiAgentLlm) {
    return req.app.locals.__testAiAgentLlm;
  }
  return null;
}

function getTestCustomTranscriber(req) {
  if (process.env.NODE_ENV === 'test' && req.app?.locals?.__testAiAgentTranscriber) {
    return req.app.locals.__testAiAgentTranscriber;
  }
  return null;
}

function getTestCustomSynthesizer(req) {
  if (process.env.NODE_ENV === 'test' && req.app?.locals?.__testAiAgentSynthesizer) {
    return req.app.locals.__testAiAgentSynthesizer;
  }
  return null;
}

async function warmClinicGraph() {
  const { getCompiledClinicGraph } = await loadClinicGraphModule();
  getCompiledClinicGraph();
}

async function respondTurn(req, res, run, params, message) {
  res.vary('Accept');
  if (!req.get('accept')?.includes('text/event-stream')) {
    return sendSuccess(res, { message, data: await run(params) });
  }

  // Keep normal HTTP errors until the first preview. Never replay a failed turn.
  function emit(event, payload) {
    if (res.destroyed || res.writableEnded) return;
    if (!res.headersSent) {
      res.set({
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'private, no-cache, no-store, no-transform',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
    }
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  }
  try {
    const data = await run({ ...params, onProgress: emit });
    emit('done', data);
  } catch (err) {
    if (!res.headersSent) throw err;
    emit('failure', null);
  }
  res.end();
}

async function chat(req, res) {
  const parsed = chatSchema.safeParse(req.body || {});
  if (!parsed.success) {
    const firstIssue = parsed.error.issues?.[0];
    throw new ApiError(400, firstIssue?.message || 'Dữ liệu đầu vào không hợp lệ', 'VALIDATION_ERROR');
  }

  const guestSessionHash = resolveGuestSessionHash(req, res);
  const { runClinicAgentChat } = await loadClinicGraphModule();
  return respondTurn(req, res, runClinicAgentChat, {
    confirmationId: parsed.data.confirmationId,
    threadId: parsed.data.threadId || null,
    message: parsed.data.message,
    displayMessage: parsed.data.displayMessage || null,
    user: req.user || null,
    guestSessionHash,
    customLlm: getTestCustomLlm(req),
  }, 'Trợ lý AI phản hồi thành công');
}

async function resume(req, res) {
  const parsed = resumeSchema.safeParse(req.body || {});
  if (!parsed.success) {
    const firstIssue = parsed.error.issues?.[0];
    throw new ApiError(400, firstIssue?.message || 'Dữ liệu xác nhận không hợp lệ', 'VALIDATION_ERROR');
  }

  const { resumeClinicAgent } = await loadClinicGraphModule();
  return respondTurn(req, res, resumeClinicAgent, {
    confirmationId: parsed.data.confirmationId,
    threadId: parsed.data.threadId,
    approved: parsed.data.approved,
    user: req.user,
    customLlm: getTestCustomLlm(req),
  }, parsed.data.approved ? 'Đã xác nhận và thực thi thao tác' : 'Đã hủy thao tác');
}

async function listThreads(req, res) {
  const { listPatientThreads } = await loadClinicGraphModule();
  const data = await listPatientThreads(req.user);
  return sendSuccess(res, {
    message: 'Lấy danh sách cuộc trò chuyện thành công',
    data,
  });
}

async function openThread(req, res) {
  const { openPatientThread } = await loadClinicGraphModule();
  const data = await openPatientThread(req.user, req.params.threadId, resolveGuestSessionHash(req, res));
  return sendSuccess(res, { message: 'Đã mở cuộc trò chuyện', data });
}

async function getThreadDetail(req, res) {
  const { getPatientThreadDetail } = await loadClinicGraphModule();
  const data = await getPatientThreadDetail(req.user, req.params.threadId);
  return sendSuccess(res, {
    message: 'Lấy chi tiết cuộc trò chuyện thành công',
    data,
  });
}

async function deleteThread(req, res) {
  const { deletePatientThread } = await loadClinicGraphModule();
  const data = await deletePatientThread(req.user, req.params.threadId);
  return sendSuccess(res, {
    message: 'Đã xóa cuộc trò chuyện',
    data,
  });
}

async function downloadReportPdf(req, res) {
  const token = String(req.params.token || '').trim();
  if (!token) {
    throw new ApiError(400, 'Thiếu mã tải báo cáo', 'MISSING_REPORT_TOKEN');
  }

  const { buffer, filename } = await consumeAndBuildMedicalPdfBuffer({
    token,
    user: req.user,
    req,
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Content-Length', String(buffer.length));
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  return res.status(200).send(buffer);
}

async function transcribeVoice(req, res) {
  if (req.user && req.user.userType && req.user.userType !== ROLES.PATIENT) {
    throw new ApiError(
      403,
      'Trợ lý giọng nói đặt khám chỉ dành cho vai trò Bệnh nhân hoặc Khách truy cập.',
      'FORBIDDEN_ROLE',
    );
  }

  if (!req.file || !req.file.buffer) {
    throw new ApiError(400, 'Thiếu dữ liệu âm thanh cần nhận diện.', 'MISSING_AUDIO_FILE');
  }

  const data = await transcribeAudioBuffer({
    buffer: req.file.buffer,
    mimeType: req.file.mimetype,
    customTranscriber: getTestCustomTranscriber(req),
  });

  return sendSuccess(res, {
    message: data.text
      ? 'Chuyển giọng nói thành văn bản thành công'
      : 'Chưa nghe rõ lời nói, vui lòng thử nói lại',
    data,
  });
}

async function synthesizeVoice(req, res) {
  if (req.user && req.user.userType && req.user.userType !== ROLES.PATIENT) {
    throw new ApiError(
      403,
      'Trợ lý giọng nói đặt khám chỉ dành cho vai trò Bệnh nhân hoặc Khách truy cập.',
      'FORBIDDEN_ROLE',
    );
  }

  const parsed = ttsSchema.safeParse(req.body || {});
  if (!parsed.success) {
    const firstIssue = parsed.error.issues?.[0];
    throw new ApiError(400, firstIssue?.message || 'Dữ liệu đọc giọng nói không hợp lệ', 'VALIDATION_ERROR');
  }

  const result = await synthesizeFemaleSpeechBuffer({
    text: parsed.data.text,
    customSynthesizer: getTestCustomSynthesizer(req),
  });

  res.setHeader('Content-Type', result.mimeType);
  res.setHeader('Content-Length', String(result.buffer.length));
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('X-TTS-Provider', result.provider);
  res.setHeader('X-TTS-Voice', result.voice);
  return res.status(200).send(result.buffer);
}

module.exports = {
  warmClinicGraph,
  chat,
  resume,
  listThreads,
  getThreadDetail,
  openThread,
  deleteThread,
  downloadReportPdf,
  transcribeVoice,
  synthesizeVoice,
};
