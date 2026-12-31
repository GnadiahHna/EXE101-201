import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button, Modal, Spinner } from 'react-bootstrap';
import Markdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Building2,
  CalendarPlus,
  Check,
  ClipboardList,
  FileText,
  Headphones,
  Lock,
  Mic,
  MicOff,
  PanelLeft,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Square,
  Stethoscope,
  Ticket,
  Trash2,
  Volume2,
  VolumeX,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  ACTIVE_THREAD_STORAGE_KEY,
  deleteAiAgentThread,
  downloadAiMedicalReportPdf,
  fetchAiAgentThreadDetail,
  openAiAgentThread,
  fetchAiAgentThreads,
  resumeAiAgentAction,
  sendAiAgentChat,
  type AiThreadSummary,
  type AiUiCard,
} from '../../api/aiAgent';
import { useAuth } from '../../hooks/useAuth';
import { useTheme } from '../../contexts/ThemeContext';
import { useToast } from '../../components/common/ToastProvider';
import { useVoiceInput } from '../../hooks/useVoiceInput';
import { useVoiceOutput } from '../../hooks/useVoiceOutput';
import { buildConfirmSpeechSummary, parseLocalVoiceCommand } from '../../utils/voiceCommands';
import AiGenerativeCards, { type QrCheckinTarget } from '../../components/ai-agent/AiGenerativeCards';
import CheckinQrModal from '../../components/appointments/CheckinQrModal';
import '../../styles/ai-agent.css';

function formatVoiceTimer(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function stripTechnicalIds(text: string): string {
  return text
    .replace(/\s*\([^)]*\)/g, (match) => {
      if (
        /\b(?:profileIds?|shiftId|slotId|specialtyId|doctorId|appointmentId|eventId)\s*=/i.test(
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

type RetryAction =
  | {
      kind: 'chat';
      rawText: string;
      displayText: string;
      startFreshThread?: boolean;
    }
  | {
      kind: 'resume';
      confirmationId: string;
      approved: boolean;
    };

type UiMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  urgency?: 'normal' | 'emergency';
  cards?: AiUiCard[];
  isError?: boolean;
  retryAction?: RetryAction;
};

// The server may be an older deployment or a proxy returning raw SDK errors.
function assistantError(err: unknown, confirming = false) {
  const response = (err as { response?: { status?: number; data?: { error?: { code?: string } } } })?.response;
  const status = response?.status;
  const code = response?.data?.error?.code;
  if (code === 'IN_PERSON_ONLY') {
    return { text: 'Dịch vụ này đã ngừng. Vui lòng chọn lịch mới tại phòng khám.', retry: false };
  }
  if (status === 401) return { text: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.', retry: false };
  if (status === 403) return { text: 'Tài khoản của bạn không có quyền thực hiện thao tác này.', retry: false };
  if (status === 404) return { text: 'Không tìm thấy cuộc trò chuyện. Vui lòng mở cuộc trò chuyện mới.', retry: false };
  if (status === 409) return { text: 'Yêu cầu này không còn chờ xác nhận. Vui lòng kiểm tra lại lịch sử trò chuyện.', retry: false };
  if (code === 'AI_DISABLED') {
    return { text: 'Tính năng Trợ lý AI hiện đang tạm dừng bảo trì. Vui lòng thử lại sau.', retry: false };
  }
  if (code === 'AI_DAILY_BUDGET_EXCEEDED') {
    return {
      text: 'Trợ lý AI đã đạt giới hạn lượt phục vụ hôm nay. Vui lòng liên hệ hotline phòng khám hoặc thử lại vào ngày mai.',
      retry: false,
    };
  }
  if (code === 'RESUME_IN_PROGRESS') {
    return { text: 'Yêu cầu xác nhận đang được xử lý. Vui lòng đợi trong giây lát.', retry: false };
  }
  if (status === 429) return { text: 'Bạn gửi yêu cầu quá nhanh. Vui lòng đợi một chút rồi thử lại.', retry: true };
  if (code === 'VALIDATION_ERROR' || code === 'MESSAGE_TOO_LONG') {
    return { text: 'Vui lòng kiểm tra nội dung tin nhắn và giới hạn 2.000 ký tự.', retry: false };
  }
  if (confirming) {
    return { text: 'Chưa nhận được kết quả. Vui lòng mở lại cuộc trò chuyện để kiểm tra trạng thái trước khi xác nhận tiếp.', retry: false };
  }
  return {
    text: status
      ? 'Trợ lý AI tạm thời chưa thể trả lời. Vui lòng thử lại sau ít phút.'
      : 'Không thể kết nối với Trợ lý AI. Vui lòng kiểm tra kết nối mạng và thử lại.',
    retry: true,
  };
}

// Only mark a pending card as approved or cancelled after the server responds.
function settleCards(messages: UiMessage[], approved?: boolean): UiMessage[] {
  const settledStatus = approved === undefined ? 'SUPERSEDED' : approved ? 'APPROVED' : 'CANCELLED';
  return messages.map((m) => ({
    ...m,
    retryAction: undefined,
    cards: m.cards?.map((card) =>
      card.type === 'CONFIRM_REQUIRED' && !card.settledStatus ? { ...card, settledStatus } : card,
    ),
  }));
}

type QuickSuggestion = {
  icon: LucideIcon;
  label: string;
  prompt: string;
};

const QUICK_SUGGESTIONS: QuickSuggestion[] = [
  {
    icon: Stethoscope,
    label: 'Xem bác sĩ',
    prompt: 'Cho tôi xem danh sách các bác sĩ đang khám tại phòng khám',
  },
  {
    icon: Building2,
    label: 'Xem chuyên khoa',
    prompt: 'Phòng khám hiện có những chuyên khoa nào?',
  },
  {
    icon: CalendarPlus,
    label: 'Đặt lịch nhanh',
    prompt: 'Tôi muốn đặt lịch khám nhanh, hãy gợi ý chuyên khoa và các khung giờ trống gần nhất',
  },
  {
    icon: ClipboardList,
    label: 'Lịch hẹn & Hồ sơ',
    prompt: 'Kiểm tra danh sách lịch hẹn sắp tới và hồ sơ bệnh nhân của tôi',
  },
  {
    icon: Ticket,
    label: 'Sự kiện & Voucher',
    prompt: 'Hiện có sự kiện sức khỏe, mã giảm giá hay vé dịch vụ nào đang mở không?',
  },
  {
    icon: FileText,
    label: 'Xuất PDF lịch sử khám',
    prompt: 'Xuất báo cáo PDF tổng hợp lịch sử khám bệnh và đơn thuốc cho tôi',
  },
];

export default function AiAssistantPage() {
  const { user, authReady } = useAuth();
  if (!authReady) return null;
  return <AssistantSession key={user?.id ?? 'guest'} />;
}

function AssistantSession() {
  const navigate = useNavigate();
  const location = useLocation();
  const { setTheme } = useTheme();
  const { user, userType, isAuthenticated, authReady } = useAuth();
  const { showSuccess, showError } = useToast();
  const isPatient = isAuthenticated && userType === 'Patient';
  const isStaffRole = isAuthenticated && userType !== 'Patient' && userType !== 'Guest';
  const staffMeta =
    userType === 'Doctor'
      ? { label: 'Bác sĩ', dashboardPath: '/doctor/dashboard' }
      : userType === 'Receptionist'
        ? { label: 'Lễ tân', dashboardPath: '/receptionist/dashboard' }
        : { label: 'Quản trị viên', dashboardPath: '/admin/dashboard' };

  const [searchParams, setSearchParams] = useSearchParams();
  const navAutoPrompt = useMemo(() => {
    const raw = (location.state as { autoPrompt?: unknown } | null)?.autoPrompt;
    return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 2000) : null;
  }, [location.state]);

  const [threads, setThreads] = useState<AiThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [threadId, setThreadId] = useState<string | null>(() =>
    navAutoPrompt ? null : sessionStorage.getItem(ACTIVE_THREAD_STORAGE_KEY),
  );
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [preview, setPreview] = useState<UiMessage | null>(null);
  const hasPreview = Boolean(preview?.text || preview?.cards?.length);

  // Voice commands & Hands-free conversation state
  const [handsFreeMode, setHandsFreeMode] = useState(false);
  const [autoSendVoice, setAutoSendVoice] = useState(true);
  const [pendingVoiceCommand, setPendingVoiceCommand] = useState<string | null>(null);

  const handsFreeModeRef = useRef(false);
  const isSendingRef = useRef(false);
  const inputValueRef = useRef('');
  const pendingVoiceTimerRef = useRef<number | null>(null);
  const relistenTimerRef = useRef<number | null>(null);
  const handleSendMessageRef = useRef<
    (
      rawText: string,
      displayText?: string,
      options?: { startFreshThread?: boolean; skipUserBubble?: boolean; replaceErrorId?: string },
    ) => Promise<void>
  >(async () => {});
  const handleStartNewChatRef = useRef<() => void>(() => {});
  const startVoiceListenRef = useRef<() => void>(() => {});

  const voiceOutput = useVoiceOutput();

  const clearPendingVoiceSend = useCallback(() => {
    if (pendingVoiceTimerRef.current !== null) {
      window.clearTimeout(pendingVoiceTimerRef.current);
      pendingVoiceTimerRef.current = null;
    }
    setPendingVoiceCommand(null);
  }, []);

  const clearRelistenTimer = useCallback(() => {
    if (relistenTimerRef.current !== null) {
      window.clearTimeout(relistenTimerRef.current);
      relistenTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    handsFreeModeRef.current = handsFreeMode;
  }, [handsFreeMode]);

  useEffect(() => {
    return () => {
      if (pendingVoiceTimerRef.current !== null) {
        window.clearTimeout(pendingVoiceTimerRef.current);
      }
      if (relistenTimerRef.current !== null) {
        window.clearTimeout(relistenTimerRef.current);
      }
    };
  }, []);

  const pendingConfirmationId = useMemo(() => {
    for (const message of [...messages].reverse()) {
      for (const card of message.cards ?? []) {
        if (card.type === 'CONFIRM_REQUIRED' && !card.settledStatus) return card.confirmationId;
      }
    }
    return undefined;
  }, [messages]);

  const latestPdfToken = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const cards = messages[i].cards;
      if (!cards) continue;
      for (let j = cards.length - 1; j >= 0; j -= 1) {
        const card = cards[j];
        if (card.type === 'PDF_REPORT_CARD' && card.downloadToken) {
          return card.downloadToken;
        }
      }
    }
    return null;
  }, [messages]);

  const scheduleAutoRelisten = useCallback(() => {
    clearRelistenTimer();
    if (!handsFreeModeRef.current || isSendingRef.current || isStaffRole) return;
    relistenTimerRef.current = window.setTimeout(() => {
      relistenTimerRef.current = null;
      if (handsFreeModeRef.current && !isSendingRef.current && !isStaffRole) {
        startVoiceListenRef.current();
      }
    }, 450);
  }, [clearRelistenTimer, isStaffRole]);

  const speakAssistantReplyIfHandsFree = useCallback(
    (
      replyId: string,
      text: string,
      cards?: AiUiCard[],
      urgency?: 'normal' | 'emergency',
    ) => {
      if (!handsFreeModeRef.current) return;
      const spokenText = buildConfirmSpeechSummary(cards) || text;
      if (!spokenText) return;

      voiceOutput.speak(spokenText, {
        messageId: replyId,
        onEnd: () => {
          // On 115 emergency, read warning aloud but do not re-loop mic so user can call 115
          if (urgency !== 'emergency') {
            scheduleAutoRelisten();
          }
        },
      });
    },
    [scheduleAutoRelisten, voiceOutput],
  );

  const handleVoiceTranscript = useCallback(
    (transcript: string) => {
      const cleanTranscript = transcript.trim();
      if (!cleanTranscript || isStaffRole || isSendingRef.current) return;

      const localCmd = parseLocalVoiceCommand(cleanTranscript, {
        hasLatestPdf: Boolean(latestPdfToken),
      });

      if (localCmd) {
        if (localCmd.type === 'STOP_VOICE') {
          clearPendingVoiceSend();
          clearRelistenTimer();
          handsFreeModeRef.current = false;
          setHandsFreeMode(false);
          voiceOutput.stop();
          showSuccess('Đã tắt chế độ trợ lý giọng nói.');
          return;
        }
        if (localCmd.type === 'STOP_SPEAKING') {
          voiceOutput.stop();
          return;
        }
        if (localCmd.type === 'NEW_CHAT') {
          clearPendingVoiceSend();
          handleStartNewChatRef.current();
          showSuccess('Đã tạo cuộc trò chuyện mới.');
          if (handsFreeModeRef.current) {
            voiceOutput.speak('Đã tạo cuộc trò chuyện mới. Bác cần hỗ trợ gì ạ?', {
              onEnd: scheduleAutoRelisten,
            });
          }
          return;
        }
        if (localCmd.type === 'SET_THEME') {
          setTheme(localCmd.mode);
          const msg =
            localCmd.mode === 'dark' ? 'Đã bật chế độ tối.' : 'Đã chuyển sang chế độ sáng.';
          showSuccess(msg);
          if (handsFreeModeRef.current) {
            voiceOutput.speak(msg, { onEnd: scheduleAutoRelisten });
          }
          return;
        }
        if (localCmd.type === 'NAVIGATE') {
          clearPendingVoiceSend();
          clearRelistenTimer();
          handsFreeModeRef.current = false;
          setHandsFreeMode(false);
          voiceOutput.stop();
          showSuccess(`Đang mở ${localCmd.label}...`);
          navigate(localCmd.path);
          return;
        }
        if (localCmd.type === 'DOWNLOAD_LATEST_PDF' && latestPdfToken) {
          showSuccess('Đang tải xuống báo cáo PDF lịch sử khám...');
          void downloadAiMedicalReportPdf(latestPdfToken).catch(() => {
            showError('Liên kết PDF đã hết hạn hoặc đã được sử dụng. Hãy yêu cầu xuất báo cáo mới.');
          });
          return;
        }
      }

      const existing = inputValueRef.current.trim();
      const mergedCommand = existing ? `${existing} ${cleanTranscript}`.trim() : cleanTranscript;

      if (autoSendVoice || handsFreeModeRef.current) {
        clearPendingVoiceSend();
        setInputValue('');
        setPendingVoiceCommand(mergedCommand);
        pendingVoiceTimerRef.current = window.setTimeout(() => {
          pendingVoiceTimerRef.current = null;
          setPendingVoiceCommand(null);
          void handleSendMessageRef.current(mergedCommand);
        }, 1500);
      } else {
        setInputValue(mergedCommand);
        window.setTimeout(() => textareaRef.current?.focus(), 20);
      }
    },
    [
      autoSendVoice,
      clearPendingVoiceSend,
      clearRelistenTimer,
      isStaffRole,
      latestPdfToken,
      navigate,
      scheduleAutoRelisten,
      setTheme,
      showError,
      showSuccess,
      voiceOutput,
    ],
  );

  const voiceInput = useVoiceInput({
    lang: 'vi-VN',
    silenceMs: 2600,
    noSpeechTimeoutMs: 8500,
    maxDurationSeconds: 60,
    preferredEngine: 'auto',
    onFinalTranscript: handleVoiceTranscript,
    onError: (msg) => {
      // If mic fails due to permissions/hardware while hands-free is on, turn off loop cleanly
      if (handsFreeModeRef.current && /cho phép|không tìm thấy|HTTPS/i.test(msg)) {
        handsFreeModeRef.current = false;
        setHandsFreeMode(false);
      }
    },
  });

  useEffect(() => {
    startVoiceListenRef.current = () => {
      voiceOutput.stop();
      voiceInput.startListening();
    };
  }, [voiceInput, voiceOutput]);
  const [inputValue, setInputValue] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [qrTarget, setQrTarget] = useState<QrCheckinTarget | null>(null);
  const [threadToDelete, setThreadToDelete] = useState<AiThreadSummary | null>(null);
  const [deletingThread, setDeletingThread] = useState(false);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const initialPromptHandledRef = useRef<string | null>(null);

  const scrollToBottom = useCallback(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distanceFromBottom > 160);
  }, []);

  useEffect(() => {
    scrollToBottom();
    if (messages.length === 0) {
      setShowScrollBottom(false);
    }
  }, [messages, isSending, hasPreview, scrollToBottom]);

  // Keep refs synced for voice callbacks without stale closures
  useEffect(() => {
    isSendingRef.current = isSending;
  }, [isSending]);

  useEffect(() => {
    inputValueRef.current = inputValue;
  }, [inputValue]);

  // Auto-resize multiline composer textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [inputValue]);

  const refreshThreads = useCallback(async () => {
    if (!authReady) return;
    if (!isPatient) {
      setThreads([]);
      return;
    }
    setLoadingThreads(true);
    try {
      const list = await fetchAiAgentThreads();
      setThreads(list);
    } catch {
      // Non-fatal
    } finally {
      setLoadingThreads(false);
    }
  }, [authReady, isPatient]);

  useEffect(() => {
    void refreshThreads();
  }, [refreshThreads]);

  const loadThreadDetail = useCallback(
    async (targetThreadId: string, restore = false) => {
      if (!authReady || !isPatient || isSending) return;
      clearPendingVoiceSend();
      clearRelistenTimer();
      voiceOutput.stop();
      if (voiceInput.isListening) {
        voiceInput.cancelListening();
      }
      try {
        setIsSending(true);
        const detail = await (restore ? openAiAgentThread : fetchAiAgentThreadDetail)(targetThreadId);
        if (restore) void refreshThreads();
        setThreadId(detail.threadId);
        sessionStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, detail.threadId);
        setMessages(
          (detail.turns || []).map((t) => ({
            id: t.turnId,
            role: t.role,
            text: t.text,
            urgency: t.urgency,
            cards: t.uiPayload || undefined,
          })),
        );
        setSidebarOpen(false);
      } catch (err) {
        const status =
          (err as { status?: number; response?: { status?: number } })?.status ??
          (err as { response?: { status?: number } })?.response?.status;
        if (status === 404) {
          sessionStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
          setThreadId(null);
          setMessages([]);
        } else {
          showError('Không thể tải nội dung cuộc trò chuyện. Vui lòng thử lại.');
        }
      } finally {
        setIsSending(false);
      }
    },
    [
      authReady,
      clearPendingVoiceSend,
      clearRelistenTimer,
      isPatient,
      isSending,
      refreshThreads,
      showError,
      voiceInput,
      voiceOutput,
    ],
  );

  // Restore saved thread once auth hydration completes if logged in and no query prompt overrides
  useEffect(() => {
    if (authReady && isPatient && threadId && messages.length === 0 && !searchParams.get('prompt')) {
      void loadThreadDetail(threadId, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authReady, isPatient]);

  const handleSendMessage = useCallback(
    async (
      rawText: string,
      displayText?: string,
      options?: { startFreshThread?: boolean; skipUserBubble?: boolean; replaceErrorId?: string },
    ) => {
      const clean = rawText.trim();
      if (!clean || isSending || isStaffRole) return;

      // Prevent echo / overlapping voice triggers while AI is responding
      clearPendingVoiceSend();
      clearRelistenTimer();
      voiceOutput.stop();
      if (voiceInput.isListening) {
        voiceInput.cancelListening();
      }

      const startFresh = Boolean(options?.startFreshThread);
      const skipUserBubble = Boolean(options?.skipUserBubble);
      const replaceErrorId = options?.replaceErrorId;
      const effectiveThreadId = startFresh ? null : threadId;

      if (startFresh) {
        sessionStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
        setThreadId(null);
      }

      const cleanDisplay =
        displayText && displayText.trim()
          ? stripTechnicalIds(displayText.trim())
          : stripTechnicalIds(clean) || clean;

      if (skipUserBubble) {
        if (replaceErrorId) {
          setMessages((prev) => prev.filter((m) => m.id !== replaceErrorId));
        }
      } else {
        const userMsg: UiMessage = {
          id: `u_${Date.now()}`,
          role: 'user',
          text: cleanDisplay,
        };
        setMessages((prev) => startFresh ? [userMsg] : [...prev, userMsg]);
        setInputValue('');
      }
      setIsSending(true);

      try {
        const replyId = `a_${Date.now()}`;
        const res = await sendAiAgentChat({
          threadId: effectiveThreadId,
          confirmationId: startFresh ? undefined : pendingConfirmationId,
          message: clean,
          displayMessage: cleanDisplay,
        }, (part) => setPreview({ id: replyId, role: 'assistant', ...part }));

        if (res.threadId) {
          setThreadId(res.threadId);
          sessionStorage.setItem(ACTIVE_THREAD_STORAGE_KEY, res.threadId);
        }

        const botMsg: UiMessage = {
          id: replyId,
          role: 'assistant',
          text: res.text,
          urgency: res.urgency,
          cards: res.uiPayload,
        };
        setMessages((prev) => [...settleCards(prev, res.approved), botMsg]);
        if (isPatient) {
          void refreshThreads();
        }
        speakAssistantReplyIfHandsFree(replyId, res.text, res.uiPayload, res.urgency);
      } catch (err) {
        const failure = assistantError(err);
        setMessages((prev) => [
          ...prev,
          {
            id: `err_${Date.now()}`,
            role: 'assistant',
            text: failure.text,
            isError: true,
            retryAction: failure.retry
              ? { kind: 'chat', rawText: clean, displayText: cleanDisplay, startFreshThread: startFresh }
              : undefined,
          },
        ]);
      } finally {
        setPreview(null);
        setIsSending(false);
      }
    },
    [
      clearPendingVoiceSend,
      clearRelistenTimer,
      isPatient,
      pendingConfirmationId,
      isSending,
      isStaffRole,
      refreshThreads,
      speakAssistantReplyIfHandsFree,
      threadId,
      voiceInput,
      voiceOutput,
    ],
  );

  // Auto-send ONLY trusted in-app navigation prompts passed via React Router state
  // (external URLs cannot forge location.state).
  useEffect(() => {
    if (!navAutoPrompt) {
      initialPromptHandledRef.current = null;
      return;
    }
    if (!authReady || isSending || isStaffRole) return;
    if (initialPromptHandledRef.current !== navAutoPrompt) {
      initialPromptHandledRef.current = navAutoPrompt;
      navigate(location.pathname, { replace: true, state: null });
      void handleSendMessage(navAutoPrompt, undefined, { startFreshThread: true });
    }
  }, [authReady, isSending, isStaffRole, navAutoPrompt, location.pathname, navigate, handleSendMessage]);

  // Security defense against URL prompt-injection: never auto-send untrusted ?prompt= query params.
  // Instead, strip the query param and pre-fill the composer so the user explicitly reviews & sends.
  useEffect(() => {
    const promptParam = searchParams.get('prompt');
    if (!promptParam) return;
    const next = new URLSearchParams(searchParams);
    next.delete('prompt');
    setSearchParams(next, { replace: true });
    if (!isStaffRole) {
      setInputValue(promptParam.trim().slice(0, 2000));
      window.setTimeout(() => textareaRef.current?.focus(), 20);
    }
  }, [isStaffRole, searchParams, setSearchParams]);

  const handleResumeConfirm = useCallback(
    async (approved: boolean, confirmationId: string, options?: { replaceErrorId?: string }) => {
      if (!threadId || isSending) return;
      clearPendingVoiceSend();
      clearRelistenTimer();
      voiceOutput.stop();
      if (voiceInput.isListening) {
        voiceInput.cancelListening();
      }
      setIsSending(true);

      if (options?.replaceErrorId) {
        setMessages((prev) => prev.filter((m) => m.id !== options.replaceErrorId));
      }

      try {
        const replyId = `r_${Date.now()}`;
        const res = await resumeAiAgentAction(
          {
            threadId,
            confirmationId,
            approved,
          },
          (part) => setPreview({ id: replyId, role: 'assistant', ...part }),
        );

        setMessages((prev) => [
          ...settleCards(prev, res.approved ?? approved),
          {
            id: replyId,
            role: 'assistant',
            text: res.text,
            urgency: res.urgency,
            cards: res.uiPayload,
          },
        ]);
        void refreshThreads();
        speakAssistantReplyIfHandsFree(replyId, res.text, res.uiPayload, res.urgency);
      } catch (err) {
        const failure = assistantError(err, true);
        setMessages((prev) => [
          ...prev,
          {
            id: `rerr_${Date.now()}`,
            role: 'assistant',
            text: failure.text,
            isError: true,
            retryAction: failure.retry ? { kind: 'resume', approved, confirmationId } : undefined,
          },
        ]);
      } finally {
        setPreview(null);
        setIsSending(false);
      }
    },
    [
      clearPendingVoiceSend,
      clearRelistenTimer,
      isSending,
      refreshThreads,
      speakAssistantReplyIfHandsFree,
      threadId,
      voiceInput,
      voiceOutput,
    ],
  );

  const handleRetryMessage = async (errorMsgId: string, action: RetryAction) => {
    if (isSending) return;
    if (action.kind === 'chat') {
      await handleSendMessage(action.rawText, action.displayText, {
        startFreshThread: action.startFreshThread,
        skipUserBubble: true,
        replaceErrorId: errorMsgId,
      });
    } else {
      await handleResumeConfirm(action.approved, action.confirmationId, { replaceErrorId: errorMsgId });
    }
  };

  const handleStartNewChat = useCallback(() => {
    if (isSending) return;
    clearPendingVoiceSend();
    clearRelistenTimer();
    voiceOutput.stop();
    if (voiceInput.isListening) {
      voiceInput.cancelListening();
    }
    sessionStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
    setThreadId(null);
    setMessages([]);
    setSidebarOpen(false);
  }, [clearPendingVoiceSend, clearRelistenTimer, isSending, voiceInput, voiceOutput]);

  useEffect(() => {
    handleSendMessageRef.current = handleSendMessage;
    handleStartNewChatRef.current = handleStartNewChat;
  }, [handleSendMessage, handleStartNewChat]);

  const handleToggleMic = () => {
    if (isSending || isStaffRole || voiceInput.isTranscribing) return;
    clearPendingVoiceSend();
    clearRelistenTimer();
    voiceInput.clearError();

    if (voiceInput.isListening) {
      voiceInput.stopListening();
      return;
    }

    voiceOutput.stop();
    voiceInput.startListening();
  };

  const handleToggleHandsFreeMode = () => {
    if (isStaffRole || !voiceInput.isSupported) return;
    clearPendingVoiceSend();
    clearRelistenTimer();
    voiceInput.clearError();

    if (handsFreeMode) {
      handsFreeModeRef.current = false;
      setHandsFreeMode(false);
      voiceInput.cancelListening();
      voiceOutput.stop();
      return;
    }

    handsFreeModeRef.current = true;
    setHandsFreeMode(true);
    setAutoSendVoice(true);
    voiceOutput.stop();
    if (!isSending && !voiceInput.isListening && !voiceInput.isTranscribing) {
      voiceInput.startListening();
    }
  };

  const handleSendPendingVoiceNow = () => {
    if (!pendingVoiceCommand) return;
    const text = pendingVoiceCommand;
    clearPendingVoiceSend();
    void handleSendMessage(text);
  };

  const handleEditPendingVoice = () => {
    if (!pendingVoiceCommand) return;
    const text = pendingVoiceCommand;
    clearPendingVoiceSend();
    setInputValue(text);
    window.setTimeout(() => textareaRef.current?.focus(), 20);
  };

  const handleToggleSpeakMessage = (msg: UiMessage) => {
    if (!voiceOutput.isSupported) return;
    if ((voiceOutput.isSpeaking || voiceOutput.isLoading) && voiceOutput.speakingMessageId === msg.id) {
      voiceOutput.stop();
      return;
    }
    if (voiceInput.isListening) {
      voiceInput.cancelListening();
    }
    const textToSpeak = buildConfirmSpeechSummary(msg.cards) || msg.text;
    voiceOutput.speak(textToSpeak, { messageId: msg.id });
  };

  const handleRequestDeleteThread = (e: React.MouseEvent, target: AiThreadSummary) => {
    e.stopPropagation();
    if (isSending || deletingThread) return;
    setThreadToDelete(target);
  };

  const handleConfirmDeleteThread = async () => {
    if (!threadToDelete || deletingThread) return;
    const targetId = threadToDelete.threadId;
    setDeletingThread(true);
    try {
      await deleteAiAgentThread(targetId);
      setThreads((prev) => prev.filter((t) => t.threadId !== targetId));
      if (threadId === targetId) {
        sessionStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
        setThreadId(null);
        setMessages([]);
      }
      setThreadToDelete(null);
      showSuccess('Đã xóa cuộc trò chuyện.');
    } catch {
      showError('Không thể xóa cuộc trò chuyện. Vui lòng thử lại.');
    } finally {
      setDeletingThread(false);
    }
  };

  const visibleMessages = preview && hasPreview ? [...messages, preview] : messages;
  return (
    <div className="ai-workspace">
      {/* Mobile Sidebar Backdrop */}
      <div
        className={`ai-mobile-backdrop ${sidebarOpen ? 'is-open' : ''}`}
        onClick={() => setSidebarOpen(false)}
      />

      {/* Left Thread History Sidebar */}
      <aside className={`ai-sidebar ${sidebarOpen ? 'is-open' : ''}`} aria-label="Lịch sử hội thoại">
        <div className="d-flex flex-column min-h-0 flex-grow-1">
          <button
            type="button"
            className="ai-new-chat-btn"
            disabled={isSending || isStaffRole}
            onClick={handleStartNewChat}
          >
            <Plus size={17} strokeWidth={2.2} aria-hidden="true" />
            <span>Cuộc trò chuyện mới</span>
          </button>

          <div className="ai-sidebar-section-label">Lịch sử hội thoại</div>

          <div className="ai-thread-list">
            {isStaffRole ? (
              <div className="p-3 rounded border bg-white small text-muted">
                <div>
                  Bạn đang đăng nhập với vai trò <strong>{staffMeta.label}</strong>. Trợ lý AI đặt khám chỉ dành cho vai trò Bệnh nhân.
                </div>
                <Link
                  to={staffMeta.dashboardPath}
                  className="btn btn-outline-primary btn-sm w-100 mt-2 fw-semibold"
                >
                  <span>Về trang quản trị</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </div>
            ) : !isPatient ? (
              <div className="p-3 rounded border bg-white small text-muted">
                <div>
                  Bạn đang truy cập với tư cách <strong>Khách</strong>. Đăng nhập tài khoản bệnh nhân để lưu lịch sử chat, đặt lịch khám và xuất báo cáo PDF.
                </div>
                <Link
                  to="/login?returnUrl=%2Fai-assistant"
                  className="btn btn-primary btn-sm w-100 mt-2 fw-semibold"
                >
                  <span>Đăng nhập Bệnh nhân</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </div>
            ) : loadingThreads && threads.length === 0 ? (
              <div className="p-3 text-center small text-muted">
                <Spinner animation="border" size="sm" className="me-1" /> Đang tải...
              </div>
            ) : threads.length === 0 ? (
              <div className="p-3 text-center small text-muted">
                Chưa có cuộc trò chuyện nào được lưu.
              </div>
            ) : (
              threads.map((t) => (
                <div
                  key={t.threadId}
                  role="button"
                  tabIndex={isSending ? -1 : 0}
                  aria-disabled={isSending}
                  className={`ai-thread-item ${threadId === t.threadId ? 'is-active' : ''} ${
                    isSending ? 'is-disabled' : ''
                  }`}
                  onClick={() => {
                    if (!isSending) void loadThreadDetail(t.threadId);
                  }}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !isSending) {
                      e.preventDefault();
                      void loadThreadDetail(t.threadId);
                    }
                  }}
                >
                  <div className="min-w-0 flex-grow-1">
                    <div className="ai-thread-title">{t.title}</div>
                    <div className="ai-thread-meta">
                      <span>
                        {t.updatedAt
                          ? new Date(t.updatedAt).toLocaleDateString('vi-VN', {
                              day: '2-digit',
                              month: '2-digit',
                            })
                          : 'Mới'}
                      </span>
                      {t.hasPendingInterrupt && (
                        <span className="badge bg-warning text-dark">Chờ xác nhận</span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="ai-thread-delete-btn"
                    title="Xóa hội thoại"
                    aria-label={`Xóa hội thoại ${t.title}`}
                    disabled={isSending || deletingThread}
                    onClick={(e) => handleRequestDeleteThread(e, t)}
                  >
                    <Trash2 size={14} strokeWidth={2} aria-hidden="true" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="ai-sidebar-footer">
          <div className="fw-semibold text-dark d-flex align-items-center gap-1">
            <ShieldCheck size={15} className="text-primary flex-shrink-0" aria-hidden="true" />
            <span>Bảo mật Y tế Nano Clinic</span>
          </div>
          <div className="mt-1">Xác nhận 2 bước • Zero-AI Data PDF</div>
        </div>
      </aside>

      {/* Main Chat Panel */}
      <div className="ai-main">
        <div className="ai-topbar">
          <div className="d-flex align-items-center gap-2 flex-wrap">
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary d-lg-none"
              aria-label="Mở lịch sử hội thoại"
              onClick={() => setSidebarOpen((v) => !v)}
            >
              <PanelLeft size={16} aria-hidden="true" />
              <span>Lịch sử</span>
            </button>
            <span className="ai-topbar-title">
              <Sparkles size={17} className="text-primary" aria-hidden="true" />
              <span>Trợ lý Y tế AI Nano Clinic</span>
            </span>
            <span className="ai-model-pill">
              <span className="ai-live-dot" aria-hidden="true" />
              <span>Trực tuyến 24/7</span>
            </span>
          </div>
          <div className="d-flex align-items-center gap-2 flex-wrap">
            {!isStaffRole && voiceInput.isSupported && (
              <button
                type="button"
                className={`ai-voice-handsfree-btn ${handsFreeMode ? 'is-active' : ''}`}
                aria-pressed={handsFreeMode}
                onClick={handleToggleHandsFreeMode}
                title="Bật đàm thoại giọng nói: tự nghe lệnh, tự đọc trả lời và nghe tiếp cho người lớn tuổi"
              >
                <Headphones size={15} strokeWidth={2.1} aria-hidden="true" />
                <span>{handsFreeMode ? 'Đang đàm thoại rảnh tay' : 'Đàm thoại rảnh tay'}</span>
                {handsFreeMode && <span className="ai-voice-handsfree-dot" aria-hidden="true" />}
              </button>
            )}
            <div className="small text-muted d-none d-xl-flex align-items-center gap-1">
              <AlertTriangle size={14} className="text-warning flex-shrink-0" aria-hidden="true" />
              <span>
                Tư vấn sơ bộ, không thay thế chẩn đoán bác sĩ • Cấp cứu gọi{' '}
                <strong className="tabular-nums text-danger">115</strong>
              </span>
            </div>
          </div>
        </div>

        <div className="ai-scroll-stage">
          <div
            ref={messagesScrollRef}
            className="ai-messages-scroll"
            onScroll={handleMessagesScroll}
          >
            <div className="ai-messages-inner">
              {isStaffRole && (
                <div className="ai-welcome-box border-warning">
                  <h2 className="h6 fw-bold mb-2 d-flex align-items-center gap-2">
                    <Lock size={17} className="text-warning" aria-hidden="true" />
                    <span>Trợ lý AI đặt khám chỉ dành cho tài khoản Bệnh nhân</span>
                  </h2>
                  <p className="text-muted small mb-3">
                    Bạn hiện đang đăng nhập với vai trò <strong>{staffMeta.label}</strong>. Vui lòng quay lại trang quản trị tương ứng hoặc đăng xuất để trải nghiệm với tư cách Bệnh nhân / Khách.
                  </p>
                  <Link to={staffMeta.dashboardPath} className="btn btn-primary btn-sm fw-semibold">
                    <span>Đi đến trang quản trị {staffMeta.label}</span>
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                </div>
              )}

              {/* Personalized Welcome Screen */}
              {!isStaffRole && messages.length === 0 && (
                <div className="ai-welcome-box">
                  <h1 className="h5 fw-bold mb-2">
                    Xin chào{user?.fullName ? `, ${user.fullName}` : ''}! Tôi có thể hỗ trợ gì cho sức khỏe của bạn hôm nay?
                  </h1>
                  <p className="text-muted mb-0" style={{ fontSize: 15 }}>
                    Mô tả triệu chứng để gợi ý đúng chuyên khoa, tra cứu bác sĩ &amp; khung giờ trống thực tế, đặt/đổi/hủy lịch khám, quản lý hồ sơ người thân, nhận voucher sự kiện hoặc xuất báo cáo PDF lịch sử khám bảo mật ngay tại đây.
                  </p>

                  {voiceInput.isSupported && (
                    <div className="ai-voice-welcome-tip mt-3">
                      <Mic size={16} strokeWidth={2} className="text-primary flex-shrink-0" aria-hidden="true" />
                      <span>
                        <strong>Hỗ trợ ra lệnh bằng giọng nói:</strong> Bấm biểu tượng Micro bên dưới (hoặc nút{' '}
                        <strong>Đàm thoại rảnh tay</strong> ở góc trên) và nói trực tiếp như{' '}
                        <em>&ldquo;Đặt lịch khám sáng mai&rdquo;</em>, <em>&ldquo;Xem bác sĩ&rdquo;</em>,{' '}
                        <em>&ldquo;Xác nhận&rdquo;</em>.
                      </span>
                    </div>
                  )}

                  <div className="ai-quick-grid">
                    {QUICK_SUGGESTIONS.map((item) => {
                      const IconComp = item.icon;
                      return (
                        <button
                          key={item.label}
                          type="button"
                          className="ai-quick-card-btn"
                          disabled={!authReady || isSending}
                          onClick={() => void handleSendMessage(item.prompt)}
                        >
                          <span className="ai-quick-card-icon" aria-hidden="true">
                            <IconComp size={18} strokeWidth={2} />
                          </span>
                          <span>{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Conversation Messages */}
              {visibleMessages.map((msg, msgIdx) => (
                <div
                  key={msg.id}
                  className={`ai-row ${msg.role === 'user' ? 'ai-row--user' : ''}`}
                >
                  {msg.role === 'assistant' && (
                    <div
                      className={`ai-avatar ${msg.urgency === 'emergency' ? 'ai-avatar--emergency' : ''}`}
                      aria-hidden="true"
                    >
                      {msg.urgency === 'emergency' ? (
                        <AlertTriangle size={18} strokeWidth={2.2} />
                      ) : (
                        <Sparkles size={17} strokeWidth={2} />
                      )}
                    </div>
                  )}

                  <div className="ai-bubble-col">
                    {!msg.text && msg === preview ? (
                      <div className="small text-muted mb-2" role="status">Đang hoàn tất phản hồi…</div>
                    ) : (
                      <div
                        className={`ai-bubble ${
                          msg.role === 'user'
                            ? 'ai-bubble--user'
                            : msg.isError
                              ? 'ai-bubble--bot ai-bubble--error'
                              : 'ai-bubble--bot'
                        }`}
                      >
                        {msg.role === 'user' ? (
                          stripTechnicalIds(msg.text) || msg.text
                        ) : msg.isError ? (
                          <div className="d-flex align-items-start gap-2" role="alert">
                            <AlertTriangle
                              size={17}
                              className="text-danger flex-shrink-0 mt-1"
                              aria-hidden="true"
                            />
                            <div className="min-w-0">{msg.text}</div>
                          </div>
                        ) : (
                          <Markdown rehypePlugins={[rehypeSanitize]}>{msg.text}</Markdown>
                        )}
                      </div>
                    )}

                    {msg.role === 'assistant' && !msg.isError && msg.text && voiceOutput.isSupported && msg !== preview && (
                      <div className="ai-bubble-actions">
                        <button
                          type="button"
                          className={`ai-speak-btn ${
                            (voiceOutput.isSpeaking || voiceOutput.isLoading) &&
                            voiceOutput.speakingMessageId === msg.id
                              ? 'is-speaking'
                              : ''
                          }`}
                          onClick={() => handleToggleSpeakMessage(msg)}
                          aria-label={
                            voiceOutput.isLoading && voiceOutput.speakingMessageId === msg.id
                              ? 'Hủy tạo giọng đọc'
                              : voiceOutput.isSpeaking && voiceOutput.speakingMessageId === msg.id
                                ? 'Dừng đọc phản hồi'
                                : 'Nghe giọng nữ Trợ lý AI đọc phản hồi này'
                          }
                        >
                          {voiceOutput.isLoading && voiceOutput.speakingMessageId === msg.id ? (
                            <>
                              <Spinner animation="border" size="sm" />
                              <span>Đang tạo giọng...</span>
                            </>
                          ) : voiceOutput.isSpeaking && voiceOutput.speakingMessageId === msg.id ? (
                            <>
                              <VolumeX size={14} strokeWidth={2} aria-hidden="true" />
                              <span>Dừng đọc</span>
                            </>
                          ) : (
                            <>
                              <Volume2 size={14} strokeWidth={2} aria-hidden="true" />
                              <span>Nghe đọc</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}

                    {msg.role === 'assistant' && msg.retryAction && msgIdx === visibleMessages.length - 1 && (
                      <div className="mt-2">
                        <Button
                          variant="outline-primary"
                          size="sm"
                          disabled={isSending}
                          onClick={() => void handleRetryMessage(msg.id, msg.retryAction!)}
                        >
                          <RefreshCw size={14} aria-hidden="true" />
                          <span>Thử lại</span>
                        </Button>
                      </div>
                    )}

                    {msg.role === 'assistant' && msg.cards && msg.cards.length > 0 && (
                      <AiGenerativeCards
                        cards={msg.cards}
                        disabled={isSending}
                        isLatestMessage={msgIdx === visibleMessages.length - 1}
                        onSendPrompt={(p, display) => void handleSendMessage(p, display)}
                        onResumeConfirm={(approved, id) => void handleResumeConfirm(approved, id)}
                        onOpenQrCheckin={(target) => setQrTarget(target)}
                      />
                    )}
                  </div>
                </div>
              ))}

              {isSending && !hasPreview && (
                <div className="ai-row" role="status" aria-live="polite">
                  <div className="ai-avatar" aria-hidden="true">
                    <Sparkles size={17} strokeWidth={2} />
                  </div>
                  <div className="ai-bubble-col">
                    <div className="ai-bubble ai-bubble--bot d-inline-flex align-items-center gap-3 text-muted small">
                      <span className="ai-typing-dots" aria-hidden="true">
                        <span className="ai-typing-dot" />
                        <span className="ai-typing-dot" />
                        <span className="ai-typing-dot" />
                      </span>
                      <span>Trợ lý AI đang tra cứu dữ liệu phòng khám...</span>
                    </div>
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          </div>

          {showScrollBottom && messages.length > 0 && (
            <button
              type="button"
              className="ai-scroll-bottom-btn"
              onClick={() => scrollToBottom()}
              aria-label="Cuộn xuống tin nhắn mới nhất"
            >
              <ArrowDown size={15} strokeWidth={2.2} aria-hidden="true" />
              <span>Cuộn xuống cuối</span>
            </button>
          )}
        </div>

        {/* Bottom Quick Chips & Input Composer */}
        <div className="ai-composer-wrap">
          <div className="ai-composer-inner">
            {!isStaffRole && messages.length > 0 && (
              <div className="ai-chip-strip">
                {QUICK_SUGGESTIONS.map((item) => {
                  const IconComp = item.icon;
                  return (
                    <button
                      key={item.label}
                      type="button"
                      className="ai-mini-chip"
                      disabled={!authReady || isSending}
                      onClick={() => void handleSendMessage(item.prompt)}
                    >
                      <IconComp size={14} strokeWidth={2} aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Voice Error Notice */}
            {voiceInput.errorMessage && (
              <div className="ai-voice-alert" role="alert">
                <div className="d-flex align-items-center gap-2 min-w-0">
                  <MicOff size={16} strokeWidth={2} className="flex-shrink-0" aria-hidden="true" />
                  <span>{voiceInput.errorMessage}</span>
                </div>
                <button
                  type="button"
                  className="ai-voice-icon-close"
                  aria-label="Đóng thông báo lỗi micro"
                  onClick={voiceInput.clearError}
                >
                  <X size={15} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            )}

            {/* Live Recording / Transcribing Bar */}
            {(voiceInput.isListening || voiceInput.isTranscribing) && (
              <div className="ai-voice-bar" role="status" aria-live="polite">
                <div className="ai-voice-bar__left">
                  <span
                    className={`ai-voice-pulse-dot ${voiceInput.isTranscribing ? 'is-busy' : ''}`}
                    aria-hidden="true"
                  />
                  <div className="ai-voice-wave" aria-hidden="true">
                    {[0.45, 0.85, 1, 0.7, 0.5].map((weight, idx) => (
                      <span
                        key={idx}
                        className="ai-voice-wave__bar"
                        style={{
                          transform: `scaleY(${Math.max(
                            0.25,
                            voiceInput.isTranscribing
                              ? 0.45
                              : Math.min(1, 0.25 + voiceInput.audioLevel * weight * 1.15),
                          )})`,
                        }}
                      />
                    ))}
                  </div>
                  <div className="min-w-0">
                    <div className="ai-voice-bar__title">
                      {voiceInput.isTranscribing ? (
                        <>
                          <Spinner animation="border" size="sm" className="me-1" />
                          <span>Đang chuyển giọng nói thành chữ...</span>
                        </>
                      ) : (
                        <>
                          <span>Đang lắng nghe lệnh giọng nói...</span>
                          <span className="ai-voice-timer tabular-nums">
                            {formatVoiceTimer(voiceInput.elapsedSeconds)}
                          </span>
                        </>
                      )}
                    </div>
                    {voiceInput.interimText ? (
                      <div className="ai-voice-bar__preview">&ldquo;{voiceInput.interimText}&rdquo;</div>
                    ) : (
                      <div className="ai-voice-bar__hint">
                        {voiceInput.activeEngine === 'backend-stt'
                          ? 'Đang thu âm chuẩn y khoa • Bấm dấu ✓ khi nói xong hoặc ngừng 2–3 giây'
                          : 'Hãy nói tự nhiên bằng tiếng Việt • Hệ thống tự nhận khi bạn ngừng nói'}
                      </div>
                    )}
                  </div>
                </div>

                <div className="ai-voice-bar__actions">
                  {voiceInput.isListening && (
                    <button
                      type="button"
                      className="ai-voice-mode-chip"
                      onClick={() => setAutoSendVoice((prev) => !prev)}
                      title="Chuyển giữa tự động gửi lệnh sau khi nói hoặc chỉ điền vào ô nhập"
                    >
                      {autoSendVoice || handsFreeMode ? 'Tự gửi lệnh' : 'Chỉ chép chữ'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="ai-voice-action-btn ai-voice-action-btn--cancel"
                    onClick={voiceInput.cancelListening}
                    aria-label="Hủy ghi âm"
                    title="Hủy ghi âm"
                  >
                    <X size={17} strokeWidth={2.2} aria-hidden="true" />
                    <span className="d-none d-sm-inline">Hủy</span>
                  </button>
                  {voiceInput.isListening && (
                    <button
                      type="button"
                      className="ai-voice-action-btn ai-voice-action-btn--done"
                      onClick={voiceInput.stopListening}
                      aria-label="Hoàn tất ghi âm"
                      title="Xong"
                    >
                      <Check size={17} strokeWidth={2.4} aria-hidden="true" />
                      <span>Xong</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Undoable 1.5s Auto-Send Countdown Bar for Direct Voice Commands */}
            {pendingVoiceCommand && (
              <div className="ai-voice-countdown" role="status" aria-live="polite">
                <div className="min-w-0">
                  <div className="ai-voice-countdown__label">Đang gửi lệnh giọng nói...</div>
                  <div className="ai-voice-countdown__text">&ldquo;{pendingVoiceCommand}&rdquo;</div>
                </div>
                <div className="d-flex align-items-center gap-2 flex-shrink-0 flex-wrap">
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-secondary d-inline-flex align-items-center gap-1"
                    onClick={handleEditPendingVoice}
                  >
                    <Pencil size={13} strokeWidth={2} aria-hidden="true" />
                    <span>Sửa</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-outline-danger"
                    onClick={clearPendingVoiceSend}
                  >
                    Hủy
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary fw-semibold"
                    onClick={handleSendPendingVoiceNow}
                  >
                    Gửi ngay
                  </button>
                </div>
              </div>
            )}

            <form
              className="ai-input-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendMessage(inputValue);
              }}
            >
              <textarea
                ref={textareaRef}
                rows={1}
                className="ai-text-input"
                aria-label="Nhập câu hỏi hoặc yêu cầu đặt khám cho Trợ lý AI"
                placeholder={
                  isStaffRole
                    ? 'Chỉ tài khoản Bệnh nhân hoặc Khách có thể nhắn tin với Trợ lý AI...'
                    : voiceInput.isListening
                      ? 'Đang lắng nghe giọng nói của bạn...'
                      : 'Nhập hoặc bấm micro để nói yêu cầu đặt khám, xem bác sĩ, xuất PDF...'
                }
                value={
                  voiceInput.isListening && voiceInput.interimText
                    ? `${inputValue ? `${inputValue} ` : ''}${voiceInput.interimText}`
                    : inputValue
                }
                maxLength={2000}
                disabled={!authReady || isSending || isStaffRole || voiceInput.isTranscribing}
                readOnly={voiceInput.isListening}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (inputValue.trim() && !isSending && !isStaffRole) {
                      void handleSendMessage(inputValue);
                    }
                  }
                }}
              />
              {!isStaffRole && voiceInput.isSupported && (
                <button
                  type="button"
                  className={`ai-voice-btn ${voiceInput.isListening ? 'is-listening' : ''} ${
                    voiceInput.isTranscribing ? 'is-busy' : ''
                  }`}
                  disabled={isSending || voiceInput.isTranscribing}
                  onClick={handleToggleMic}
                  aria-pressed={voiceInput.isListening}
                  aria-label={
                    voiceInput.isListening
                      ? 'Dừng ghi âm và thực hiện lệnh'
                      : 'Nói lệnh bằng giọng nói tiếng Việt'
                  }
                  title={
                    voiceInput.isListening
                      ? 'Bấm để dừng và gửi lệnh'
                      : 'Bấm để nói bằng giọng nói'
                  }
                >
                  {voiceInput.isTranscribing ? (
                    <Spinner animation="border" size="sm" />
                  ) : voiceInput.isListening ? (
                    <Square size={17} strokeWidth={2.3} fill="currentColor" aria-hidden="true" />
                  ) : (
                    <Mic size={20} strokeWidth={2} aria-hidden="true" />
                  )}
                </button>
              )}
              <button
                type="submit"
                className="ai-send-button"
                disabled={!authReady || !inputValue.trim() || isSending || isStaffRole || voiceInput.isListening || voiceInput.isTranscribing}
              >
                <span>Gửi</span>
                <ArrowUp size={16} strokeWidth={2.2} aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      </div>

      {/* Confirm Delete Thread Modal */}
      <Modal
        show={Boolean(threadToDelete)}
        onHide={() => (!deletingThread ? setThreadToDelete(null) : undefined)}
        centered
        size="sm"
      >
        <Modal.Header closeButton={!deletingThread}>
          <Modal.Title className="fs-6 fw-bold">Xóa cuộc trò chuyện</Modal.Title>
        </Modal.Header>
        <Modal.Body className="small">
          Bạn có chắc chắn muốn xóa hội thoại{' '}
          <strong>&ldquo;{threadToDelete?.title}&rdquo;</strong> không? Hành động này không thể hoàn tác.
        </Modal.Body>
        <Modal.Footer>
          <Button
            variant="outline-secondary"
            size="sm"
            disabled={deletingThread}
            onClick={() => setThreadToDelete(null)}
          >
            Hủy
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={deletingThread}
            onClick={() => void handleConfirmDeleteThread()}
          >
            {deletingThread ? (
              <>
                <Spinner animation="border" size="sm" className="me-1" /> Đang xóa...
              </>
            ) : (
              'Xóa hội thoại'
            )}
          </Button>
        </Modal.Footer>
      </Modal>

      {/* Reused Check-in QR Modal */}
      <CheckinQrModal
        show={Boolean(qrTarget)}
        onHide={() => setQrTarget(null)}
        appointment={qrTarget?.appointment ?? null}
        patientIndex={qrTarget?.patientIndex ?? 0}
        patientName={qrTarget?.patientName ?? ''}
        patientRelationship={qrTarget?.patientRelationship}
        slotLabel={qrTarget?.slotLabel ?? ''}
      />
    </div>
  );
}
