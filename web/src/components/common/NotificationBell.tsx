import { useEffect, useState, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { http } from '../../api/http';
import { useAuth } from '../../hooks/useAuth';

interface NotificationItem {
  id: number;
  type: string;
  title: string;
  message: string;
  link?: string;
  isRead: boolean;
  createdAt: string;
}

function resolveNotificationTarget(
  rawLink: string | undefined,
  userType: string,
): { internal?: string; state?: { autoPrompt?: string } } {
  if (!rawLink || !rawLink.trim()) return {};
  let candidate = rawLink.trim();

  // Only allow same-origin absolute URLs or safe internal relative paths (prevent open redirects)
  if (candidate.startsWith('http://') || candidate.startsWith('https://')) {
    try {
      const parsed = new URL(candidate);
      const isSameOrigin = parsed.origin === window.location.origin;
      const isLocalApp =
        !import.meta.env.PROD &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') &&
        parsed.pathname.startsWith('/appointments');
      if (isSameOrigin || isLocalApp) {
        candidate = `${parsed.pathname}${parsed.search}${parsed.hash}`;
      } else {
        return {};
      }
    } catch {
      return {};
    }
  }

  // Reject protocol-relative (//evil.com), javascript:, data:, or non-root paths
  if (!candidate.startsWith('/') || candidate.startsWith('//')) {
    return {};
  }

  // Normalize legacy/404 patient links into AI-First routes using React Router state
  if (userType === 'Patient' || userType === 'Guest') {
    const pathOnly = candidate.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
    if (pathOnly === '/events') {
      return {
        internal: '/ai-assistant',
        state: {
          autoPrompt: 'Hiện có sự kiện sức khỏe hay mã giảm giá voucher nào đang mở không?',
        },
      };
    }
    if (pathOnly === '/booking') {
      return {
        internal: '/ai-assistant',
        state: {
          autoPrompt:
            'Tôi nhận được thông báo slot trống từ danh sách chờ, hãy kiểm tra và hỗ trợ tôi đặt lịch',
        },
      };
    }
    if (pathOnly === '/appointment') {
      return {
        internal: '/ai-assistant',
        state: { autoPrompt: 'Tôi muốn đặt lịch khám và áp dụng mã giảm giá' },
      };
    }
    if (pathOnly === '/patient/appointments' || /^\/appointments\/\d+$/.test(pathOnly)) {
      return {
        internal: '/ai-assistant',
        state: { autoPrompt: 'Kiểm tra danh sách lịch hẹn sắp tới của tôi' },
      };
    }
  }

  return { internal: candidate };
}

export default function NotificationBell() {
  const navigate = useNavigate();
  const { isAuthenticated, userType } = useAuth();
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [isOpen, setIsOpen] = useState<boolean>(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const fetchNotifications = async () => {
    if (!isAuthenticated) return;
    try {
      const res = await http.get('/notifications?limit=10');
      const items =
        res.data?.data?.notifications ||
        res.data?.data?.items ||
        res.data?.notifications ||
        res.data?.items ||
        [];
      const unread =
        res.data?.data?.unreadCount ??
        res.data?.unreadCount ??
        items.filter((n: any) => !n.read && !n.isRead).length;

      const normalized = items.map((n: any) => ({
        id: n.id,
        type: n.type,
        title: n.title,
        message: n.message,
        link: n.link,
        isRead: Boolean(n.read || n.isRead),
        createdAt: n.createdAt,
      }));

      setNotifications(normalized);
      setUnreadCount(unread);
    } catch {
      // Ignore background notification fetch errors
    }
  };

  useEffect(() => {
    fetchNotifications();
    const interval = setInterval(fetchNotifications, 30000); // 30s poll
    const onFocus = () => fetchNotifications();
    window.addEventListener('focus', onFocus);
    window.addEventListener('notification-refresh', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('notification-refresh', onFocus);
    };
  }, [isAuthenticated]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const markAllRead = async () => {
    try {
      await http.patch('/notifications/read-all');
      setNotifications(prev => prev.map(n => ({ ...n, isRead: true })));
      setUnreadCount(0);
    } catch {
      // Ignore
    }
  };

  const navigateByNotificationLink = (link?: string) => {
    const target = resolveNotificationTarget(link, userType);
    if (target.internal) {
      navigate(target.internal, target.state ? { state: target.state } : undefined);
    }
  };

  const markOneRead = async (id: number, link?: string) => {
    try {
      await http.patch(`/notifications/${id}/read`);
      setNotifications(prev => prev.map(n => n.id === id ? { ...n, isRead: true } : n));
      setUnreadCount(prev => Math.max(0, prev - 1));
      setIsOpen(false);
      navigateByNotificationLink(link);
    } catch {
      setIsOpen(false);
      navigateByNotificationLink(link);
    }
  };

  if (!isAuthenticated) return null;

  return (
    <div ref={dropdownRef} style={{ position: 'relative', display: 'inline-block', marginRight: '4px' }}>
      <button
        type="button"
        onClick={() => setIsOpen(prev => !prev)}
        className="notif-bell-btn"
        aria-label="Thông báo"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
          <path d="M13.73 21a2 2 0 0 1-3.46 0" />
        </svg>
        {unreadCount > 0 && (
          <span
            style={{
              position: 'absolute',
              top: '2px',
              right: '2px',
              background: '#ef4444',
              color: '#ffffff',
              borderRadius: '9999px',
              fontSize: '10px',
              fontWeight: 700,
              padding: '1px 5px',
              minWidth: '16px',
              textAlign: 'center',
            }}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div className="notif-bell-dropdown">
          <div className="notif-bell-header">
            <span className="notif-bell-title">Thông báo</span>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                style={{
                  background: 'none',
                  border: 'none',
                  color: '#3b82f6',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                  padding: 0,
                  fontWeight: 600,
                }}
              >
                Đánh dấu đã đọc
              </button>
            )}
          </div>

          <div style={{ overflowY: 'auto', flex: 1, maxHeight: '330px' }}>
            {notifications.length === 0 ? (
              <div style={{ padding: '24px', textAlign: 'center', fontSize: '0.85rem' }} className="text-muted">
                Chưa có thông báo nào
              </div>
            ) : (
              notifications.map((item) => (
                <div
                  key={item.id}
                  onClick={() => markOneRead(item.id, item.link)}
                  className={`notif-bell-item ${item.isRead ? '' : 'is-unread'}`}
                >
                  <div className="notif-bell-item__title" style={{ fontWeight: item.isRead ? 500 : 700 }}>
                    {item.title}
                  </div>
                  <div className="notif-bell-item__msg">{item.message}</div>
                  <div className="notif-bell-item__date">
                    {new Date(item.createdAt).toLocaleString('vi-VN')}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
