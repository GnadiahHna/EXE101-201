import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Col,
  Form,
  InputGroup,
  Modal,
  Row,
  Spinner,
  Table,
  Toast,
  ToastContainer,
} from 'react-bootstrap';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Lock, Plus, Search, Stethoscope, UserCheck, Users } from 'lucide-react';
import {
  fetchAllUsersIncludingDisabled,
  fetchAdminReceptionists,
  banUser,
  unbanUser,
  unlockUserBooking,
  type AdminUser,
} from '../../api/admin';
import { fetchDoctorsAll, type Doctor } from '../../api/doctor';
import {
  fetchAdminAiUsage,
  fetchAiReceptionistAnalytics,
  type AdminAiUsageData,
  type AiReceptionistAnalyticsData,
} from '../../api/aiReceptionist';
import { useAuth } from '../../hooks/useAuth';

type EnhancedUser = AdminUser & {
  role: 'Admin' | 'Doctor' | 'Receptionist' | 'Patient';
  isEnabled: boolean;
  isBookingLockedActive: boolean;
};

function isBookingLockActive(user: AdminUser): boolean {
  if (!user.isBookingLocked) return false;
  if (!user.bookingLockedUntil) return true;
  const untilMs = new Date(user.bookingLockedUntil).getTime();
  return Number.isNaN(untilMs) ? true : untilMs > Date.now();
}

function formatUnlockTimeVi(iso?: string | null): string {
  if (!iso) return 'sau 24 giờ';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return 'sau 24 giờ';
  return dt.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour12: false,
  });
}

export default function AdminDashboard() {
  const navigate = useNavigate();
  const { user: currentUser } = useAuth();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [receptionists, setReceptionists] = useState<AdminUser[]>([]);
  const [aiStats, setAiStats] = useState<AiReceptionistAnalyticsData | null>(null);
  const [aiUsage, setAiUsage] = useState<AdminAiUsageData | null>(null);

  // Modal & filter state
  const [showAllUsersModal, setShowAllUsersModal] = useState(false);
  const [roleFilter, setRoleFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchKeyword, setSearchKeyword] = useState('');

  // Action state
  const [actionLoadingId, setActionLoadingId] = useState<number | null>(null);
  const [toast, setToast] = useState<{
    show: boolean;
    msg: string;
    variant: 'success' | 'danger';
  }>({
    show: false,
    msg: '',
    variant: 'success',
  });

  useEffect(() => {
    let alive = true;

    const loadDashboardData = async () => {
      try {
        const [allUsersData, doctorsData, receptionistsData, aiAnalyticsData, aiUsageData] = await Promise.all([
          fetchAllUsersIncludingDisabled(),
          fetchDoctorsAll(),
          fetchAdminReceptionists(),
          fetchAiReceptionistAnalytics().catch(() => null),
          fetchAdminAiUsage().catch(() => null),
        ]);
        if (!alive) return;
        setUsers(allUsersData ?? []);
        setDoctors(doctorsData ?? []);
        setReceptionists(receptionistsData ?? []);
        setAiStats(aiAnalyticsData);
        setAiUsage(aiUsageData);
      } catch (err: unknown) {
        if (!alive) return;
        const message = err instanceof Error ? err.message : 'Không thể tải dữ liệu tổng quan';
        setError(message);
      } finally {
        if (alive) setLoading(false);
      }
    };

    void loadDashboardData();

    return () => {
      alive = false;
    };
  }, []);

  const doctorIds = useMemo(() => new Set(doctors.map((d) => d.id)), [doctors]);
  const receptionistIds = useMemo(() => new Set(receptionists.map((r) => r.id)), [receptionists]);

  const enhancedUsers: EnhancedUser[] = useMemo(() => {
    return users.map((user) => {
      let role: EnhancedUser['role'] = 'Patient';
      if (user.userType === 'Admin' || user.role === 'Admin') {
        role = 'Admin';
      } else if (user.userType === 'Doctor' || doctorIds.has(user.id)) {
        role = 'Doctor';
      } else if (user.userType === 'Receptionist' || receptionistIds.has(user.id)) {
        role = 'Receptionist';
      }

      return {
        ...user,
        role,
        isEnabled: user.isEnabled !== false,
        isBookingLockedActive: isBookingLockActive(user),
      };
    });
  }, [users, doctorIds, receptionistIds]);

  const bookingLockedUsers = useMemo(
    () => enhancedUsers.filter((u) => u.isEnabled && u.isBookingLockedActive),
    [enhancedUsers],
  );

  const disabledUsersCount = useMemo(
    () => enhancedUsers.filter((u) => !u.isEnabled).length,
    [enhancedUsers],
  );

  // Filtered users for the "Xem tất cả tài khoản" modal
  const filteredUsers = useMemo(() => {
    return enhancedUsers.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) {
        return false;
      }
      if (statusFilter === 'active' && (!u.isEnabled || u.isBookingLockedActive)) {
        return false;
      }
      if (statusFilter === 'locked' && u.isEnabled && !u.isBookingLockedActive) {
        return false;
      }
      if (statusFilter === 'booking_locked' && (!u.isEnabled || !u.isBookingLockedActive)) {
        return false;
      }
      if (statusFilter === 'disabled' && u.isEnabled) {
        return false;
      }
      if (searchKeyword.trim()) {
        const kw = searchKeyword.trim().toLowerCase();
        const matchName = u.fullName?.toLowerCase().includes(kw);
        const matchEmail = u.email?.toLowerCase().includes(kw);
        const matchPhone = u.phoneNumber?.toLowerCase().includes(kw);
        if (!matchName && !matchEmail && !matchPhone) {
          return false;
        }
      }
      return true;
    });
  }, [enhancedUsers, roleFilter, statusFilter, searchKeyword]);

  // Unlock temporary 24h booking lock handler
  const handleUnlockBooking = async (targetUser: EnhancedUser) => {
    if (actionLoadingId !== null) return;
    setActionLoadingId(targetUser.id);
    try {
      await unlockUserBooking(targetUser.id);
      setUsers((prev) =>
        prev.map((u) =>
          u.id === targetUser.id
            ? {
                ...u,
                isBookingLocked: false,
                bookingLockedAt: null,
                bookingLockedUntil: null,
                bookingLockedReason: null,
              }
            : u,
        ),
      );
      setToast({
        show: true,
        msg: `Đã mở khóa quyền đặt lịch cho "${targetUser.fullName}" thành công`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Mở khóa quyền đặt lịch thất bại';
      setToast({
        show: true,
        msg: message,
        variant: 'danger',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  // Lock / Unlock toggle handler
  const handleToggleLock = async (targetUser: EnhancedUser) => {
    if (actionLoadingId !== null) return;
    if (Number(currentUser?.id) === targetUser.id) {
      setToast({
        show: true,
        msg: 'Không thể tự khóa tài khoản quản trị viên đang đăng nhập!',
        variant: 'danger',
      });
      return;
    }

    const willLock = targetUser.isEnabled;
    setActionLoadingId(targetUser.id);

    try {
      if (willLock) {
        await banUser(targetUser.id);
      } else {
        await unbanUser(targetUser.id);
      }

      // Optimistically update local users state
      setUsers((prev) =>
        prev.map((u) =>
          u.id === targetUser.id
            ? {
                ...u,
                isEnabled: !willLock,
                ...(!willLock
                  ? {
                      isBookingLocked: false,
                      bookingLockedAt: null,
                      bookingLockedUntil: null,
                      bookingLockedReason: null,
                    }
                  : {}),
              }
            : u,
        ),
      );

      setToast({
        show: true,
        msg: willLock
          ? `Đã khóa tài khoản "${targetUser.fullName}" thành công`
          : `Đã mở khóa tài khoản "${targetUser.fullName}" thành công`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Thao tác thất bại';
      setToast({
        show: true,
        msg: message,
        variant: 'danger',
      });
    } finally {
      setActionLoadingId(null);
    }
  };

  const stats = [
    {
      label: 'Tổng người dùng',
      value: users.length,
      tone: 'blue' as const,
      icon: <Users size={22} strokeWidth={1.85} aria-hidden="true" />,
    },
    {
      label: 'Bác sĩ',
      value: doctors.length,
      tone: 'amber' as const,
      icon: <Stethoscope size={22} strokeWidth={1.85} aria-hidden="true" />,
    },
    {
      label: 'Lễ tân',
      value: receptionists.length,
      tone: 'emerald' as const,
      icon: <UserCheck size={22} strokeWidth={1.85} aria-hidden="true" />,
    },
  ];

  const topUsers = enhancedUsers.slice(0, 7);
  const topDoctors = doctors.slice(0, 7);
  const topReceptionists = receptionists.slice(0, 7);

  const getRoleBadge = (role: EnhancedUser['role']) => {
    switch (role) {
      case 'Admin':
        return <Badge bg="dark">Admin</Badge>;
      case 'Doctor':
        return <Badge bg="primary">Doctor</Badge>;
      case 'Receptionist':
        return <Badge bg="info">Receptionist</Badge>;
      default:
        return <Badge bg="secondary">Patient / Other</Badge>;
    }
  };

  return (
    <div className="vstack gap-4">
      {/* Toast Notification */}
      <ToastContainer position="top-end" className="p-3" style={{ zIndex: 1100 }}>
        <Toast
          show={toast.show}
          bg={toast.variant}
          onClose={() => setToast((prev) => ({ ...prev, show: false }))}
          delay={3500}
          autohide
        >
          <Toast.Body className="text-white fw-semibold">{toast.msg}</Toast.Body>
        </Toast>
      </ToastContainer>

      <h2 className="fw-bold">Tổng quan hệ thống</h2>

      {loading && (
        <div className="d-flex align-items-center gap-2">
          <Spinner animation="border" size="sm" /> <span>Đang tải dữ liệu…</span>
        </div>
      )}

      {!loading && (
        <>
          <Row className="g-3">
            {stats.map((stat) => (
              <Col key={stat.label} md={4} sm={12}>
                <Card className={`admin-stat-card admin-stat-card--${stat.tone} shadow-sm h-100`}>
                  <Card.Body className="d-flex align-items-center justify-content-between gap-3">
                    <div>
                      <div className="admin-stat-label">{stat.label}</div>
                      <div className="admin-stat-value mt-1">{stat.value.toLocaleString('vi-VN')}</div>
                    </div>
                    <div className={`admin-stat-icon admin-stat-icon--${stat.tone}`}>
                      {stat.icon}
                    </div>
                  </Card.Body>
                </Card>
              </Col>
            ))}
          </Row>

          {error && (
            <Alert variant="danger" className="mb-0">
              {error}
            </Alert>
          )}

          {(bookingLockedUsers.length > 0 || disabledUsersCount > 0) && (
            <Alert
              variant="warning"
              className="mb-0 d-flex flex-wrap justify-content-between align-items-center gap-2"
            >
              <div className="small d-flex flex-wrap align-items-center gap-1">
                <strong className="d-inline-flex align-items-center gap-1">
                  <Lock size={14} strokeWidth={2} aria-hidden="true" />
                  <span>Lưu ý khóa tài khoản:</span>
                </strong>{' '}
                {bookingLockedUsers.length > 0 && (
                  <span>
                    Có <strong>{bookingLockedUsers.length}</strong> bệnh nhân đang bị{' '}
                    <strong>khóa đặt lịch tạm thời (24h)</strong>
                  </span>
                )}
                {bookingLockedUsers.length > 0 && disabledUsersCount > 0 && ' • '}
                {disabledUsersCount > 0 && (
                  <span>
                    <strong>{disabledUsersCount}</strong> tài khoản đang bị{' '}
                    <strong>khóa đăng nhập</strong>
                  </span>
                )}
                .
              </div>
              <Button
                size="sm"
                variant="warning"
                className="fw-semibold d-inline-flex align-items-center gap-1"
                onClick={() => {
                  setRoleFilter('all');
                  setStatusFilter(bookingLockedUsers.length > 0 ? 'booking_locked' : 'locked');
                  setShowAllUsersModal(true);
                }}
              >
                <span>Xem &amp; Mở khóa ngay</span>
                <ArrowRight size={14} strokeWidth={2} aria-hidden="true" />
              </Button>
            </Alert>
          )}

          <Row className="g-4">
            {/* Người dùng gần đây */}
            <Col xl={12} lg={12}>
              <Card className="shadow-sm border-0 h-100">
                <Card.Header className="d-flex justify-content-between align-items-center py-3">
                  <Card.Title as="h5" className="mb-0">
                    Người dùng gần đây
                  </Card.Title>
                  <div className="d-flex align-items-center gap-3">
                    <Button
                      size="sm"
                      variant="primary"
                      className="d-inline-flex align-items-center gap-2 shadow-sm px-3"
                      onClick={() => setShowAllUsersModal(true)}
                    >
                      <Users size={15} strokeWidth={2} aria-hidden="true" />
                      <span>Xem tất cả tài khoản</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="link"
                      className="p-0 text-decoration-none d-inline-flex align-items-center gap-1"
                      onClick={() => navigate('/admin/create-user')}
                    >
                      <Plus size={15} strokeWidth={2} aria-hidden="true" />
                      <span>Tạo mới</span>
                    </Button>
                  </div>
                </Card.Header>
                <Card.Body className="p-0">
                  <Table responsive hover className="mb-0 align-middle">
                    <thead className="table-light">
                      <tr>
                        <th>Tên</th>
                        <th>Email</th>
                        <th>Số điện thoại</th>
                        <th>Loại</th>
                        <th>Trạng thái</th>
                        <th className="text-end">Hành động</th>
                      </tr>
                    </thead>
                    <tbody>
                      {topUsers.length === 0 && (
                        <tr>
                          <td colSpan={6} className="text-center py-3 text-muted">
                            Chưa có dữ liệu người dùng
                          </td>
                        </tr>
                      )}
                      {topUsers.map((user) => (
                        <tr key={user.id}>
                          <td className="fw-medium">{user.fullName}</td>
                          <td>{user.email ?? '—'}</td>
                          <td>{user.phoneNumber ?? '—'}</td>
                          <td>{getRoleBadge(user.role)}</td>
                          <td>
                            {!user.isEnabled ? (
                              <Badge bg="danger" className="px-2 py-1">Khóa tài khoản</Badge>
                            ) : user.isBookingLockedActive ? (
                              <div>
                                <Badge bg="warning" text="dark" className="px-2 py-1">
                                  Khóa đặt lịch
                                </Badge>
                                <div className="text-muted small mt-1" style={{ fontSize: 11.5 }}>
                                  Tự mở: {formatUnlockTimeVi(user.bookingLockedUntil)}
                                </div>
                              </div>
                            ) : (
                              <Badge bg="success" className="px-2 py-1">Hoạt động</Badge>
                            )}
                          </td>
                          <td className="text-end">
                            {Number(currentUser?.id) === user.id ? (
                              <span className="text-muted small">Hiện tại</span>
                            ) : (
                              <div className="d-inline-flex flex-wrap justify-content-end gap-1">
                                {user.isEnabled && user.isBookingLockedActive && (
                                  <Button
                                    size="sm"
                                    variant="success"
                                    disabled={actionLoadingId === user.id}
                                    onClick={() => void handleUnlockBooking(user)}
                                  >
                                    {actionLoadingId === user.id ? (
                                      <Spinner animation="border" size="sm" />
                                    ) : (
                                      'Mở khóa đặt lịch'
                                    )}
                                  </Button>
                                )}
                                <Button
                                  size="sm"
                                  variant={user.isEnabled ? 'outline-danger' : 'outline-success'}
                                  disabled={actionLoadingId === user.id}
                                  onClick={() => void handleToggleLock(user)}
                                >
                                  {actionLoadingId === user.id ? (
                                    <Spinner animation="border" size="sm" />
                                  ) : user.isEnabled ? (
                                    'Khóa'
                                  ) : (
                                    'Mở khóa'
                                  )}
                                </Button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </Card.Body>
              </Card>
            </Col>

            {/* Bác sĩ nổi bật */}
            <Col xl={6} md={12}>
              <Card className="shadow-sm border-0 h-100">
                <Card.Header className="d-flex justify-content-between align-items-center py-3">
                  <Card.Title as="h5" className="mb-0">
                    Bác sĩ nổi bật
                  </Card.Title>
                  <Button
                    size="sm"
                    variant="link"
                    className="p-0 text-decoration-none"
                    onClick={() => navigate('/admin/doctors')}
                  >
                    Xem tất cả
                  </Button>
                </Card.Header>
                <Card.Body className="p-0">
                  <Table responsive hover className="mb-0 align-middle">
                    <thead className="table-light">
                      <tr>
                        <th>Tên</th>
                        <th>Chuyên khoa</th>
                        <th>Kinh nghiệm</th>
                      </tr>
                    </thead>
                    <tbody>
                      {topDoctors.length === 0 && (
                        <tr>
                          <td colSpan={3} className="text-center py-3 text-muted">
                            Chưa có dữ liệu bác sĩ
                          </td>
                        </tr>
                      )}
                      {topDoctors.map((doctor) => (
                        <tr key={doctor.id}>
                          <td className="fw-medium">{doctor.fullName}</td>
                          <td>{doctor.specialtyName ?? '—'}</td>
                          <td>{doctor.experience ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </Card.Body>
              </Card>
            </Col>

            {/* Lễ tân */}
            <Col xl={6} md={12}>
              <Card className="shadow-sm border-0 h-100">
                <Card.Header className="d-flex justify-content-between align-items-center py-3">
                  <Card.Title as="h5" className="mb-0">
                    Lễ tân
                  </Card.Title>
                  <Button
                    size="sm"
                    variant="link"
                    className="p-0 text-decoration-none"
                    onClick={() => navigate('/admin/receptionists')}
                  >
                    Quản lý lễ tân
                  </Button>
                </Card.Header>
                <Card.Body className="p-0">
                  <Table responsive hover className="mb-0 align-middle">
                    <thead className="table-light">
                      <tr>
                        <th>Tên</th>
                        <th>Email</th>
                        <th>Số điện thoại</th>
                      </tr>
                    </thead>
                    <tbody>
                      {topReceptionists.length === 0 && (
                        <tr>
                          <td colSpan={3} className="text-center py-3 text-muted">
                            Chưa có dữ liệu lễ tân
                          </td>
                        </tr>
                      )}
                      {topReceptionists.map((rec) => (
                        <tr key={rec.id}>
                          <td className="fw-medium">{rec.fullName}</td>
                          <td>{rec.email ?? '—'}</td>
                          <td>{rec.phoneNumber ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </Card.Body>
              </Card>
            </Col>

            {/* Thống kê AI Usage & Quota hôm nay */}
            {aiUsage && (
              <Col xl={12}>
                <Card className="shadow-sm border-0">
                  <Card.Header className="d-flex justify-content-between align-items-center py-3">
                    <div>
                      <Card.Title as="h5" className="mb-0">
                        Hạn mức AI hôm nay ({aiUsage.date})
                      </Card.Title>
                      <div className="small text-muted">
                        Tối đa {aiUsage.maxCallsPerMessage} lệnh/tin • Tổng: {aiUsage.totals.count}/{aiUsage.totals.budget} lượt ({aiUsage.totals.usagePercent}%)
                      </div>
                    </div>
                    <Button size="sm" variant="outline-secondary" onClick={() => navigate('/admin/scope-misses')}>
                      Rà soát Scope Misses &amp; Few-Shot
                    </Button>
                  </Card.Header>
                  <Card.Body>
                    {Array.isArray(aiUsage.adminAlerts) &&
                      aiUsage.adminAlerts.map((alert) => (
                        <Alert key={alert.type} variant={alert.severity === 'danger' ? 'danger' : 'warning'} className="mb-3">
                          <div className="fw-semibold">{alert.title}</div>
                          <div className="small mt-1">{alert.message}</div>
                          <div className="small mt-1 text-dark">{alert.recommendation}</div>
                        </Alert>
                      ))}
                    <Row className="g-3">
                      {aiUsage.purposes.map((item) => (
                        <Col key={item.purpose} md={4} sm={12}>
                          <div className="p-2 rounded border bg-light h-100">
                            <div className="d-flex justify-content-between align-items-center mb-1">
                              <span className="small fw-semibold">{item.label}</span>
                              <Badge bg={item.exhausted ? 'danger' : item.usagePercent >= 80 ? 'warning' : 'success'}>
                                {item.count}/{item.budget}
                              </Badge>
                            </div>
                            <div className="small text-muted">
                              Còn lại: <strong>{item.remaining}</strong> lượt • Tokens: {item.totalTokens.toLocaleString()}
                            </div>
                            {(Number(item.budgetRejectedCount || 0) > 0 || item.exhausted) && (
                              <div className="small text-warning-emphasis mt-1">
                                Ngân sách app chạm trần (<code>fallback_budget</code>):{' '}
                                <strong>{Number(item.budgetRejectedCount || 0)}</strong> lượt từ chối
                              </div>
                            )}
                            {Number(item.googleQuotaDailyCount || 0) > 0 && (
                              <div className="small text-danger mt-1">
                                Google API 429 hết RPD (<code>fallback_quota_daily</code>):{' '}
                                <strong>{item.googleQuotaDailyCount}</strong> lượt
                                {item.lastRetryAfterText ? ` (retry sau ${item.lastRetryAfterText})` : ''}
                              </div>
                            )}
                            {Number(item.googleQuotaRpmCount || 0) > 0 && (
                              <div className="small text-muted mt-1">
                                Google API giới hạn RPM (<code>fallback_quota_rpm</code>):{' '}
                                <strong>{item.googleQuotaRpmCount}</strong> lượt
                              </div>
                            )}
                          </div>
                        </Col>
                      ))}
                    </Row>
                  </Card.Body>
                </Card>
              </Col>
            )}

            {/* Thống kê AI Lễ tân 24/7 */}
            {aiStats && (
              <Col xl={12}>
                <Card className="shadow-sm border-0">
                  <Card.Header className="d-flex justify-content-between align-items-center py-3">
                    <Card.Title as="h5" className="mb-0">
                      Thống kê AI Lễ tân 24/7
                    </Card.Title>
                    <Button size="sm" variant="outline-primary" onClick={() => navigate('/admin/knowledge')}>
                      Quản lý KB & Câu chưa trả lời
                    </Button>
                  </Card.Header>
                  <Card.Body>
                    <Row className="g-3 mb-3">
                      <Col md={3} sm={6}>
                        <div className="p-2 rounded bg-light">
                          <div className="small text-muted">Giải quyết tự động (không cần lễ tân)</div>
                          <div className="fs-4 fw-bold text-primary">
                            {aiStats.resolvedWithoutHandoffRatePercent}%
                          </div>
                          <div className="small text-muted">{aiStats.resolvedWithoutHandoffCount}/{aiStats.totalChatSessions} phiên</div>
                        </div>
                      </Col>
                      <Col md={3} sm={6}>
                        <div className="p-2 rounded bg-light">
                          <div className="small text-muted">Đổi / Hủy lịch qua Chat</div>
                          <div className="fs-4 fw-bold text-success">
                            {aiStats.chatRescheduleCount} / {aiStats.chatCancelCount}
                          </div>
                          <div className="small text-muted">Đổi lịch / Hủy lịch</div>
                        </div>
                      </Col>
                      <Col md={3} sm={6}>
                        <div className="p-2 rounded bg-light">
                          <div className="small text-muted">Thời gian xử lý phiếu TB</div>
                          <div className="fs-4 fw-bold text-dark">
                            {aiStats.avgHandoffResolutionMinutes} phút
                          </div>
                          <div className="small text-muted">{aiStats.resolvedHandoffsCount} phiếu đã xử lý</div>
                        </div>
                      </Col>
                      <Col md={3} sm={6}>
                        <div className="p-2 rounded bg-light">
                          <div className="small text-muted">Slot lấp lại qua Waitlist (sau đổi chat)</div>
                          <div className="fs-4 fw-bold text-info">
                            {aiStats.waitlistSlotsFilledAfterChatReschedule}
                          </div>
                          <div className="small text-muted">{aiStats.waitlistBookedAfterChatReschedule} đã chốt đặt</div>
                        </div>
                      </Col>
                    </Row>
                    <Row className="g-3">
                      <Col md={6}>
                        <div className="small fw-semibold mb-1">Phiếu chuyển lễ tân theo lý do</div>
                        {aiStats.handoffsByReason.length === 0 ? (
                          <div className="small text-muted">Chưa có phiếu chuyển lễ tân.</div>
                        ) : (
                          <div className="d-flex flex-wrap gap-2">
                            {aiStats.handoffsByReason.map((r) => (
                              <Badge key={r.reason} bg="secondary">
                                {r.reason}: {r.count}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </Col>
                      <Col md={6}>
                        <div className="small fw-semibold mb-1">Top câu hỏi chưa trả lời được</div>
                        {aiStats.topUnansweredQuestions.length === 0 ? (
                          <div className="small text-muted">Chưa có câu hỏi bị trượt KB.</div>
                        ) : (
                          <ul className="small mb-0 ps-3">
                            {aiStats.topUnansweredQuestions.slice(0, 5).map((q) => (
                              <li key={q.id}>
                                {q.sampleQuestion} <Badge bg="warning" text="dark">{q.count}x</Badge>
                              </li>
                            ))}
                          </ul>
                        )}
                      </Col>
                    </Row>
                  </Card.Body>
                </Card>
              </Col>
            )}
          </Row>
        </>
      )}

      {/* ================= MODAL: XEM TẤT CẢ TÀI KHOẢN ================= */}
      <Modal
        show={showAllUsersModal}
        onHide={() => setShowAllUsersModal(false)}
        size="xl"
        centered
        scrollable
      >
        <Modal.Header closeButton className="border-bottom">
          <Modal.Title className="d-flex align-items-center gap-2">
            <span>Danh sách tất cả tài khoản</span>
            <Badge bg="primary" pill>
              {filteredUsers.length} / {enhancedUsers.length}
            </Badge>
          </Modal.Title>
        </Modal.Header>

        <Modal.Body className="p-4">
          {/* Bộ lọc và tìm kiếm */}
          <Row className="g-3 mb-3">
            <Col lg={6} md={12}>
              <InputGroup>
                <InputGroup.Text id="search-addon">
                  <Search size={16} strokeWidth={2} aria-hidden="true" />
                </InputGroup.Text>
                <Form.Control
                  placeholder="Tìm kiếm theo họ tên, email, số điện thoại..."
                  value={searchKeyword}
                  onChange={(e) => setSearchKeyword(e.target.value)}
                />
                {searchKeyword && (
                  <Button variant="outline-secondary" onClick={() => setSearchKeyword('')}>
                    Xóa
                  </Button>
                )}
              </InputGroup>
            </Col>

            <Col lg={3} sm={6}>
              <Form.Select
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
              >
                <option value="all">Tất cả vai trò</option>
                <option value="Patient">Bệnh nhân (Patient)</option>
                <option value="Doctor">Bác sĩ (Doctor)</option>
                <option value="Receptionist">Lễ tân (Receptionist)</option>
                <option value="Admin">Quản trị viên (Admin)</option>
              </Form.Select>
            </Col>

            <Col lg={3} sm={6}>
              <Form.Select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="all">Tất cả trạng thái</option>
                <option value="active">Đang hoạt động</option>
                <option value="locked">Đang bị khóa (tất cả)</option>
                <option value="booking_locked">Khóa đặt lịch (24h)</option>
                <option value="disabled">Khóa tài khoản (đăng nhập)</option>
              </Form.Select>
            </Col>
          </Row>

          {/* Bảng danh sách tài khoản */}
          <div className="table-responsive border rounded">
            <Table hover className="mb-0 align-middle">
              <thead className="table-light">
                <tr>
                  <th style={{ width: 80 }}>ID</th>
                  <th>Họ và tên</th>
                  <th>Email</th>
                  <th>Số điện thoại</th>
                  <th>Vai trò</th>
                  <th>Trạng thái</th>
                  <th className="text-end" style={{ width: 220 }}>Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {filteredUsers.length === 0 && (
                  <tr>
                    <td colSpan={7} className="text-center py-4 text-muted">
                      Không tìm thấy tài khoản nào phù hợp với bộ lọc
                    </td>
                  </tr>
                )}
                {filteredUsers.map((user) => (
                  <tr key={user.id}>
                    <td className="text-muted fw-bold">#{user.id}</td>
                    <td>
                      <div className="fw-medium">{user.fullName}</div>
                      {user.degree && (
                        <div className="text-muted small" style={{ fontSize: 12 }}>
                          {user.degree}
                        </div>
                      )}
                    </td>
                    <td>{user.email ?? '—'}</td>
                    <td>{user.phoneNumber ?? '—'}</td>
                    <td>{getRoleBadge(user.role)}</td>
                    <td>
                      {!user.isEnabled ? (
                        <Badge bg="danger" className="px-2 py-1">Khóa tài khoản</Badge>
                      ) : user.isBookingLockedActive ? (
                        <div>
                          <Badge bg="warning" text="dark" className="px-2 py-1">
                            Khóa đặt lịch
                          </Badge>
                          <div className="text-muted small mt-1" style={{ fontSize: 11.5 }}>
                            Tự mở: {formatUnlockTimeVi(user.bookingLockedUntil)}
                          </div>
                          {user.bookingLockedReason && (
                            <div className="text-muted small" style={{ fontSize: 11 }}>
                              {user.bookingLockedReason}
                            </div>
                          )}
                        </div>
                      ) : (
                        <Badge bg="success" className="px-2 py-1">Hoạt động</Badge>
                      )}
                    </td>
                    <td className="text-end">
                      {Number(currentUser?.id) === user.id ? (
                        <Badge bg="light" text="dark" className="border">
                          Đang đăng nhập
                        </Badge>
                      ) : (
                        <div className="d-inline-flex flex-wrap justify-content-end gap-1">
                          {user.isEnabled && user.isBookingLockedActive && (
                            <Button
                              size="sm"
                              variant="success"
                              disabled={actionLoadingId === user.id}
                              onClick={() => void handleUnlockBooking(user)}
                            >
                              {actionLoadingId === user.id ? (
                                <Spinner animation="border" size="sm" />
                              ) : (
                                'Mở khóa đặt lịch'
                              )}
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant={user.isEnabled ? 'outline-danger' : 'outline-success'}
                            disabled={actionLoadingId === user.id}
                            className="px-3"
                            onClick={() => void handleToggleLock(user)}
                          >
                            {actionLoadingId === user.id ? (
                              <Spinner animation="border" size="sm" />
                            ) : user.isEnabled ? (
                              'Khóa'
                            ) : (
                              'Mở khóa'
                            )}
                          </Button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </Modal.Body>

        <Modal.Footer className="border-top justify-content-between">
          <div className="text-muted small">
            Đang hiển thị <strong>{filteredUsers.length}</strong> trên tổng số <strong>{enhancedUsers.length}</strong> tài khoản
          </div>
          <Button variant="secondary" onClick={() => setShowAllUsersModal(false)}>
            Đóng
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}
