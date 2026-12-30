const crypto = require('crypto');
const mongoose = require('mongoose');
const { configService } = require('../../config/config.service');
const { consumeDailyBudgetWithStatus } = require('../gemini.client');
const ApiError = require('../../utils/ApiError');
const logger = require('../../utils/logger');

const MAX_AUDIO_BYTES = 5 * 1024 * 1024; // 5 MB (~2-3 minutes of compressed voice)
const MIN_AUDIO_BYTES = 100;
const STT_TIMEOUT_MS = 18000;
const TTS_TIMEOUT_MS = 18000;
const MAX_TTS_TEXT_LENGTH = 1200;
const MAX_TTS_CACHE_ITEMS = 25;
const TTS_CACHE_TTL_MS = 10 * 60 * 1000;

const GEMINI_TTS_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts',
  'gemini-2.5-flash-preview-tts',
];
const GEMINI_FEMALE_VOICE = 'Aoede';

const ttsCache = new Map();

const MIME_TO_EXT = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-wav': 'wav',
};

const SILENCE_HALLUCINATIONS = new Set([
  'cảm ơn các bạn đã xem video',
  'cảm ơn các bạn đã theo dõi',
  'hãy đăng ký kênh',
  'đăng ký kênh để ủng hộ',
  'thank you for watching',
  'thanks for watching',
  'subtitles by',
  '[âm thanh trống]',
  '[im lặng]',
  '[không có tiếng nói]',
  '[silence]',
  '[no speech]',
  '...',
  '.',
]);

function normalizeAudioMimeType(rawMime) {
  const base = String(rawMime || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  return base;
}

function isSupportedAudioMime(rawMime) {
  const normalized = normalizeAudioMimeType(rawMime);
  return Object.prototype.hasOwnProperty.call(MIME_TO_EXT, normalized);
}

/**
 * Verify binary file header magic bytes match the declared audio MIME type
 * so arbitrary non-audio payloads cannot be smuggled into upstream speech APIs.
 */
function hasValidAudioMagicBytes(buffer, normalizedMime) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  switch (normalizedMime) {
    case 'audio/webm':
      // EBML / Matroska header: 1A 45 DF A3
      return buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3;
    case 'audio/ogg':
      return buffer.subarray(0, 4).toString('ascii') === 'OggS';
    case 'audio/wav':
    case 'audio/wave':
    case 'audio/x-wav':
      return (
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WAVE'
      );
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/x-m4a':
      return buffer.subarray(4, 8).toString('ascii') === 'ftyp';
    case 'audio/mpeg':
    case 'audio/mp3':
      return (
        buffer.subarray(0, 3).toString('ascii') === 'ID3' ||
        (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)
      );
    default:
      return false;
  }
}

async function enforceAiSpeechBudgetAndPolicy() {
  if (!configService.aiProcessingEnabled) {
    throw new ApiError(
      503,
      'Tính năng giọng nói AI hiện đang tạm dừng bảo trì. Vui lòng thử lại sau.',
      'AI_DISABLED',
    );
  }
  if (process.env.NODE_ENV === 'test' && mongoose.connection.readyState !== 1) {
    return;
  }
  const budget = await consumeDailyBudgetWithStatus('ai_speech', configService.aiSpeechDailyBudget);
  if (!budget.allowed) {
    throw new ApiError(
      429,
      'Tính năng giọng nói AI đã đạt giới hạn sử dụng hôm nay. Vui lòng thử lại vào ngày mai.',
      'AI_DAILY_BUDGET_EXCEEDED',
    );
  }
}

function buildClinicContextPrompt() {
  const clinicName = configService.clinicName || 'Nano Clinic';
  return [
    `Ngữ cảnh: Bệnh nhân nói tiếng Việt với Trợ lý Y tế AI của ${clinicName}.`,
    'Các từ khóa thường gặp: đặt lịch khám, hủy lịch, đổi lịch, bác sĩ, chuyên khoa Nội tổng quát, Ngoại khoa, Tai Mũi Họng, Da liễu, Cơ xương khớp, Nhi khoa, Tim mạch, Mắt, Răng Hàm Mặt, triệu chứng đau đầu, đau bụng, đau khớp, ho, sốt, chóng mặt, huyết áp, hồ sơ bệnh nhân, mã giảm giá, voucher, vé dịch vụ, xuất báo cáo PDF, xác nhận, đồng ý.',
  ].join(' ');
}

function sanitizeTranscript(rawText) {
  if (typeof rawText !== 'string') return '';
  let text = rawText.trim();
  // Remove accidental markdown code fences or surrounding quotes returned by multimodal LLMs
  text = text.replace(/^```(?:text|txt)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('“') && text.endsWith('”'))) {
    text = text.slice(1, -1).trim();
  }
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';

  const lowered = text.toLowerCase().replace(/[.!?…]+$/g, '').trim();
  if (!lowered || SILENCE_HALLUCINATIONS.has(lowered)) {
    return '';
  }
  if (/^\[(silence|no speech|im lặng|không có giọng nói|âm thanh trống|tiếng ồn)\]$/i.test(text)) {
    return '';
  }
  return text.slice(0, 2000);
}

async function fetchWithTimeout(url, options, timeoutMs = STT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new ApiError(504, 'Quá thời gian xử lý giọng nói. Vui lòng thử nói ngắn gọn hơn.', 'STT_TIMEOUT');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function transcribeWithOpenAI({ buffer, mimeType, apiKey }) {
  const ext = MIME_TO_EXT[mimeType] || 'webm';
  const candidateModels = ['gpt-4o-mini-transcribe', 'whisper-1'];
  let lastError = null;

  for (const model of candidateModels) {
    const form = new FormData();
    const audioBlob = new Blob([buffer], { type: mimeType });
    form.append('file', audioBlob, `voice.${ext}`);
    form.append('model', model);
    form.append('language', 'vi');
    form.append('prompt', buildClinicContextPrompt());

    const res = await fetchWithTimeout('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      body: form,
    });

    if (res.ok) {
      const payload = await res.json().catch(() => ({}));
      return {
        text: sanitizeTranscript(payload?.text || ''),
        provider: 'openai',
        model,
      };
    }

    const errBody = await res.text().catch(() => '');
    lastError = new ApiError(
      res.status === 429 ? 429 : 502,
      res.status === 429
        ? 'Hệ thống nhận diện giọng nói đang bận. Vui lòng thử lại sau ít giây.'
        : 'Không thể chuyển giọng nói thành văn bản lúc này. Vui lòng thử lại.',
      res.status === 429 ? 'STT_RATE_LIMITED' : 'STT_PROVIDER_ERROR',
    );

    const retryable = [400, 404, 429, 500, 502, 503].includes(res.status);
    logger.warn(
      {
        event: 'AI_VOICE_OPENAI_FAILOVER',
        failedModel: model,
        status: res.status,
        retryable,
        err: errBody.slice(0, 160),
      },
      '[AiVoice] OpenAI transcription attempt failed',
    );
    if (!retryable) {
      throw lastError;
    }
  }

  throw lastError || new ApiError(502, 'Không thể nhận diện giọng nói.', 'STT_PROVIDER_ERROR');
}

async function transcribeWithGemini({ buffer, mimeType, apiKey }) {
  const configured = Array.isArray(configService.geminiModels) && configService.geminiModels.length > 0
    ? [...configService.geminiModels]
    : ['gemini-3.5-flash-lite', 'gemini-3.5-flash'];
  if (!configured.includes('gemini-2.5-flash')) {
    configured.push('gemini-2.5-flash');
  }

  // Gemini accepts audio/mp4 for m4a variants
  const geminiMime = mimeType === 'audio/x-m4a' || mimeType === 'audio/m4a' ? 'audio/mp4' : mimeType;
  const base64Audio = buffer.toString('base64');
  const instruction = [
    'Bạn là bộ chuyển giọng nói tiếng Việt thành văn bản (Speech-to-Text) cực kỳ chính xác.',
    buildClinicContextPrompt(),
    'YÊU CẦU BẮT BUỘC:',
    '- Chỉ trả về ĐÚNG nội dung văn bản người dùng đã nói bằng tiếng Việt có dấu, có dấu câu tự nhiên.',
    '- Giữ chính xác tên bác sĩ, tên chuyên khoa, ngày giờ, số điện thoại và mã voucher nếu có.',
    '- KHÔNG tự trả lời câu hỏi, KHÔNG thêm lời bình, KHÔNG thêm tiêu đề hay markdown.',
    '- Nếu đoạn âm thanh chỉ có tiếng ồn hoặc im lặng không có lời nói rõ ràng, chỉ trả về chuỗi rỗng.',
  ].join('\n');

  let lastError = null;
  for (const model of configured) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent`;

    const res = await fetchWithTimeout(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: geminiMime,
                  data: base64Audio,
                },
              },
              {
                text: instruction,
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 512,
        },
      }),
    });

    if (res.ok) {
      const payload = await res.json().catch(() => ({}));
      const parts = payload?.candidates?.[0]?.content?.parts;
      const rawText = Array.isArray(parts)
        ? parts
            .map((p) => (typeof p?.text === 'string' ? p.text : ''))
            .join(' ')
            .trim()
        : '';

      return {
        text: sanitizeTranscript(rawText),
        provider: 'gemini',
        model,
      };
    }

    const errBody = await res.text().catch(() => '');
    lastError = new ApiError(
      res.status === 429 ? 429 : 502,
      res.status === 429
        ? 'Hệ thống nhận diện giọng nói đang bận. Vui lòng thử lại sau ít giây.'
        : 'Không thể chuyển giọng nói thành văn bản lúc này. Vui lòng thử lại.',
      res.status === 429 ? 'STT_RATE_LIMITED' : 'STT_PROVIDER_ERROR',
    );

    const retryable = [404, 429, 500, 502, 503].includes(res.status);
    logger.warn(
      {
        event: 'AI_VOICE_GEMINI_FAILOVER',
        failedModel: model,
        status: res.status,
        retryable,
        err: errBody.slice(0, 160),
      },
      '[AiVoice] Gemini transcription attempt failed',
    );
    if (!retryable) {
      throw lastError;
    }
  }

  throw lastError || new ApiError(502, 'Không thể nhận diện giọng nói.', 'STT_PROVIDER_ERROR');
}

/**
 * Transcribe an in-memory audio buffer into clean Vietnamese text.
 * Never persists raw audio or logs patient spoken text.
 */
async function transcribeAudioBuffer({ buffer, mimeType, customTranscriber = null }) {
  const startedAt = Date.now();

  if (!Buffer.isBuffer(buffer) || buffer.length < MIN_AUDIO_BYTES) {
    throw new ApiError(
      400,
      'Đoạn ghi âm quá ngắn hoặc không có dữ liệu. Bạn vui lòng nhấn giữ hoặc nói rõ hơn rồi thử lại.',
      'AUDIO_TOO_SHORT',
    );
  }

  if (buffer.length > MAX_AUDIO_BYTES) {
    throw new ApiError(
      413,
      'Đoạn ghi âm vượt quá giới hạn 5 MB. Vui lòng nói ngắn gọn trong dưới 60 giây.',
      'AUDIO_TOO_LARGE',
    );
  }

  const normalizedMime = normalizeAudioMimeType(mimeType);
  if (!isSupportedAudioMime(normalizedMime)) {
    throw new ApiError(
      400,
      'Định dạng âm thanh không được hỗ trợ. Vui lòng ghi âm bằng micro trình duyệt.',
      'UNSUPPORTED_AUDIO_TYPE',
    );
  }

  if (!hasValidAudioMagicBytes(buffer, normalizedMime)) {
    throw new ApiError(
      400,
      'Dữ liệu tệp âm thanh không hợp lệ hoặc không khớp định dạng khai báo.',
      'INVALID_AUDIO_SIGNATURE',
    );
  }

  await enforceAiSpeechBudgetAndPolicy();

  let result;
  if (typeof customTranscriber === 'function') {
    const custom = await customTranscriber({ buffer, mimeType: normalizedMime });
    result = {
      text: sanitizeTranscript(typeof custom === 'string' ? custom : custom?.text || ''),
      provider: (typeof custom === 'object' && custom?.provider) || 'mock',
      model: (typeof custom === 'object' && custom?.model) || 'mock-stt',
    };
  } else if (configService.openaiApiKey) {
    result = await transcribeWithOpenAI({
      buffer,
      mimeType: normalizedMime,
      apiKey: configService.openaiApiKey,
    });
  } else if (configService.geminiApiKey) {
    result = await transcribeWithGemini({
      buffer,
      mimeType: normalizedMime,
      apiKey: configService.geminiApiKey,
    });
  } else {
    throw new ApiError(
      503,
      'Máy chủ chưa cấu hình OPENAI_API_KEY hoặc GEMINI_API_KEY để nhận diện giọng nói dự phòng.',
      'AI_API_KEY_MISSING',
    );
  }

  const durationMs = Date.now() - startedAt;
  logger.info(
    {
      event: 'AI_VOICE_TRANSCRIBED',
      provider: result.provider,
      model: result.model,
      mimeType: normalizedMime,
      sizeBytes: buffer.length,
      durationMs,
      hasText: Boolean(result.text),
    },
    '[AiVoice] Audio transcribed',
  );

  return {
    text: result.text,
    provider: result.provider,
    model: result.model,
    durationMs,
  };
}

/**
 * Wraps raw signed 16-bit little-endian mono PCM bytes (e.g. Gemini audio/L16;rate=24000)
 * into a standard RIFF WAVE buffer playable across all browsers (Chrome, Edge, Safari, Firefox).
 */
function wrapPcm16AsWav(pcmBuffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
  const safeRate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 24000;
  const byteRate = (safeRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM fmt chunk size
  header.writeUInt16LE(1, 20); // PCM format = 1
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(safeRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

function normalizeTtsAudioOutput(buffer, rawMime) {
  const mime = String(rawMime || '').toLowerCase();
  if (mime.includes('l16') || mime.includes('pcm')) {
    const rateMatch = /rate=(\d+)/i.exec(mime);
    const rate = rateMatch ? Number(rateMatch[1]) : 24000;
    return {
      buffer: wrapPcm16AsWav(buffer, rate),
      mimeType: 'audio/wav',
    };
  }
  if (mime.includes('mpeg') || mime.includes('mp3')) {
    return { buffer, mimeType: 'audio/mpeg' };
  }
  if (mime.includes('ogg')) {
    return { buffer, mimeType: 'audio/ogg' };
  }
  return { buffer, mimeType: 'audio/wav' };
}

function readCachedTts(cacheKey) {
  const entry = ttsCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    ttsCache.delete(cacheKey);
    return null;
  }
  // Refresh LRU recency
  ttsCache.delete(cacheKey);
  ttsCache.set(cacheKey, entry);
  return entry.value;
}

function writeCachedTts(cacheKey, value) {
  if (ttsCache.size >= MAX_TTS_CACHE_ITEMS) {
    const oldestKey = ttsCache.keys().next().value;
    if (oldestKey) ttsCache.delete(oldestKey);
  }
  ttsCache.set(cacheKey, {
    value,
    expiresAt: Date.now() + TTS_CACHE_TTL_MS,
  });
}

async function synthesizeWithOpenAI({ text, apiKey }) {
  const candidates = [
    { model: 'gpt-4o-mini-tts', voice: 'coral' },
    { model: 'tts-1', voice: 'nova' },
  ];
  let lastError = null;

  for (const { model, voice } of candidates) {
    const res = await fetchWithTimeout(
      'https://api.openai.com/v1/audio/speech',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          voice,
          input: text,
          response_format: 'mp3',
          speed: 0.96,
        }),
      },
      TTS_TIMEOUT_MS,
    );

    if (res.ok) {
      const arrayBuf = await res.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      if (buffer.length > 0) {
        return {
          buffer,
          mimeType: 'audio/mpeg',
          provider: 'openai',
          model,
          voice,
        };
      }
    }

    const errBody = await res.text().catch(() => '');
    lastError = new ApiError(
      res.status === 429 ? 429 : 502,
      res.status === 429
        ? 'Hệ thống đọc giọng nói đang bận. Vui lòng thử lại sau ít giây.'
        : 'Không thể tạo giọng đọc lúc này.',
      res.status === 429 ? 'TTS_RATE_LIMITED' : 'TTS_PROVIDER_ERROR',
    );
    const retryable = [400, 404, 429, 500, 502, 503].includes(res.status);
    logger.warn(
      {
        event: 'AI_TTS_OPENAI_FAILOVER',
        failedModel: model,
        status: res.status,
        retryable,
        err: errBody.slice(0, 160),
      },
      '[AiVoice] OpenAI TTS attempt failed',
    );
    if (!retryable) {
      throw lastError;
    }
  }

  throw lastError || new ApiError(502, 'Không thể tạo giọng đọc.', 'TTS_PROVIDER_ERROR');
}

async function synthesizeWithGemini({ text, apiKey }) {
  let lastError = null;

  for (const model of GEMINI_TTS_MODELS) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model,
    )}:generateContent`;

    const res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text }] }],
          generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: GEMINI_FEMALE_VOICE },
              },
            },
          },
        }),
      },
      TTS_TIMEOUT_MS,
    );

    if (res.ok) {
      const payload = await res.json().catch(() => ({}));
      const parts = payload?.candidates?.[0]?.content?.parts || [];
      const audioPart = parts.find((p) => p?.inlineData?.data);
      if (audioPart?.inlineData?.data) {
        const rawBuffer = Buffer.from(audioPart.inlineData.data, 'base64');
        const normalized = normalizeTtsAudioOutput(rawBuffer, audioPart.inlineData.mimeType);
        return {
          buffer: normalized.buffer,
          mimeType: normalized.mimeType,
          provider: 'gemini',
          model,
          voice: GEMINI_FEMALE_VOICE,
        };
      }
    }

    const errBody = await res.text().catch(() => '');
    lastError = new ApiError(
      res.status === 429 ? 429 : 502,
      res.status === 429
        ? 'Hệ thống đọc giọng nói đang bận. Vui lòng thử lại sau ít giây.'
        : 'Không thể tạo giọng đọc lúc này.',
      res.status === 429 ? 'TTS_RATE_LIMITED' : 'TTS_PROVIDER_ERROR',
    );
    const retryable = [404, 429, 500, 502, 503].includes(res.status);
    logger.warn(
      {
        event: 'AI_TTS_GEMINI_FAILOVER',
        failedModel: model,
        status: res.status,
        retryable,
        err: errBody.slice(0, 160),
      },
      '[AiVoice] Gemini TTS attempt failed',
    );
    if (!retryable) {
      throw lastError;
    }
  }

  throw lastError || new ApiError(502, 'Không thể tạo giọng đọc.', 'TTS_PROVIDER_ERROR');
}

/**
 * Synthesize clean Vietnamese text into a natural female neural voice audio buffer.
 * Uses OpenAI TTS (coral/nova) or Gemini TTS (Aoede female voice) with automatic model failover
 * and short in-memory caching for repeated UI announcements.
 */
async function synthesizeFemaleSpeechBuffer({ text, customSynthesizer = null }) {
  const startedAt = Date.now();
  const cleanText = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanText) {
    throw new ApiError(400, 'Nội dung cần đọc không được để trống.', 'EMPTY_TTS_TEXT');
  }

  const cappedText = cleanText.slice(0, MAX_TTS_TEXT_LENGTH);
  const cacheKey = crypto.createHash('sha256').update(`female:${cappedText}`).digest('hex');

  if (typeof customSynthesizer !== 'function') {
    const cached = readCachedTts(cacheKey);
    if (cached) {
      return { ...cached, cached: true, durationMs: Date.now() - startedAt };
    }
  }

  await enforceAiSpeechBudgetAndPolicy();

  let result;
  if (typeof customSynthesizer === 'function') {
    const custom = await customSynthesizer({ text: cappedText });
    const normalized = normalizeTtsAudioOutput(custom.buffer, custom.mimeType || 'audio/wav');
    result = {
      buffer: normalized.buffer,
      mimeType: normalized.mimeType,
      provider: custom.provider || 'mock',
      model: custom.model || 'mock-tts',
      voice: custom.voice || GEMINI_FEMALE_VOICE,
    };
  } else if (configService.openaiApiKey) {
    result = await synthesizeWithOpenAI({
      text: cappedText,
      apiKey: configService.openaiApiKey,
    });
  } else if (configService.geminiApiKey) {
    result = await synthesizeWithGemini({
      text: cappedText,
      apiKey: configService.geminiApiKey,
    });
  } else {
    throw new ApiError(
      503,
      'Máy chủ chưa cấu hình OPENAI_API_KEY hoặc GEMINI_API_KEY để tạo giọng đọc nữ.',
      'AI_API_KEY_MISSING',
    );
  }

  if (typeof customSynthesizer !== 'function') {
    writeCachedTts(cacheKey, result);
  }

  const durationMs = Date.now() - startedAt;
  logger.info(
    {
      event: 'AI_VOICE_SYNTHESIZED',
      provider: result.provider,
      model: result.model,
      voice: result.voice,
      mimeType: result.mimeType,
      sizeBytes: result.buffer.length,
      textLength: cappedText.length,
      durationMs,
    },
    '[AiVoice] Female speech synthesized',
  );

  return {
    ...result,
    cached: false,
    durationMs,
  };
}

module.exports = {
  MAX_AUDIO_BYTES,
  MIN_AUDIO_BYTES,
  MAX_TTS_TEXT_LENGTH,
  normalizeAudioMimeType,
  isSupportedAudioMime,
  hasValidAudioMagicBytes,
  sanitizeTranscript,
  transcribeAudioBuffer,
  wrapPcm16AsWav,
  normalizeTtsAudioOutput,
  synthesizeFemaleSpeechBuffer,
};
