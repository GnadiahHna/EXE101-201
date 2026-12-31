import { NavLink, Link, useLocation } from 'react-router-dom';
import NavDropdown from 'react-bootstrap/NavDropdown';
import {
  Building2,
  LayoutDashboard,
  LogOut,
  Settings,
  Sparkles,
  Star,
} from 'lucide-react';
import logo from '../../assets/logo.png';
import '../../styles/header.css';
import '../../styles/ai-agent.css';
import { useAuth } from '../../hooks/useAuth';
import { useEffect, useState } from 'react';
import NotificationBell from './NotificationBell';
import ThemeToggleSwitch from './ThemeToggleSwitch';

export default function Header() {
  const { user, userType, isAuthenticated, logout } = useAuth();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  const normalizedPath = location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const isAiAssistantRoute =
    normalizedPath === '/ai-assistant' ||
    normalizedPath.startsWith('/ai-assistant/') ||
    normalizedPath === '/chatbot' ||
    normalizedPath.startsWith('/chatbot/');

  // Close mobile drawer when clicking outside or pressing Escape
  useEffect(() => {
    if (!menuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.header')) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };

    document.addEventListener('click', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const tabClass = ({ isActive }: { isActive: boolean }) =>
    `navlink-ai-tab ${isActive ? 'active' : ''}`;

  const aiTabClass = ({ isActive }: { isActive: boolean }) =>
    `navlink-ai-tab ${isActive || isAiAssistantRoute ? 'active' : ''}`;

  const mobileLinkClass = ({ isActive }: { isActive: boolean }) =>
    `navlink d-flex align-items-center gap-2 ${isActive ? 'active' : ''}`;

  const aiMobileLinkClass = ({ isActive }: { isActive: boolean }) =>
    `navlink d-flex align-items-center gap-2 ${isActive || isAiAssistantRoute ? 'active' : ''}`;

  const isLoggedInUser = isAuthenticated && userType !== 'Guest';

  return (
    <header className="header" role="banner">
      <div className="header-inner">
        {/* Left: Clinic Logo */}
        <Link to="/" className="logo-box" aria-label="Trang chủ Nano Clinic" onClick={() => setMenuOpen(false)}>
          <img src={logo} alt="Logo Nano Clinic" />
        </Link>

        {/* Center: AI-First 2-Tab Navigation */}
        <nav className="nav nav--desktop" aria-label="Điều hướng chính">
          <div className="nav--ai-first">
            <NavLink to="/" end className={tabClass}>
              <Building2 size={16} strokeWidth={2} className="ui-icon" aria-hidden="true" />
              <span>Trang chủ &amp; Giới thiệu</span>
            </NavLink>
            <NavLink
              to="/ai-assistant"
              className={aiTabClass}
              aria-current={isAiAssistantRoute ? 'page' : undefined}
            >
              <Sparkles size={16} strokeWidth={2} className="ui-icon" aria-hidden="true" />
              <span>Trợ lý AI</span>
              <span className="navlink-ai-badge">Trung tâm</span>
            </NavLink>
          </div>
        </nav>

        {/* Right: Theme Switch + User Menu / Login */}
        <div className="login-wrap login-wrap--desktop">
          <ThemeToggleSwitch />
          {!isLoggedInUser ? (
            <NavLink to="/login" className="btn login">
              Đăng nhập
            </NavLink>
          ) : (
            <>
              <NotificationBell />
              <NavDropdown
                className="btn login login--ghost"
                title={user?.fullName || 'Tài khoản'}
                id="user-dropdown"
                align="end"
              >
                {userType === 'Doctor' ? (
                  <NavDropdown.Item as={Link} to="/doctor/dashboard" className="d-flex align-items-center gap-2">
                    <LayoutDashboard size={15} strokeWidth={2} aria-hidden="true" />
                    <span>Trang quản trị Bác sĩ</span>
                  </NavDropdown.Item>
                ) : userType === 'Receptionist' ? (
                  <NavDropdown.Item as={Link} to="/receptionist/dashboard" className="d-flex align-items-center gap-2">
                    <LayoutDashboard size={15} strokeWidth={2} aria-hidden="true" />
                    <span>Trang quản trị Lễ tân</span>
                  </NavDropdown.Item>
                ) : userType === 'Admin' ? (
                  <NavDropdown.Item as={Link} to="/admin/dashboard" className="d-flex align-items-center gap-2">
                    <LayoutDashboard size={15} strokeWidth={2} aria-hidden="true" />
                    <span>Trang quản trị Hệ thống</span>
                  </NavDropdown.Item>
                ) : (
                  <>
                    <NavDropdown.Item as={Link} to="/patient/account" className="d-flex align-items-center gap-2">
                      <Settings size={15} strokeWidth={2} aria-hidden="true" />
                      <span>Cài đặt tài khoản &amp; Đổi mật khẩu</span>
                    </NavDropdown.Item>
                    <NavDropdown.Item as={Link} to="/patient/feedback-center" className="d-flex align-items-center gap-2">
                      <Star size={15} strokeWidth={2} aria-hidden="true" />
                      <span>Đánh giá &amp; Góp ý</span>
                    </NavDropdown.Item>
                  </>
                )}
                <NavDropdown.Divider />
                <NavDropdown.Item
                  onClick={() => logout()}
                  className="d-flex align-items-center gap-2 text-danger-emphasis"
                >
                  <LogOut size={15} strokeWidth={2} aria-hidden="true" />
                  <span>Đăng xuất</span>
                </NavDropdown.Item>
              </NavDropdown>
            </>
          )}
        </div>

        {/* Mobile Notification Bell, Theme Switch & Hamburger toggle button */}
        <div className="header-mobile-actions">
          {isLoggedInUser && <NotificationBell />}
          <ThemeToggleSwitch />
          <button
            type="button"
            className={`hamburger ${menuOpen ? 'hamburger--open' : ''}`}
            aria-label={menuOpen ? 'Đóng menu' : 'Mở menu'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            <span />
            <span />
            <span />
          </button>
        </div>
      </div>

      {/* Mobile drawer navigation */}
      <div className={`mobile-menu ${menuOpen ? 'mobile-menu--open' : ''}`}>
        <nav className="mobile-nav" aria-label="Menu di động">
          <NavLink to="/" end className={mobileLinkClass} onClick={() => setMenuOpen(false)}>
            <Building2 size={17} strokeWidth={2} aria-hidden="true" />
            <span>Trang chủ &amp; Giới thiệu</span>
          </NavLink>
          <NavLink
            to="/ai-assistant"
            className={aiMobileLinkClass}
            aria-current={isAiAssistantRoute ? 'page' : undefined}
            onClick={() => setMenuOpen(false)}
          >
            <Sparkles size={17} strokeWidth={2} aria-hidden="true" />
            <span>Trợ lý AI (Đặt lịch &amp; Hồ sơ)</span>
          </NavLink>
        </nav>

        <div className="mobile-cta">
          {!isLoggedInUser ? (
            <NavLink
              to="/login"
              className="btn login mobile-cta-btn"
              onClick={() => setMenuOpen(false)}
            >
              Đăng nhập
            </NavLink>
          ) : (
            <div className="mobile-user-actions">
              {userType === 'Patient' ? (
                <>
                  <NavLink
                    to="/patient/account"
                    className="btn login login--ghost mobile-cta-btn"
                    onClick={() => setMenuOpen(false)}
                  >
                    <Settings size={16} strokeWidth={2} aria-hidden="true" />
                    <span>Cài đặt tài khoản ({user?.fullName || 'Tài khoản'})</span>
                  </NavLink>
                  <NavLink
                    to="/patient/feedback-center"
                    className="btn login login--ghost mobile-cta-btn"
                    onClick={() => setMenuOpen(false)}
                  >
                    <Star size={16} strokeWidth={2} aria-hidden="true" />
                    <span>Đánh giá &amp; Góp ý</span>
                  </NavLink>
                </>
              ) : (
                <NavLink
                  to={
                    userType === 'Admin'
                      ? '/admin/dashboard'
                      : userType === 'Doctor'
                        ? '/doctor/dashboard'
                        : '/receptionist/dashboard'
                  }
                  className="btn login login--ghost mobile-cta-btn"
                  onClick={() => setMenuOpen(false)}
                >
                  <LayoutDashboard size={16} strokeWidth={2} aria-hidden="true" />
                  <span>Trang quản trị ({user?.fullName || userType})</span>
                </NavLink>
              )}
              <button
                type="button"
                className="btn btn-outline-light mobile-cta-btn mobile-logout-btn"
                onClick={() => {
                  logout();
                  setMenuOpen(false);
                }}
              >
                <LogOut size={16} strokeWidth={2} aria-hidden="true" />
                <span>Đăng xuất</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
