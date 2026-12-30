import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../../contexts/ThemeContext';

type ThemeToggleSwitchProps = {
  showLabel?: boolean;
  className?: string;
};

export default function ThemeToggleSwitch({
  showLabel = false,
  className = '',
}: ThemeToggleSwitchProps) {
  const { isDark, toggleTheme } = useTheme();

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isDark}
      aria-label={isDark ? 'Tắt chế độ tối' : 'Bật chế độ tối'}
      title={isDark ? 'Chuyển sang chế độ sáng' : 'Chuyển sang chế độ tối'}
      className={`theme-switch ${isDark ? 'is-dark' : ''} ${
        showLabel ? 'theme-switch--labeled' : ''
      } ${className}`.trim()}
      onClick={toggleTheme}
    >
      {showLabel && (
        <span className="theme-switch__text d-inline-flex align-items-center gap-2">
          {isDark ? (
            <Moon size={16} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Sun size={16} strokeWidth={2} aria-hidden="true" />
          )}
          <span>{isDark ? 'Chế độ tối: Đang bật' : 'Chế độ tối: Đang tắt'}</span>
        </span>
      )}
      <span className="theme-switch__track" aria-hidden="true">
        <span className="theme-switch__icon theme-switch__icon--sun">
          <Sun size={13} strokeWidth={2.2} />
        </span>
        <span className="theme-switch__icon theme-switch__icon--moon">
          <Moon size={13} strokeWidth={2.2} />
        </span>
        <span className="theme-switch__thumb" />
      </span>
    </button>
  );
}
