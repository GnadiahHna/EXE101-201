import type { AiConfirmItem, AiUiCard } from '../api/aiAgent';

export type LocalVoiceCommand =
  | { type: 'STOP_VOICE' }
  | { type: 'STOP_SPEAKING' }
  | { type: 'CONFIRM_PENDING'; approved: boolean }
  | { type: 'NEW_CHAT' }
  | { type: 'SET_THEME'; mode: 'dark' | 'light' }
  | { type: 'NAVIGATE'; path: string; label: string }
  | { type: 'DOWNLOAD_LATEST_PDF' };

function normalizeCommandText(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[.!?…,"'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const CONFIRM_EXACT =
  /^(xac nhan|dong y|ok|oke|okay|yes|chot|dat di|dat luon|duoc roi|vang|u|da dong y|da xac nhan)$/;
const CONFIRM_PHRASE = /\b(xac nhan|dong y|chot lich|dat luon|dat di|xac nhan giup)\b/;
const REJECT_EXACT =
  /^(huy|huy bo|khong|thoi|cancel|no|tu choi|dung dat|khong dat nua|khong dong y)$/;
const REJECT_PHRASE =
  /\b(huy bo|huy di|khong dat nua|khong dong y|thoi khong|dung dat|tu choi|thoi huy)\b/;
const NEGATION_WORD = /\b(khong|dung|chua|huy|thoi|cancel|no)\b/;

/**
 * Matches instant client-side voice commands (navigation, dark mode, confirm/cancel pending card,
 * stop mic/speaker, download latest PDF, new chat). Returns null for regular AI clinic queries.
 */
export function parseLocalVoiceCommand(
  rawText: string,
  context: { hasPendingConfirm: boolean; hasLatestPdf: boolean },
): LocalVoiceCommand | null {
  const clean = normalizeCommandText(rawText);
  if (!clean || clean.length > 64) {
    return null;
  }

  // Stop voice / hands-free mode
  if (
    /^(dung lai|tat micro|tat mic|dung ghi am|tat giong noi|dung tro ly giong noi|tat tro ly giong noi|dung noi)$/.test(
      clean,
    )
  ) {
    return { type: 'STOP_VOICE' };
  }

  // Stop TTS speaker only
  if (/^(im lang|ngung doc|dung doc|tat loa)$/.test(clean)) {
    return { type: 'STOP_SPEAKING' };
  }

  // Confirm / Cancel active CONFIRM_REQUIRED card by voice
  if (context.hasPendingConfirm && clean.length <= 52) {
    if (REJECT_EXACT.test(clean) || REJECT_PHRASE.test(clean)) {
      return { type: 'CONFIRM_PENDING', approved: false };
    }
    if (!NEGATION_WORD.test(clean) && (CONFIRM_EXACT.test(clean) || CONFIRM_PHRASE.test(clean))) {
      return { type: 'CONFIRM_PENDING', approved: true };
    }
  }

  // Start new conversation
  if (
    /^(cuoc tro chuyen moi|tao cuoc tro chuyen moi|hoi thoai moi|doan chat moi|chat moi|bat dau lai)$/.test(
      clean,
    )
  ) {
    return { type: 'NEW_CHAT' };
  }

  // Theme switching
  if (/^(bat che do toi|che do toi|giao dien toi|chuyen sang che do toi|mo che do toi)$/.test(clean)) {
    return { type: 'SET_THEME', mode: 'dark' };
  }
  if (/^(tat che do toi|bat che do sang|che do sang|giao dien sang|chuyen sang che do sang)$/.test(clean)) {
    return { type: 'SET_THEME', mode: 'light' };
  }

  // Navigation shortcuts
  if (/^(ve trang chu|mo trang chu|quay ve trang chu|ra trang chu)$/.test(clean)) {
    return { type: 'NAVIGATE', path: '/', label: 'Trang chủ' };
  }
  if (/^(mo cai dat|cai dat tai khoan|vao cai dat tai khoan|mo tai khoan)$/.test(clean)) {
    return { type: 'NAVIGATE', path: '/patient/account', label: 'Cài đặt tài khoản' };
  }
  if (/^(mo trang danh gia|gui danh gia phong kham|viet danh gia)$/.test(clean)) {
    return { type: 'NAVIGATE', path: '/patient/feedback-center', label: 'Đánh giá phòng khám' };
  }

  // Instant download of the most recently issued PDF report card
  if (
    context.hasLatestPdf &&
    /^(tai pdf|tai bao cao|tai bao cao pdf|tai file pdf|tai benh an|tai xuong)$/.test(clean)
  ) {
    return { type: 'DOWNLOAD_LATEST_PDF' };
  }

  return null;
}

/**
 * Converts assistant Markdown text into clean, natural Vietnamese spoken prose for SpeechSynthesis.
 */
export function cleanTextForSpeech(markdown: string): string {
  if (!markdown || typeof markdown !== 'string') return '';

  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[*_~>|]/g, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
    .replace(/\bPGS\.?\s*TS\.?/gi, 'Phó giáo sư tiến sĩ ')
    .replace(/\bTS\.?\s*BS\.?/gi, 'Tiến sĩ bác sĩ ')
    .replace(/\bThS\.?\s*BS\.?/gi, 'Thạc sĩ bác sĩ ')
    .replace(/\bBS\.?\s+/g, 'Bác sĩ ')
    .replace(/(\d)\s*(?:VNĐ|VND|đ)(?=\s|[.,!?):;]|$)/gi, '$1 đồng')
    .replace(/\bVND\b|VNĐ/gi, 'đồng')
    .replace(/\b1900\s*6868\b/g, '1 9 0 0, 6 8 6 8')
    .replace(/\n+/g, '. ')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatMoneySpoken(amount: unknown): string {
  const num = Number(amount);
  if (!Number.isFinite(num) || num <= 0) return '';
  return `${Math.round(num).toLocaleString('vi-VN')} đồng`;
}

function summarizeConfirmItemForSpeech(item: AiConfirmItem): string {
  const s = item.summary || {};

  if (item.actionType === 'CREATE_APPOINTMENT') {
    const spec = s.specialtyName ? `chuyên khoa ${String(s.specialtyName)}` : '';
    const doc = s.doctorName ? `với ${String(s.doctorName)}` : '';
    const time = s.time ? `lúc ${String(s.time)}` : '';
    const date = s.date ? `ngày ${String(s.date)}` : '';
    const fee = formatMoneySpoken(s.finalFee ?? s.estimatedFee);
    return [
      'Vui lòng xác nhận đặt lịch khám',
      spec,
      doc,
      time,
      date,
      fee ? `chi phí dự kiến ${fee}` : '',
    ]
      .filter(Boolean)
      .join(', ');
  }

  if (item.actionType === 'CANCEL_APPOINTMENT') {
    const apptNo = s.appointmentNo ? `mã ${String(s.appointmentNo)}` : '';
    const date = s.date ? `ngày ${String(s.date)}` : '';
    const time = s.time ? `lúc ${String(s.time)}` : '';
    return ['Vui lòng xác nhận hủy lịch hẹn', apptNo, time, date].filter(Boolean).join(', ');
  }

  if (item.actionType === 'RESCHEDULE_APPOINTMENT') {
    const newDate = s.newDate ? `ngày ${String(s.newDate)}` : '';
    const newTime = s.newTime ? `lúc ${String(s.newTime)}` : '';
    return ['Vui lòng xác nhận đổi lịch hẹn sang', newTime, newDate].filter(Boolean).join(', ');
  }

  if (item.actionType === 'CREATE_PATIENT_PROFILE') {
    const name = s.fullName ? `cho ${String(s.fullName)}` : '';
    return `Vui lòng xác nhận tạo hồ sơ bệnh nhân mới ${name}`.trim();
  }

  if (item.actionType === 'REGISTER_EVENT') {
    const title = s.eventTitle ? String(s.eventTitle) : 'sự kiện phòng khám';
    return `Vui lòng xác nhận đăng ký tham gia ${title}`;
  }

  if (item.actionType === 'APPLY_VOUCHER') {
    const code = s.voucherCode ? `mã ${String(s.voucherCode)}` : 'mã ưu đãi';
    const fee = formatMoneySpoken(s.finalFee);
    return `Vui lòng xác nhận áp dụng ${code}${fee ? `, chi phí sau giảm còn ${fee}` : ''}`;
  }

  return item.title || 'Vui lòng xác nhận thao tác trên màn hình';
}

/**
 * Builds a warm, elderly-friendly spoken confirmation prompt when CONFIRM_REQUIRED is present.
 */
export function buildConfirmSpeechSummary(cards?: AiUiCard[]): string | null {
  if (!Array.isArray(cards) || cards.length === 0) return null;
  const confirmCard = cards.find(
    (c): c is Extract<AiUiCard, { type: 'CONFIRM_REQUIRED' }> =>
      c.type === 'CONFIRM_REQUIRED' && !c.settledStatus,
  );
  if (!confirmCard || !confirmCard.items.length) return null;

  const summaryText = confirmCard.items.map(summarizeConfirmItemForSpeech).join('. ');
  return cleanTextForSpeech(
    `${summaryText}. Bạn hãy nói Xác nhận để thực hiện, hoặc nói Hủy nếu muốn thay đổi.`,
  );
}

/**
 * Splits cleaned Vietnamese text into pipelined chunks for fast first-audio playback:
 * - Chunk 0 is kept concise (~120 chars / first sentence) so neural TTS starts speaking fast.
 * - Remaining chunks group 2-3 sentences (~260 chars) to minimize round-trips and keep flow natural.
 */
export function splitIntoNeuralTtsChunks(
  cleanedText: string,
  options?: { firstChunkMax?: number; nextChunkMax?: number; maxTotalChars?: number },
): string[] {
  const firstMax = options?.firstChunkMax ?? 130;
  const nextMax = options?.nextChunkMax ?? 260;
  const maxTotal = options?.maxTotalChars ?? 1180;

  const trimmed = String(cleanedText || '').trim();
  if (!trimmed) return [];

  let capped = trimmed;
  if (capped.length > maxTotal) {
    const slice = capped.slice(0, maxTotal);
    const lastBreak = Math.max(slice.lastIndexOf('. '), slice.lastIndexOf('! '), slice.lastIndexOf('? '));
    capped = lastBreak > maxTotal * 0.5 ? slice.slice(0, lastBreak + 1).trim() : slice.trim();
  }

  if (capped.length <= firstMax) {
    return [capped];
  }

  // Split by sentence boundaries first
  const rawSentences = capped
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  // Break any very long individual sentence along comma / semicolon / colon boundaries
  const segments: string[] = [];
  for (const sentence of rawSentences) {
    const targetLimit = segments.length === 0 ? firstMax : nextMax;
    if (sentence.length <= targetLimit) {
      segments.push(sentence);
      continue;
    }

    const clauses = sentence
      .split(/(?<=[,;:])\s+/)
      .map((c) => c.trim())
      .filter(Boolean);

    let buf = '';
    for (const clause of clauses) {
      const limit = segments.length === 0 && !buf ? firstMax : nextMax;
      if (clause.length > limit) {
        if (buf) {
          segments.push(buf);
          buf = '';
        }
        const words = clause.split(/\s+/);
        let part = '';
        for (const w of words) {
          const wLimit = segments.length === 0 ? firstMax : nextMax;
          if ((part ? `${part} ${w}` : w).length > wLimit) {
            if (part) segments.push(part);
            part = w;
          } else {
            part = part ? `${part} ${w}` : w;
          }
        }
        if (part) segments.push(part);
        continue;
      }

      const candidate = buf ? `${buf} ${clause}` : clause;
      if (candidate.length > limit) {
        if (buf) segments.push(buf);
        buf = clause;
      } else {
        buf = candidate;
      }
    }
    if (buf) segments.push(buf);
  }

  // Pack segments into Chunk 0 (fast start) + larger subsequent chunks
  const chunks: string[] = [];
  let current = '';

  for (const seg of segments) {
    const limit = chunks.length === 0 ? firstMax : nextMax;
    if (!current) {
      current = seg;
      // Commit Chunk 0 immediately once it's already a solid opening phrase (>= 45 chars)
      if (chunks.length === 0 && current.length >= 45) {
        chunks.push(current);
        current = '';
      }
      continue;
    }

    const candidate = `${current} ${seg}`;
    if (candidate.length <= limit) {
      current = candidate;
      if (chunks.length === 0 && current.length >= 55) {
        chunks.push(current);
        current = '';
      }
    } else {
      chunks.push(current);
      current = seg;
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}
