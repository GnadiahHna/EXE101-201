import { useCallback, useEffect, useRef, useState } from 'react';
import { transcribeAiVoice } from '../api/aiAgent';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

declare global {
  interface Window {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  }
}

export type VoiceInputStatus = 'idle' | 'listening' | 'transcribing';
export type VoiceEngineType = 'web-speech' | 'backend-stt';

export type UseVoiceInputOptions = {
  lang?: string;
  /** Milliseconds of silence after speech before auto-finishing (elderly-friendly default: 2600ms) */
  silenceMs?: number;
  /** Milliseconds of silence with zero speech before stopping (default: 8500ms) */
  noSpeechTimeoutMs?: number;
  /** Hard safety limit in seconds (default: 60s) */
  maxDurationSeconds?: number;
  /** Preferred engine: 'auto' uses Web Speech when available and falls back seamlessly to Backend AI STT */
  preferredEngine?: 'auto' | VoiceEngineType;
  onFinalTranscript: (transcript: string, engine: VoiceEngineType) => void;
  onError?: (message: string) => void;
};

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function canUseMediaRecorder(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  return (
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined'
  );
}

function pickBestAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

function mapVoiceErrorToVietnamese(code: string, fallbackMessage?: string): string {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Trình duyệt chưa cho phép dùng micro. Bạn hãy bấm vào biểu tượng ổ khóa trên thanh địa chỉ rồi chọn "Cho phép Micro" nhé.';
    case 'audio-capture':
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Không tìm thấy micro trên thiết bị. Vui lòng kiểm tra tai nghe hoặc micro rồi thử lại.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Micro đang được một ứng dụng khác sử dụng. Vui lòng đóng ứng dụng đó rồi thử lại.';
    case 'no-speech':
      return 'Chưa nghe thấy giọng nói. Bạn hãy đưa micro gần hơn và nói rõ nhé.';
    case 'network':
      return 'Kết nối nhận diện giọng nói của trình duyệt tạm gián đoạn.';
    case 'insecure-context':
      return 'Tính năng micro yêu cầu kết nối bảo mật (HTTPS) hoặc chạy trên localhost.';
    default:
      return fallbackMessage || 'Không thể ghi âm giọng nói lúc này. Vui lòng thử lại.';
  }
}

export function useVoiceInput(options: UseVoiceInputOptions) {
  const {
    lang = 'vi-VN',
    silenceMs = 2600,
    noSpeechTimeoutMs = 8500,
    maxDurationSeconds = 60,
    preferredEngine = 'auto',
    onFinalTranscript,
    onError,
  } = options;

  const hasWebSpeech = Boolean(getSpeechRecognitionCtor());
  const hasRecorder = canUseMediaRecorder();
  const isSupported = hasWebSpeech || hasRecorder;

  const [status, setStatus] = useState<VoiceInputStatus>('idle');
  const [activeEngine, setActiveEngine] = useState<VoiceEngineType | null>(null);
  const [interimText, setInterimText] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const onFinalRef = useRef(onFinalTranscript);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onFinalRef.current = onFinalTranscript;
    onErrorRef.current = onError;
  }, [onFinalTranscript, onError]);

  // Active runtime refs (always cleaned up on stop/cancel/unmount)
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const silenceTimerRef = useRef<number | null>(null);
  const elapsedTimerRef = useRef<number | null>(null);
  const maxDurationTimerRef = useRef<number | null>(null);

  const finalTranscriptRef = useRef('');
  const interimTranscriptRef = useRef('');
  const chunksRef = useRef<Blob[]>([]);
  const cancelledRef = useRef(false);
  const hasDetectedSpeechRef = useRef(false);
  const sessionSeqRef = useRef(0);
  const statusRef = useRef<VoiceInputStatus>('idle');

  const updateStatus = useCallback((next: VoiceInputStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (elapsedTimerRef.current !== null) {
      window.clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
    if (maxDurationTimerRef.current !== null) {
      window.clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const releaseAudioHardware = useCallback(() => {
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track cleanup errors
        }
      }
      mediaStreamRef.current = null;
    }
    if (audioContextRef.current) {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => {});
      }
    }
    setAudioLevel(0);
  }, []);

  const cleanupAll = useCallback(() => {
    clearTimers();

    if (recognitionRef.current) {
      const rec = recognitionRef.current;
      recognitionRef.current = null;
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore
      }
    }

    if (mediaRecorderRef.current) {
      const mr = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      mr.ondataavailable = null;
      mr.onstop = null;
      mr.onerror = null;
      if (mr.state !== 'inactive') {
        try {
          mr.stop();
        } catch {
          // Ignore
        }
      }
    }

    releaseAudioHardware();
    chunksRef.current = [];
    finalTranscriptRef.current = '';
    interimTranscriptRef.current = '';
    hasDetectedSpeechRef.current = false;
  }, [clearTimers, releaseAudioHardware]);

  useEffect(() => {
    return () => {
      sessionSeqRef.current += 1;
      cancelledRef.current = true;
      cleanupAll();
    };
  }, [cleanupAll]);

  const reportError = useCallback((msg: string) => {
    setErrorMessage(msg);
    onErrorRef.current?.(msg);
  }, []);

  const startElapsedAndMaxTimers = useCallback(
    (onTimeout: () => void) => {
      setElapsedSeconds(0);
      const startedAt = Date.now();
      elapsedTimerRef.current = window.setInterval(() => {
        setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
      }, 250);

      maxDurationTimerRef.current = window.setTimeout(() => {
        onTimeout();
      }, maxDurationSeconds * 1000);
    },
    [maxDurationSeconds],
  );

  // --- Engine 2: MediaRecorder -> Backend Hybrid AI STT ---
  const startBackendStt = useCallback(async () => {
    if (!canUseMediaRecorder()) {
      reportError('Trình duyệt hiện tại không hỗ trợ ghi âm micro.');
      return;
    }

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      reportError(mapVoiceErrorToVietnamese('insecure-context'));
      return;
    }

    const mySession = ++sessionSeqRef.current;
    cancelledRef.current = false;
    hasDetectedSpeechRef.current = false;
    chunksRef.current = [];
    setErrorMessage(null);
    setInterimText('');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });

      if (sessionSeqRef.current !== mySession || cancelledRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      mediaStreamRef.current = stream;

      const mimeType = pickBestAudioMimeType();
      const recorderOptions: MediaRecorderOptions = {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 24000,
      };
      const recorder = new MediaRecorder(stream, recorderOptions);
      mediaRecorderRef.current = recorder;

      setActiveEngine('backend-stt');
      updateStatus('listening');

      // Setup Web Audio API AnalyserNode for live waveform & automatic silence detection
      let lastLoudAt = Date.now();
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          audioContextRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
          const dataArray = new Uint8Array(analyser.fftSize);

          const monitorVolume = () => {
            if (sessionSeqRef.current !== mySession || statusRef.current !== 'listening') {
              return;
            }
            analyser.getByteTimeDomainData(dataArray);
            let sumSquares = 0;
            for (let i = 0; i < dataArray.length; i += 1) {
              const normalized = (dataArray[i] - 128) / 128;
              sumSquares += normalized * normalized;
            }
            const rms = Math.sqrt(sumSquares / dataArray.length);
            const scaled = Math.min(1, rms * 6.5);
            setAudioLevel(scaled);

            const now = Date.now();
            if (rms > 0.018) {
              hasDetectedSpeechRef.current = true;
              lastLoudAt = now;
            } else {
              const silentFor = now - lastLoudAt;
              const threshold = hasDetectedSpeechRef.current ? silenceMs : noSpeechTimeoutMs;
              if (silentFor >= threshold && mediaRecorderRef.current?.state === 'recording') {
                mediaRecorderRef.current.stop();
                return;
              }
            }

            rafRef.current = window.requestAnimationFrame(monitorVolume);
          };

          rafRef.current = window.requestAnimationFrame(monitorVolume);
        }
      } catch {
        // AudioContext is optional UI enhancement; recording still works without it
      }

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          chunksRef.current.push(ev.data);
        }
      };

      recorder.onerror = () => {
        if (sessionSeqRef.current !== mySession) return;
        cleanupAll();
        updateStatus('idle');
        setActiveEngine(null);
        reportError('Ghi âm bị gián đoạn. Bạn vui lòng thử lại nhé.');
      };

      recorder.onstop = async () => {
        if (sessionSeqRef.current !== mySession) return;
        clearTimers();
        releaseAudioHardware();
        mediaRecorderRef.current = null;

        if (cancelledRef.current) {
          chunksRef.current = [];
          updateStatus('idle');
          setActiveEngine(null);
          return;
        }

        const recordedType = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: recordedType });
        chunksRef.current = [];

        if (blob.size < 150) {
          updateStatus('idle');
          setActiveEngine(null);
          reportError('Chưa thu được giọng nói. Bạn hãy nói rõ hơn gần micro nhé.');
          return;
        }

        updateStatus('transcribing');
        try {
          const res = await transcribeAiVoice(blob);
          if (sessionSeqRef.current !== mySession || cancelledRef.current) return;

          const text = String(res?.text || '').trim();
          updateStatus('idle');
          setActiveEngine(null);

          if (!text) {
            reportError('Chưa nghe rõ lời nói. Bạn vui lòng thử nói lại gần micro hơn nhé.');
            return;
          }

          onFinalRef.current(text, 'backend-stt');
        } catch (err) {
          if (sessionSeqRef.current !== mySession || cancelledRef.current) return;
          updateStatus('idle');
          setActiveEngine(null);
          const msg =
            err instanceof Error
              ? err.message
              : 'Không thể chuyển giọng nói thành văn bản lúc này. Vui lòng thử lại.';
          reportError(msg);
        }
      };

      recorder.start(250);

      startElapsedAndMaxTimers(() => {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
          mediaRecorderRef.current.stop();
        }
      });
    } catch (err) {
      if (sessionSeqRef.current !== mySession) return;
      cleanupAll();
      updateStatus('idle');
      setActiveEngine(null);
      const errName = (err as { name?: string })?.name || '';
      const errMsg = err instanceof Error ? err.message : undefined;
      reportError(mapVoiceErrorToVietnamese(errName, errMsg));
    }
  }, [
    cleanupAll,
    clearTimers,
    noSpeechTimeoutMs,
    releaseAudioHardware,
    reportError,
    silenceMs,
    startElapsedAndMaxTimers,
    updateStatus,
  ]);

  // --- Engine 1: Browser Web Speech API (real-time vi-VN) with automatic fallback ---
  const startWebSpeech = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      void startBackendStt();
      return;
    }

    if (typeof window !== 'undefined' && !window.isSecureContext) {
      reportError(mapVoiceErrorToVietnamese('insecure-context'));
      return;
    }

    const mySession = ++sessionSeqRef.current;
    cancelledRef.current = false;
    hasDetectedSpeechRef.current = false;
    finalTranscriptRef.current = '';
    interimTranscriptRef.current = '';
    setErrorMessage(null);
    setInterimText('');

    const recognition = new Ctor();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognitionRef.current = recognition;

    const armSilenceTimer = (delayMs: number) => {
      if (silenceTimerRef.current !== null) {
        window.clearTimeout(silenceTimerRef.current);
      }
      silenceTimerRef.current = window.setTimeout(() => {
        if (sessionSeqRef.current !== mySession) return;
        try {
          recognition.stop();
        } catch {
          // Ignore
        }
      }, delayMs);
    };

    let shouldFallbackToBackend = false;

    recognition.onstart = () => {
      if (sessionSeqRef.current !== mySession) return;
      setActiveEngine('web-speech');
      updateStatus('listening');
      setAudioLevel(0.35);
      armSilenceTimer(noSpeechTimeoutMs);
      startElapsedAndMaxTimers(() => {
        try {
          recognition.stop();
        } catch {
          // Ignore
        }
      });
    };

    recognition.onresult = (event) => {
      if (sessionSeqRef.current !== mySession || cancelledRef.current) return;

      let committed = '';
      let interim = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const res = event.results[i];
        const part = res?.[0]?.transcript || '';
        if (res?.isFinal) {
          committed += `${part} `;
        } else {
          interim += part;
        }
      }

      finalTranscriptRef.current = committed.trim();
      interimTranscriptRef.current = interim.trim();
      const combined = `${finalTranscriptRef.current} ${interimTranscriptRef.current}`.trim();
      setInterimText(combined);

      if (combined) {
        hasDetectedSpeechRef.current = true;
        setAudioLevel(0.75);
        armSilenceTimer(silenceMs);
      }
    };

    recognition.onerror = (event) => {
      if (sessionSeqRef.current !== mySession || cancelledRef.current) return;
      const code = event?.error || '';
      if (code === 'aborted') return;

      // Seamless automatic failover to Backend AI STT when browser speech service fails
      if ((code === 'network' || code === 'service-not-allowed') && canUseMediaRecorder() && preferredEngine === 'auto') {
        shouldFallbackToBackend = true;
        return;
      }

      if (code === 'no-speech') {
        if (!finalTranscriptRef.current && !interimTranscriptRef.current) {
          reportError(mapVoiceErrorToVietnamese('no-speech'));
        }
        return;
      }

      cancelledRef.current = true;
      reportError(mapVoiceErrorToVietnamese(code));
    };

    recognition.onend = () => {
      if (sessionSeqRef.current !== mySession) return;
      const captured = `${finalTranscriptRef.current} ${interimTranscriptRef.current}`
        .replace(/\s+/g, ' ')
        .trim();

      clearTimers();
      recognitionRef.current = null;
      setAudioLevel(0);

      if (shouldFallbackToBackend && !cancelledRef.current) {
        updateStatus('idle');
        setActiveEngine(null);
        void startBackendStt();
        return;
      }

      setInterimText('');
      updateStatus('idle');
      setActiveEngine(null);

      if (!cancelledRef.current && captured) {
        onFinalRef.current(captured, 'web-speech');
      }
    };

    try {
      recognition.start();
    } catch {
      cleanupAll();
      if (canUseMediaRecorder() && preferredEngine === 'auto') {
        void startBackendStt();
      } else {
        reportError('Không thể khởi động micro. Vui lòng tải lại trang hoặc kiểm tra quyền micro.');
      }
    }
  }, [
    cleanupAll,
    clearTimers,
    lang,
    noSpeechTimeoutMs,
    preferredEngine,
    reportError,
    silenceMs,
    startBackendStt,
    startElapsedAndMaxTimers,
    updateStatus,
  ]);

  const startListening = useCallback(
    (overrideEngine?: 'auto' | VoiceEngineType) => {
      if (statusRef.current !== 'idle') return;
      const target = overrideEngine ?? preferredEngine;
      if (target === 'backend-stt') {
        void startBackendStt();
        return;
      }
      if (target === 'web-speech' || (target === 'auto' && getSpeechRecognitionCtor())) {
        startWebSpeech();
        return;
      }
      void startBackendStt();
    },
    [preferredEngine, startBackendStt, startWebSpeech],
  );

  const stopListening = useCallback(() => {
    if (statusRef.current !== 'listening') return;
    clearTimers();
    cancelledRef.current = false;

    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // Fallback cleanup if stop fails
        cleanupAll();
        updateStatus('idle');
        setActiveEngine(null);
      }
      return;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        cleanupAll();
        updateStatus('idle');
        setActiveEngine(null);
      }
    }
  }, [cleanupAll, clearTimers, updateStatus]);

  const cancelListening = useCallback(() => {
    cancelledRef.current = true;
    sessionSeqRef.current += 1;
    cleanupAll();
    setInterimText('');
    setElapsedSeconds(0);
    setErrorMessage(null);
    updateStatus('idle');
    setActiveEngine(null);
  }, [cleanupAll, updateStatus]);

  const clearError = useCallback(() => {
    setErrorMessage(null);
  }, []);

  return {
    isSupported,
    hasWebSpeech,
    hasRecorder,
    status,
    isListening: status === 'listening',
    isTranscribing: status === 'transcribing',
    activeEngine,
    interimText,
    elapsedSeconds,
    audioLevel,
    errorMessage,
    startListening,
    stopListening,
    cancelListening,
    clearError,
  };
}
