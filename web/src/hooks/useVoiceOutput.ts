import { useCallback, useEffect, useRef, useState } from 'react';
import { synthesizeAiVoice } from '../api/aiAgent';
import { cleanTextForSpeech, splitIntoNeuralTtsChunks } from '../utils/voiceCommands';

const MAX_BLOB_CACHE_ENTRIES = 40;

function splitIntoBrowserChunks(text: string, maxLen = 210): string[] {
  if (!text) return [];
  if (text.length <= maxLen) return [text];

  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  for (const sentence of sentences) {
    if (sentence.length > maxLen) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      const words = sentence.split(/\s+/);
      let part = '';
      for (const word of words) {
        if ((part ? `${part} ${word}` : word).length > maxLen) {
          if (part) chunks.push(part);
          part = word;
        } else {
          part = part ? `${part} ${word}` : word;
        }
      }
      if (part) chunks.push(part);
      continue;
    }

    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length > maxLen) {
      if (current) chunks.push(current);
      current = sentence;
    } else {
      current = candidate;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

/**
 * Returns a CONFIRMED high-quality female Vietnamese voice installed on the browser/OS
 * (Edge HoaiMy Natural, Apple Linh, Android Google Vietnamese).
 * Deliberately returns null when only male/ambiguous voices (like Windows Microsoft An) exist,
 * so those browsers seamlessly use Backend Female Neural TTS (Aoede/coral) instead.
 */
function pickConfirmedNativeFemaleVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (!voices.length) return null;
  const viVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('vi'));
  if (!viVoices.length) return null;

  // Prefer Microsoft HoaiMy Online (Natural) first (studio quality on Windows Edge)
  const hoaiMy = viVoices.find((v) => /hoaimy/i.test(v.name));
  if (hoaiMy) return hoaiMy;

  // Apple macOS/iOS Linh or Google Vietnamese (Android / Chrome with Google TTS)
  const otherConfirmedFemale = viVoices.find((v) =>
    /\blinh\b|google.*(tiếng việt|vietnam)|\bfemale\b|giọng nữ/i.test(v.name),
  );
  if (otherConfirmedFemale) return otherConfirmedFemale;

  return null;
}

/**
 * Offline/error fallback voice picker: prefers female/non-male Vietnamese voices, falling back to any vi voice.
 */
function pickFallbackVietnameseVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  const confirmed = pickConfirmedNativeFemaleVoice(voices);
  if (confirmed) return confirmed;

  const viVoices = voices.filter((v) => v.lang.toLowerCase().startsWith('vi'));
  if (!viVoices.length) return null;

  const nonMale = viVoices.find((v) => !/\ban\b|namminh|\bmale\b/i.test(v.name));
  return nonMale || viVoices[0];
}

export type SpeakOptions = {
  messageId?: string;
  rate?: number;
  onEnd?: () => void;
};

export function useVoiceOutput() {
  const hasSpeechSynthesis =
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined';
  const hasAudioElement = typeof window !== 'undefined' && typeof Audio !== 'undefined';
  const isSupported = hasAudioElement || hasSpeechSynthesis;

  const [isLoading, setIsLoading] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);

  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const sequenceRef = useRef(0);
  const abortControllersRef = useRef<Set<AbortController>>(new Set());
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeBlobUrlRef = useRef<string | null>(null);
  const blobCacheRef = useRef<Map<string, Blob>>(new Map());

  const releaseActiveAudio = useCallback(() => {
    for (const controller of abortControllersRef.current) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors
      }
    }
    abortControllersRef.current.clear();

    if (audioRef.current) {
      const audio = audioRef.current;
      audioRef.current = null;
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
        audio.src = '';
      } catch {
        // Ignore cleanup errors
      }
    }
    if (activeBlobUrlRef.current) {
      window.URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!hasSpeechSynthesis) return;
    const synth = window.speechSynthesis;

    const refreshVoices = () => {
      voicesRef.current = synth.getVoices() || [];
    };

    refreshVoices();
    synth.addEventListener?.('voiceschanged', refreshVoices);

    return () => {
      sequenceRef.current += 1;
      releaseActiveAudio();
      synth.removeEventListener?.('voiceschanged', refreshVoices);
      try {
        synth.cancel();
      } catch {
        // Ignore browser cancel errors on unmount
      }
    };
  }, [hasSpeechSynthesis, releaseActiveAudio]);

  useEffect(() => {
    return () => {
      sequenceRef.current += 1;
      releaseActiveAudio();
    };
  }, [releaseActiveAudio]);

  const stop = useCallback(() => {
    sequenceRef.current += 1;
    releaseActiveAudio();
    setIsLoading(false);
    setIsSpeaking(false);
    setSpeakingMessageId(null);
    if (hasSpeechSynthesis) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
  }, [hasSpeechSynthesis, releaseActiveAudio]);

  const speakWithBrowserVoice = useCallback(
    (
      cleanedText: string,
      mySeq: number,
      forcedVoice: SpeechSynthesisVoice | null,
      options?: SpeakOptions,
    ) => {
      if (!hasSpeechSynthesis || sequenceRef.current !== mySeq) {
        if (sequenceRef.current === mySeq) {
          setIsLoading(false);
          setIsSpeaking(false);
          setSpeakingMessageId(null);
          options?.onEnd?.();
        }
        return;
      }

      const synth = window.speechSynthesis;
      try {
        synth.cancel();
      } catch {
        // Ignore
      }

      const chunks = splitIntoBrowserChunks(cleanedText, 210);
      if (!chunks.length) {
        setIsLoading(false);
        setIsSpeaking(false);
        setSpeakingMessageId(null);
        options?.onEnd?.();
        return;
      }

      if (!voicesRef.current.length) {
        voicesRef.current = synth.getVoices() || [];
      }
      const viVoice = forcedVoice || pickFallbackVietnameseVoice(voicesRef.current);
      const speechRate = options?.rate ?? 0.94;

      setIsLoading(false);
      setIsSpeaking(true);
      setSpeakingMessageId(options?.messageId ?? null);

      const speakChunkAt = (index: number) => {
        if (sequenceRef.current !== mySeq) return;
        if (index >= chunks.length) {
          setIsSpeaking(false);
          setSpeakingMessageId(null);
          options?.onEnd?.();
          return;
        }

        const utterance = new SpeechSynthesisUtterance(chunks[index]);
        utterance.lang = viVoice?.lang || 'vi-VN';
        if (viVoice) {
          utterance.voice = viVoice;
        }
        utterance.rate = speechRate;
        utterance.pitch = 1.02;

        utterance.onend = () => {
          if (sequenceRef.current !== mySeq) return;
          speakChunkAt(index + 1);
        };

        utterance.onerror = () => {
          if (sequenceRef.current !== mySeq) return;
          setIsSpeaking(false);
          setSpeakingMessageId(null);
          options?.onEnd?.();
        };

        try {
          synth.speak(utterance);
        } catch {
          if (sequenceRef.current !== mySeq) return;
          setIsSpeaking(false);
          setSpeakingMessageId(null);
          options?.onEnd?.();
        }
      };

      speakChunkAt(0);
    },
    [hasSpeechSynthesis],
  );

  const fetchOrGetCachedChunk = useCallback((chunkText: string): Promise<Blob> => {
    const cached = blobCacheRef.current.get(chunkText);
    if (cached) {
      blobCacheRef.current.delete(chunkText);
      blobCacheRef.current.set(chunkText, cached);
      return Promise.resolve(cached);
    }

    const controller = new AbortController();
    abortControllersRef.current.add(controller);

    return synthesizeAiVoice(chunkText, controller.signal)
      .then((blob) => {
        abortControllersRef.current.delete(controller);
        if (!blob || blob.size < 100) {
          throw new Error('Empty audio payload');
        }
        if (blobCacheRef.current.size >= MAX_BLOB_CACHE_ENTRIES) {
          const oldestKey = blobCacheRef.current.keys().next().value;
          if (oldestKey) blobCacheRef.current.delete(oldestKey);
        }
        blobCacheRef.current.set(chunkText, blob);
        return blob;
      })
      .catch((err) => {
        abortControllersRef.current.delete(controller);
        throw err;
      });
  }, []);

  const speak = useCallback(
    (rawText: string, options?: SpeakOptions) => {
      const cleaned = cleanTextForSpeech(rawText);
      if (!isSupported || !cleaned) {
        options?.onEnd?.();
        return;
      }

      sequenceRef.current += 1;
      const mySeq = sequenceRef.current;

      releaseActiveAudio();
      if (hasSpeechSynthesis) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // Ignore
        }
      }

      // Fast-Path (Combo 2): If browser/OS already provides a confirmed natural female Vietnamese voice
      // (e.g. Microsoft HoaiMy on Edge, Linh on Apple, Google Vietnamese on Android), play instantly (~0.2s)
      if (hasSpeechSynthesis) {
        if (!voicesRef.current.length) {
          voicesRef.current = window.speechSynthesis.getVoices() || [];
        }
        const nativeFemale = pickConfirmedNativeFemaleVoice(voicesRef.current);
        if (nativeFemale) {
          speakWithBrowserVoice(cleaned, mySeq, nativeFemale, options);
          return;
        }
      }

      if (!hasAudioElement) {
        speakWithBrowserVoice(cleaned, mySeq, null, options);
        return;
      }

      // Pipelined Neural TTS (Combo 1): Split into a concise Chunk 0 (fast start) + larger follow-up chunks,
      // prefetching Chunk N+1 in parallel while Chunk N is speaking out loud!
      const chunks = splitIntoNeuralTtsChunks(cleaned);
      if (!chunks.length) {
        options?.onEnd?.();
        return;
      }

      const chunkPromises = new Map<number, Promise<Blob>>();
      const ensureChunkRequested = (idx: number): Promise<Blob> | null => {
        if (idx < 0 || idx >= chunks.length) return null;
        let existing = chunkPromises.get(idx);
        if (!existing) {
          existing = fetchOrGetCachedChunk(chunks[idx]);
          // Prevent unhandled rejection noise when prefetched chunk is cancelled or fails before being awaited
          existing.catch(() => {});
          chunkPromises.set(idx, existing);
        }
        return existing;
      };

      const playAudioBlobOnce = (audioBlob: Blob): Promise<void> =>
        new Promise((resolve, reject) => {
          if (sequenceRef.current !== mySeq) {
            resolve();
            return;
          }

          if (activeBlobUrlRef.current) {
            window.URL.revokeObjectURL(activeBlobUrlRef.current);
            activeBlobUrlRef.current = null;
          }

          const blobUrl = window.URL.createObjectURL(audioBlob);
          activeBlobUrlRef.current = blobUrl;

          const audio = new Audio(blobUrl);
          audioRef.current = audio;

          const detach = () => {
            audio.onended = null;
            audio.onerror = null;
            if (audioRef.current === audio) {
              audioRef.current = null;
            }
            if (activeBlobUrlRef.current === blobUrl) {
              window.URL.revokeObjectURL(blobUrl);
              activeBlobUrlRef.current = null;
            }
          };

          audio.onended = () => {
            detach();
            resolve();
          };

          audio.onerror = () => {
            detach();
            reject(new Error('Audio playback error'));
          };

          const playResult = audio.play();
          if (playResult && typeof playResult.catch === 'function') {
            playResult.catch((err) => {
              detach();
              reject(err);
            });
          }
        });

      const runPipeline = async () => {
        const firstIsCached = blobCacheRef.current.has(chunks[0]);
        setSpeakingMessageId(options?.messageId ?? null);
        if (!firstIsCached) {
          setIsLoading(true);
          setIsSpeaking(false);
        }

        // Kick off Chunk 0 immediately
        ensureChunkRequested(0);

        for (let idx = 0; idx < chunks.length; idx += 1) {
          if (sequenceRef.current !== mySeq) return;

          const promise = ensureChunkRequested(idx);
          if (!promise) break;

          let blob: Blob;
          try {
            blob = await promise;
          } catch {
            if (sequenceRef.current !== mySeq) return;
            // Fallback cleanly to browser voice for the remaining unread portion
            const remaining = chunks.slice(idx).join(' ');
            speakWithBrowserVoice(remaining, mySeq, null, options);
            return;
          }

          if (sequenceRef.current !== mySeq) return;

          // Prefetch next chunk in background while current chunk plays!
          if (idx + 1 < chunks.length) {
            ensureChunkRequested(idx + 1);
          }

          setIsLoading(false);
          setIsSpeaking(true);
          setSpeakingMessageId(options?.messageId ?? null);

          try {
            await playAudioBlobOnce(blob);
          } catch {
            if (sequenceRef.current !== mySeq) return;
            const remaining = chunks.slice(idx).join(' ');
            speakWithBrowserVoice(remaining, mySeq, null, options);
            return;
          }
        }

        if (sequenceRef.current !== mySeq) return;
        setIsLoading(false);
        setIsSpeaking(false);
        setSpeakingMessageId(null);
        options?.onEnd?.();
      };

      void runPipeline();
    },
    [
      fetchOrGetCachedChunk,
      hasAudioElement,
      hasSpeechSynthesis,
      isSupported,
      releaseActiveAudio,
      speakWithBrowserVoice,
    ],
  );

  return {
    isSupported,
    isLoading,
    isSpeaking,
    speakingMessageId,
    speak,
    stop,
  };
}
