import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import {
  detectActiveHoliday,
  getUpcomingHoliday,
  isValidSeasonId,
  SEASON_THEMES,
  type SeasonId,
  type SeasonSelection,
  type SeasonThemeConfig,
} from '../utils/seasonalThemes';

const STORAGE_ENABLED_KEY = 'nano_clinic_seasonal_enabled_v1';
const STORAGE_SELECTION_KEY = 'nano_clinic_seasonal_selection_v1';

interface SeasonalContextValue {
  /** Currently displayed season config (either auto-detected holiday, manual selection, or upcoming default) */
  activeTheme: SeasonThemeConfig;
  /** User's selection: 'auto' or an explicit SeasonId preview */
  selection: SeasonSelection;
  /** Holiday auto-detected for today, or null if today is a normal day */
  autoDetectedHoliday: SeasonId | null;
  /** Whether the particle effect canvas is currently switched ON */
  enabled: boolean;
  /** Whether user OS prefers reduced motion */
  prefersReducedMotion: boolean;
  toggleEnabled: () => void;
  setEnabled: (next: boolean) => void;
  setSelection: (next: SeasonSelection) => void;
}

const SeasonalContext = createContext<SeasonalContextValue | null>(null);

function readReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function readInitialSelection(): SeasonSelection {
  if (typeof window !== 'undefined') {
    try {
      const urlSeason = new URLSearchParams(window.location.search).get('season');
      if (urlSeason === 'auto') return 'auto';
      if (isValidSeasonId(urlSeason)) return urlSeason;
    } catch {
      // Ignore invalid URL
    }
    try {
      const stored = localStorage.getItem(STORAGE_SELECTION_KEY);
      if (stored === 'auto' || isValidSeasonId(stored)) {
        return stored;
      }
    } catch {
      // Ignore storage access restrictions
    }
  }
  return 'auto';
}

function readInitialEnabled(autoHoliday: SeasonId | null, selection: SeasonSelection): boolean {
  if (typeof window !== 'undefined') {
    try {
      const urlSeason = new URLSearchParams(window.location.search).get('season');
      if (isValidSeasonId(urlSeason)) {
        return true;
      }
    } catch {
      // Ignore
    }
    try {
      const stored = localStorage.getItem(STORAGE_ENABLED_KEY);
      if (stored === 'true') return true;
      if (stored === 'false') return false;
    } catch {
      // Ignore
    }
  }
  if (readReducedMotion()) return false;
  // Auto-enable gracefully during an active holiday window (or explicit manual pick); default OFF on normal days
  return selection !== 'auto' || autoHoliday !== null;
}

export function SeasonalProvider({ children }: { children: ReactNode }) {
  const [autoDetectedHoliday] = useState<SeasonId | null>(() => detectActiveHoliday(new Date()));
  const [upcomingHoliday] = useState<SeasonId>(() => getUpcomingHoliday(new Date()));
  const [selection, setSelectionState] = useState<SeasonSelection>(readInitialSelection);
  const [enabled, setEnabledState] = useState<boolean>(() =>
    readInitialEnabled(autoDetectedHoliday, selection),
  );
  const [prefersReducedMotion, setPrefersReducedMotion] = useState<boolean>(readReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setPrefersReducedMotion(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const persistEnabled = useCallback((next: boolean) => {
    try {
      localStorage.setItem(STORAGE_ENABLED_KEY, String(next));
    } catch {
      // Ignore storage errors
    }
  }, []);

  const persistSelection = useCallback((next: SeasonSelection) => {
    try {
      localStorage.setItem(STORAGE_SELECTION_KEY, next);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const setEnabled = useCallback(
    (next: boolean) => {
      setEnabledState(next);
      persistEnabled(next);
    },
    [persistEnabled],
  );

  const toggleEnabled = useCallback(() => {
    setEnabledState((prev) => {
      const next = !prev;
      persistEnabled(next);
      return next;
    });
  }, [persistEnabled]);

  const setSelection = useCallback(
    (next: SeasonSelection) => {
      setSelectionState(next);
      persistSelection(next);
      if (next !== 'auto') {
        // Explicit holiday pick switches the effect ON immediately for preview
        setEnabledState(true);
        persistEnabled(true);
      } else {
        // Returning to calendar auto mode clears manual lock and follows today's holiday
        try {
          localStorage.removeItem(STORAGE_ENABLED_KEY);
        } catch {
          // Ignore storage errors
        }
        setEnabledState(autoDetectedHoliday !== null && !prefersReducedMotion);
      }
    },
    [autoDetectedHoliday, persistEnabled, persistSelection, prefersReducedMotion],
  );

  const activeSeasonId: SeasonId =
    selection === 'auto' ? (autoDetectedHoliday ?? upcomingHoliday) : selection;

  const value = useMemo<SeasonalContextValue>(
    () => ({
      activeTheme: SEASON_THEMES[activeSeasonId],
      selection,
      autoDetectedHoliday,
      enabled,
      prefersReducedMotion,
      toggleEnabled,
      setEnabled,
      setSelection,
    }),
    [
      activeSeasonId,
      selection,
      autoDetectedHoliday,
      enabled,
      prefersReducedMotion,
      toggleEnabled,
      setEnabled,
      setSelection,
    ],
  );

  return <SeasonalContext.Provider value={value}>{children}</SeasonalContext.Provider>;
}

export function useSeasonal(): SeasonalContextValue {
  const ctx = useContext(SeasonalContext);
  if (!ctx) {
    throw new Error('useSeasonal must be used inside SeasonalProvider');
  }
  return ctx;
}
