export type SeasonId =
  | 'christmas'
  | 'new_year'
  | 'tet'
  | 'doctors_day'
  | 'womens_day'
  | 'mid_autumn'
  | 'national_day'
  | 'autumn';

export type SeasonSelection = 'auto' | SeasonId;

export type SeasonIconName =
  | 'snowflake'
  | 'sparkles'
  | 'flower2'
  | 'heart-pulse'
  | 'flower'
  | 'lantern'
  | 'star'
  | 'leaf';

export interface SeasonThemeConfig {
  id: SeasonId;
  /** Short toggle label shown inside the floating pill (e.g. "Tuyết rơi") */
  toggleLabel: string;
  /** Full Vietnamese holiday title shown in the selector menu */
  holidayName: string;
  /** Short date window description */
  dateHint: string;
  /** Subtle clinic greeting tooltip */
  greeting: string;
  icon: SeasonIconName;
  /** Accent color for active switch track & icon */
  accent: string;
  /** Soft glow color for switch/badge */
  accentGlow: string;
}

export const SEASON_THEMES: Record<SeasonId, SeasonThemeConfig> = {
  christmas: {
    id: 'christmas',
    toggleLabel: 'Tuyết rơi',
    holidayName: 'Giáng sinh',
    dateHint: '15/12 – 26/12',
    greeting: 'Chúc bạn một mùa Giáng sinh an lành và khỏe mạnh!',
    icon: 'snowflake',
    accent: '#5aa9ff',
    accentGlow: 'rgba(90, 169, 255, 0.35)',
  },
  new_year: {
    id: 'new_year',
    toggleLabel: 'Pháo hoa',
    holidayName: 'Tết Dương lịch',
    dateHint: '29/12 – 03/01',
    greeting: 'Chúc mừng Năm Mới dồi dào sức khỏe và bình an!',
    icon: 'sparkles',
    accent: '#f59e0b',
    accentGlow: 'rgba(245, 158, 11, 0.34)',
  },
  tet: {
    id: 'tet',
    toggleLabel: 'Hoa mai & đào',
    holidayName: 'Tết Nguyên Đán',
    dateHint: '20 Chạp – Mùng 10 ÂL',
    greeting: 'Chúc mừng Năm Mới — An Khang, Thịnh Vượng, Vạn Sự Như Ý!',
    icon: 'flower2',
    accent: '#f472b6',
    accentGlow: 'rgba(244, 114, 182, 0.34)',
  },
  doctors_day: {
    id: 'doctors_day',
    toggleLabel: 'Tri ân 27/02',
    holidayName: 'Ngày Thầy thuốc VN',
    dateHint: '24/02 – 28/02',
    greeting: 'Tri ân đội ngũ y bác sĩ nhân Ngày Thầy thuốc Việt Nam 27/02!',
    icon: 'heart-pulse',
    accent: '#10b981',
    accentGlow: 'rgba(16, 185, 129, 0.34)',
  },
  womens_day: {
    id: 'womens_day',
    toggleLabel: 'Cánh hoa rơi',
    holidayName: '8/3 & 20/10',
    dateHint: '06–09/03 & 18–21/10',
    greeting: 'Chúc một nửa thế giới luôn rạng rỡ, hạnh phúc và khỏe mạnh!',
    icon: 'flower',
    accent: '#ec4899',
    accentGlow: 'rgba(236, 72, 153, 0.34)',
  },
  mid_autumn: {
    id: 'mid_autumn',
    toggleLabel: 'Đèn hoa đăng',
    holidayName: 'Tết Trung Thu',
    dateHint: '10/08 – 16/08 ÂL',
    greeting: 'Chúc gia đình một mùa Trung Thu sum vầy và ấm áp!',
    icon: 'lantern',
    accent: '#fb923c',
    accentGlow: 'rgba(251, 146, 60, 0.36)',
  },
  national_day: {
    id: 'national_day',
    toggleLabel: 'Sao vàng',
    holidayName: 'Lễ 30/4 & 02/9',
    dateHint: '28/4–02/5 & 30/8–03/9',
    greeting: 'Chào mừng ngày lễ lớn của dân tộc — Kính chúc kỳ nghỉ an toàn!',
    icon: 'star',
    accent: '#ef4444',
    accentGlow: 'rgba(239, 68, 68, 0.34)',
  },
  autumn: {
    id: 'autumn',
    toggleLabel: 'Lá thu rơi',
    holidayName: 'Mùa thu',
    dateHint: '24/10 – 02/11',
    greeting: 'Giao mùa nhớ giữ ấm và chăm sóc sức khỏe cùng Nano Clinic!',
    icon: 'leaf',
    accent: '#ea580c',
    accentGlow: 'rgba(234, 88, 12, 0.34)',
  },
};

export const SEASON_ORDER: SeasonId[] = [
  'christmas',
  'new_year',
  'tet',
  'doctors_day',
  'womens_day',
  'mid_autumn',
  'national_day',
  'autumn',
];

/**
 * Accurate Vietnamese Lunar New Year (Mùng 1 Tết, GMT+7) solar dates for 2025–2035.
 * Each entry is [month (1-12), day (1-31)] of Mùng 1 Tết.
 */
const LUNAR_NEW_YEAR_DATES: Record<number, [number, number]> = {
  2025: [1, 29],
  2026: [2, 17],
  2027: [2, 6],
  2028: [1, 26],
  2029: [2, 13],
  2030: [2, 3],
  2031: [1, 23],
  2032: [2, 11],
  2033: [1, 31],
  2034: [2, 19],
  2035: [2, 8],
};

/**
 * Accurate Vietnamese Mid-Autumn Festival (Rằm tháng 8, 15/08 ÂL, GMT+7) solar dates for 2025–2035.
 */
const MID_AUTUMN_DATES: Record<number, [number, number]> = {
  2025: [10, 6],
  2026: [9, 25],
  2027: [9, 15],
  2028: [10, 3],
  2029: [9, 22],
  2030: [9, 12],
  2031: [10, 1],
  2032: [9, 19],
  2033: [9, 8],
  2034: [9, 27],
  2035: [9, 16],
};

function toDayStamp(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function getVietnamYmd(date: Date): { year: number; month: number; day: number } {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const year = Number(parts.find((p) => p.type === 'year')?.value);
    const month = Number(parts.find((p) => p.type === 'month')?.value);
    const day = Number(parts.find((p) => p.type === 'day')?.value);
    if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
      return { year, month, day };
    }
  } catch {
    // Fallback to local clock
  }
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
  };
}

export function isValidSeasonId(value: string | null | undefined): value is SeasonId {
  if (!value) return false;
  return Object.prototype.hasOwnProperty.call(SEASON_THEMES, value);
}

/**
 * Keep clinical doctor and receptionist workflow screens completely distraction-free,
 * while preserving the public `/doctors` directory and all patient/guest pages.
 */
export function isClinicalStaffRoute(pathname: string): boolean {
  const normalized = pathname.toLowerCase().replace(/\/+$/, '');
  return (
    normalized === '/doctor' ||
    normalized.startsWith('/doctor/') ||
    normalized === '/receptionist' ||
    normalized.startsWith('/receptionist/')
  );
}

/**
 * Detect if the given date (Vietnam timezone) falls inside one of the 8 major holiday windows.
 * Returns null on regular non-holiday days.
 */
export function detectActiveHoliday(date: Date = new Date()): SeasonId | null {
  const { year, month, day } = getVietnamYmd(date);
  const todayStamp = toDayStamp(year, month, day);

  // 1. Tết Nguyên Đán: 10 days before Mùng 1 (20 Chạp) through 9 days after Mùng 1 (Mùng 10)
  for (const checkYear of [year, year + 1]) {
    const tet = LUNAR_NEW_YEAR_DATES[checkYear];
    if (tet) {
      const tetStamp = toDayStamp(checkYear, tet[0], tet[1]);
      if (todayStamp >= tetStamp - 10 && todayStamp <= tetStamp + 9) {
        return 'tet';
      }
    }
  }

  // 2. Giáng sinh: 15/12 – 26/12
  if (month === 12 && day >= 15 && day <= 26) {
    return 'christmas';
  }

  // 3. Tết Dương lịch: 29/12 – 03/01
  if ((month === 12 && day >= 29) || (month === 1 && day <= 3)) {
    return 'new_year';
  }

  // 4. Ngày Thầy thuốc Việt Nam: 24/02 – 28/02
  if (month === 2 && day >= 24 && day <= 28) {
    return 'doctors_day';
  }

  // 5. Quốc tế Phụ nữ (06/03 – 09/03) & Phụ nữ Việt Nam (18/10 – 21/10)
  if ((month === 3 && day >= 6 && day <= 9) || (month === 10 && day >= 18 && day <= 21)) {
    return 'womens_day';
  }

  // 6. Tết Trung Thu: 5 days before Rằm tháng 8 (10/08 ÂL) through 1 day after (16/08 ÂL)
  const midAutumn = MID_AUTUMN_DATES[year];
  if (midAutumn) {
    const midStamp = toDayStamp(year, midAutumn[0], midAutumn[1]);
    if (todayStamp >= midStamp - 5 && todayStamp <= midStamp + 1) {
      return 'mid_autumn';
    }
  }

  // 7. Lễ 30/04 – 01/05 (28/04 – 02/05) & Quốc khánh 02/09 (30/08 – 03/09)
  if (
    (month === 4 && day >= 28) ||
    (month === 5 && day <= 2) ||
    (month === 8 && day >= 30) ||
    (month === 9 && day <= 3)
  ) {
    return 'national_day';
  }

  // 8. Mùa thu: 24/10 – 02/11
  if ((month === 10 && day >= 24) || (month === 11 && day <= 2)) {
    return 'autumn';
  }

  return null;
}

/**
 * Pick the nearest upcoming holiday when today is a regular non-holiday day
 * so the bottom-corner widget always displays a sensible default option to toggle/preview.
 */
export function getUpcomingHoliday(date: Date = new Date()): SeasonId {
  const { year, month, day } = getVietnamYmd(date);
  const todayStamp = toDayStamp(year, month, day);

  const candidates: Array<{ id: SeasonId; stamp: number }> = [];
  for (const y of [year, year + 1]) {
    const tet = LUNAR_NEW_YEAR_DATES[y];
    if (tet) candidates.push({ id: 'tet', stamp: toDayStamp(y, tet[0], tet[1]) });
    candidates.push({ id: 'doctors_day', stamp: toDayStamp(y, 2, 27) });
    candidates.push({ id: 'womens_day', stamp: toDayStamp(y, 3, 8) });
    candidates.push({ id: 'national_day', stamp: toDayStamp(y, 4, 30) });
    candidates.push({ id: 'national_day', stamp: toDayStamp(y, 9, 2) });
    const mid = MID_AUTUMN_DATES[y];
    if (mid) candidates.push({ id: 'mid_autumn', stamp: toDayStamp(y, mid[0], mid[1]) });
    candidates.push({ id: 'womens_day', stamp: toDayStamp(y, 10, 20) });
    candidates.push({ id: 'autumn', stamp: toDayStamp(y, 10, 31) });
    candidates.push({ id: 'christmas', stamp: toDayStamp(y, 12, 25) });
    candidates.push({ id: 'new_year', stamp: toDayStamp(y, 12, 31) });
  }

  const upcoming = candidates
    .filter((c) => c.stamp >= todayStamp)
    .sort((a, b) => a.stamp - b.stamp)[0];

  return upcoming?.id ?? 'christmas';
}
