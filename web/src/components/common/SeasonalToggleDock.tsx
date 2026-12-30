import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useLocation } from 'react-router-dom';
import {
  CalendarClock,
  Check,
  ChevronUp,
  Flame,
  Flower,
  Flower2,
  HeartPulse,
  Leaf,
  Snowflake,
  Sparkles,
  Star,
} from 'lucide-react';
import { useSeasonal } from '../../contexts/SeasonalContext';
import {
  isClinicalStaffRoute,
  SEASON_ORDER,
  SEASON_THEMES,
  type SeasonIconName,
  type SeasonSelection,
} from '../../utils/seasonalThemes';

function SeasonGlyph({ icon, size = 17 }: { icon: SeasonIconName; size?: number }) {
  switch (icon) {
    case 'snowflake':
      return <Snowflake size={size} strokeWidth={2.2} aria-hidden="true" />;
    case 'sparkles':
      return <Sparkles size={size} strokeWidth={2.1} aria-hidden="true" />;
    case 'flower2':
      return <Flower2 size={size} strokeWidth={2.1} aria-hidden="true" />;
    case 'heart-pulse':
      return <HeartPulse size={size} strokeWidth={2.1} aria-hidden="true" />;
    case 'flower':
      return <Flower size={size} strokeWidth={2.1} aria-hidden="true" />;
    case 'lantern':
      return <Flame size={size} strokeWidth={2.1} aria-hidden="true" />;
    case 'star':
      return <Star size={size} strokeWidth={2.1} aria-hidden="true" />;
    case 'leaf':
      return <Leaf size={size} strokeWidth={2.1} aria-hidden="true" />;
  }
}

export default function SeasonalToggleDock() {
  const location = useLocation();
  const {
    activeTheme,
    selection,
    autoDetectedHoliday,
    enabled,
    toggleEnabled,
    setSelection,
  } = useSeasonal();
  const [menuOpen, setMenuOpen] = useState(false);
  const dockRef = useRef<HTMLDivElement | null>(null);

  const normalizedPath = location.pathname.toLowerCase().replace(/\/+$/, '');
  const isClinicalStaffPage = isClinicalStaffRoute(location.pathname);
  const isAiAssistantPage =
    normalizedPath === '/ai-assistant' || normalizedPath === '/chatbot';

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  if (isClinicalStaffPage) return null;

  const handleSelectSeason = (next: SeasonSelection) => {
    setSelection(next);
    setMenuOpen(false);
  };

  return (
    <div
      ref={dockRef}
      className={`seasonal-dock ${isAiAssistantPage ? 'seasonal-dock--ai-page' : ''}`}
      style={
        {
          '--seasonal-accent': activeTheme.accent,
          '--seasonal-accent-glow': activeTheme.accentGlow,
        } as CSSProperties
      }
    >
      {menuOpen && (
        <div
          className="seasonal-menu"
          role="menu"
          aria-label="Chọn hiệu ứng lễ hội"
        >
          <div className="seasonal-menu__header">
            <span className="seasonal-menu__title">Hiệu ứng mùa lễ</span>
            <span className="seasonal-menu__hint">
              {autoDetectedHoliday
                ? `Hôm nay: ${SEASON_THEMES[autoDetectedHoliday].holidayName}`
                : 'Xem trước theo dịp'}
            </span>
          </div>

          <button
            type="button"
            role="menuitemradio"
            aria-checked={selection === 'auto'}
            className={`seasonal-menu__item ${selection === 'auto' ? 'is-selected' : ''}`}
            onClick={() => handleSelectSeason('auto')}
          >
            <span className="seasonal-menu__item-icon seasonal-menu__item-icon--auto">
              <CalendarClock size={15} strokeWidth={2} aria-hidden="true" />
            </span>
            <span className="seasonal-menu__item-body">
              <span className="seasonal-menu__item-name">Tự động theo lịch</span>
              <span className="seasonal-menu__item-sub">
                {autoDetectedHoliday
                  ? SEASON_THEMES[autoDetectedHoliday].holidayName
                  : 'Tự bật đúng ngày lễ'}
              </span>
            </span>
            {selection === 'auto' && (
              <Check size={15} strokeWidth={2.4} className="seasonal-menu__check" aria-hidden="true" />
            )}
          </button>

          <div className="seasonal-menu__divider" role="separator" />

          <div className="seasonal-menu__list">
            {SEASON_ORDER.map((id) => {
              const cfg = SEASON_THEMES[id];
              const isSelected = selection === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  className={`seasonal-menu__item ${isSelected ? 'is-selected' : ''}`}
                  onClick={() => handleSelectSeason(id)}
                >
                  <span
                    className="seasonal-menu__item-icon"
                    style={{ color: cfg.accent }}
                  >
                    <SeasonGlyph icon={cfg.icon} size={15} />
                  </span>
                  <span className="seasonal-menu__item-body">
                    <span className="seasonal-menu__item-name">
                      {cfg.holidayName} · {cfg.toggleLabel}
                    </span>
                    <span className="seasonal-menu__item-sub">{cfg.dateHint}</span>
                  </span>
                  {isSelected && (
                    <Check
                      size={15}
                      strokeWidth={2.4}
                      className="seasonal-menu__check"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div
        className={`seasonal-pill ${enabled ? 'is-enabled' : ''}`}
        title={activeTheme.greeting}
      >
        <button
          type="button"
          className="seasonal-pill__picker-btn"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-label={`Chọn chủ đề lễ hội (đang chọn: ${activeTheme.holidayName})`}
          onClick={() => setMenuOpen((prev) => !prev)}
        >
          <span className="seasonal-pill__icon">
            <SeasonGlyph icon={activeTheme.icon} size={18} />
          </span>
          <span className="seasonal-pill__label">{activeTheme.toggleLabel}</span>
          <ChevronUp
            size={14}
            strokeWidth={2.3}
            className={`seasonal-pill__chevron ${menuOpen ? 'is-open' : ''}`}
            aria-hidden="true"
          />
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={
            enabled
              ? `Tắt hiệu ứng ${activeTheme.toggleLabel}`
              : `Bật hiệu ứng ${activeTheme.toggleLabel}`
          }
          className={`seasonal-pill__switch ${enabled ? 'is-on' : ''}`}
          onClick={toggleEnabled}
        >
          <span className="seasonal-pill__thumb" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
