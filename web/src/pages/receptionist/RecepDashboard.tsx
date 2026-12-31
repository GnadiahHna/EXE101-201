import { useEffect, useState } from "react";
import { Card, Col, Row, Spinner, Modal, Table, Form, InputGroup, Badge, Toast, ToastContainer } from "react-bootstrap";
import { Link } from "react-router-dom";
import { CalendarCheck, CalendarClock, ShieldAlert, Sparkles, Ticket, Users, X } from "lucide-react";
import { fetchAllShiftsByDate } from "../../api/shift";
import { fetchAllByDate, toISODateInput } from "../../api/appointment";
import { fetchReceptionEvents } from "../../api/receptionist";
import { fetchVouchers } from "../../api/voucher";
import {
  fetchAdminPatients,
  fetchAllUsersIncludingDisabled,
  fetchDisabledUsers,
  unbanUser,
  unlockUserBooking,
  type AdminUser,
} from "../../api/admin";
import "../../styles/recep-dashboard.css";

function isBookingLockActive(user: AdminUser): boolean {
  if (!user.isBookingLocked) return false;
  if (!user.bookingLockedUntil) return true;
  const untilMs = new Date(user.bookingLockedUntil).getTime();
  return Number.isNaN(untilMs) ? true : untilMs > Date.now();
}

function formatUnlockTimeVi(iso?: string | null): string {
  if (!iso) return "sau 24 giờ";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "sau 24 giờ";
  return dt.toLocaleString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour12: false,
  });
}

function isPatientAccount(u: AdminUser): boolean {
  if (u.userType || u.role) {
    return (u.userType || u.role) === "Patient";
  }
  return !u.degree && !u.description && !u.experience;
}

// Component hiển thị Total Patients ở góc phải trên
function TotalPatientsCircle({ count }: { count: number }) {
  return (
    <div className="total-users-circle">
      <div className="total-users-circle__content">
        <div className="total-users-circle__label">Tổng bệnh nhân</div>
        <div className="total-users-circle__value tabular-nums">{count.toLocaleString("vi-VN")}</div>
      </div>
    </div>
  );
}

// Component card quản lý
function ManagementCard({
  title,
  description,
  icon,
  link,
  onClick,
  count,
  loading,
  countLabel = "items",
  highlightAlert = false,
}: {
  title: string;
  description: string;
  icon: React.ReactNode;
  link?: string;
  onClick?: () => void;
  count?: number;
  loading?: boolean;
  countLabel?: string;
  highlightAlert?: boolean;
}) {
  const cardContent = (
    <Card.Body className="management-card__body">
      <div className={`management-card__icon ${highlightAlert ? "management-card__icon--alert" : ""}`}>
        {icon}
      </div>
      <div className="management-card__content">
        <h5 className="management-card__title">{title}</h5>
        <p className="management-card__description">{description}</p>
        {loading ? (
          <div className="management-card__count">
            <Spinner animation="border" size="sm" />
          </div>
        ) : count !== undefined ? (
          <div className={`management-card__count tabular-nums ${highlightAlert ? "management-card__count--alert" : ""}`}>
            {count.toLocaleString("vi-VN")} {countLabel}
          </div>
        ) : null}
      </div>
    </Card.Body>
  );

  const cardClass = `management-card ${highlightAlert ? "management-card--alert" : ""}`;

  if (onClick) {
    return (
      <Card
        className={cardClass}
        style={{ cursor: "pointer" }}
        onClick={onClick}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onClick();
          }
        }}
      >
        {cardContent}
      </Card>
    );
  }

  return (
    <Card className={cardClass} as={Link} to={link || "#"}>
      {cardContent}
    </Card>
  );
}

// Icons (Lucide SVG, uniform strokeWidth)
const IconShift = <CalendarClock size={24} strokeWidth={1.85} aria-hidden="true" />;
const IconUsers = <Users size={24} strokeWidth={1.85} aria-hidden="true" />;
const IconAppointment = <CalendarCheck size={24} strokeWidth={1.85} aria-hidden="true" />;
const IconEvent = <Sparkles size={24} strokeWidth={1.85} aria-hidden="true" />;
const IconVoucher = <Ticket size={24} strokeWidth={1.85} aria-hidden="true" />;
const IconLocked = <ShieldAlert size={24} strokeWidth={1.85} aria-hidden="true" />;

type PatientWithStatus = AdminUser & {
  isEnabled?: boolean;
};

export default function RecepDashboard() {
  const [totalPatients, setTotalPatients] = useState<number>(0);
  const [loadingPatients, setLoadingPatients] = useState(true);
  const [stats, setStats] = useState({
    shifts: undefined as number | undefined,
    appointments: undefined as number | undefined,
    events: undefined as number | undefined,
    vouchers: undefined as number | undefined,
  });
  const [loadingStats, setLoadingStats] = useState(true);

  // Modal state for active patients
  const [showPatientsModal, setShowPatientsModal] = useState(false);
  const [patients, setPatients] = useState<PatientWithStatus[]>([]);
  const [loadingPatientsList, setLoadingPatientsList] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");

  // Modal state for disabled patients
  const [showDisabledModal, setShowDisabledModal] = useState(false);
  const [disabledPatients, setDisabledPatients] = useState<AdminUser[]>([]);
  const [loadingDisabledList, setLoadingDisabledList] = useState(false);
  const [searchTermDisabled, setSearchTermDisabled] = useState("");
  const [unbanningUserId, setUnbanningUserId] = useState<number | null>(null);

  // Modal state for confirm unban / unlock booking
  const [showUnbanConfirmModal, setShowUnbanConfirmModal] = useState(false);
  const [patientToUnban, setPatientToUnban] = useState<AdminUser | null>(null);
  const [unlockReason, setUnlockReason] = useState("");
  const [toast, setToast] = useState<{
    show: boolean;
    msg: string;
    variant: "success" | "danger";
  }>({ show: false, msg: "", variant: "success" });

  // Load total patients
  useEffect(() => {
    const loadTotalPatients = async () => {
      try {
        setLoadingPatients(true);
        
        // Receptionist có thể không có quyền /admin/patients
        // Nên dùng /admin/all-including-disabled và filter patients
        let patientsCount = 0;
        
        try {
          // Thử /admin/patients trước (nếu có quyền Admin)
          const patientsList = await fetchAdminPatients();
          patientsCount = patientsList.length;
          console.log("Loaded patients from /admin/patients:", patientsCount);
        } catch (err) {
          console.warn("Cannot access /admin/patients (may need Admin role), trying /admin/all-including-disabled...", err);
          
          // Fallback: dùng /admin/all-including-disabled (Receptionist có quyền)
          try {
            const allUsers = await fetchAllUsersIncludingDisabled();
            console.log("Loaded all users including disabled:", allUsers.length);
            
            // Filter để lấy patients (không có degree/description/experience - đặc điểm của patients)
            // Và chỉ đếm active patients (isEnabled !== false)
            const patients = allUsers.filter(u => 
              !u.degree && 
              !u.description && 
              !u.experience &&
              (u.isEnabled === undefined || u.isEnabled === true) // Chỉ đếm active patients
            );
            patientsCount = patients.length;
            console.log("Filtered patients from all users:", patientsCount);
          } catch (err2) {
            console.error("Failed to load from /admin/all-including-disabled:", err2);
            patientsCount = 0;
          }
        }
        
        setTotalPatients(patientsCount);
      } catch (err) {
        console.error("Unexpected error loading total patients:", err);
        setTotalPatients(0);
      } finally {
        setLoadingPatients(false);
      }
    };

    void loadTotalPatients();
  }, []);

  // Load all stats from API
  useEffect(() => {
    const loadStats = async () => {
      try {
        setLoadingStats(true);
        const today = toISODateInput(new Date());

        // Load tất cả stats song song
        const [shiftsResult, appointmentsResult, eventsResult, vouchersResult, disabledResult] = await Promise.allSettled([
          // 1. Load shifts cho ngày hôm nay
          fetchAllShiftsByDate(today).catch(() => []),
          
          // 2. Load appointments cho ngày hôm nay
          fetchAllByDate(today).then(res => res.ok && res.data ? res.data : []).catch(() => []),
          
          // 3. Load events
          fetchReceptionEvents().catch(() => []),
          
          // 4. Load vouchers
          fetchVouchers().catch(() => []),
          
          // 5. Load disabled users to count disabled patients
          fetchDisabledUsers().catch(() => []),
        ]);

        // Xử lý kết quả
        const shifts = shiftsResult.status === 'fulfilled' ? shiftsResult.value : [];
        const appointments = appointmentsResult.status === 'fulfilled' ? appointmentsResult.value : [];
        const events = eventsResult.status === 'fulfilled' ? eventsResult.value : [];
        const vouchers = vouchersResult.status === 'fulfilled' ? vouchersResult.value : [];
        const allDisabled = disabledResult.status === 'fulfilled' ? disabledResult.value : [];

        // Filter disabled or booking-locked patients
        const disabledPatientsList = Array.isArray(allDisabled)
          ? allDisabled.filter(isPatientAccount)
          : [];
        
        setDisabledPatients(disabledPatientsList);

        setStats({
          shifts: Array.isArray(shifts) ? shifts.length : 0,
          appointments: Array.isArray(appointments) ? appointments.length : 0,
          events: Array.isArray(events) ? events.length : 0,
          vouchers: Array.isArray(vouchers) ? vouchers.length : 0,
        });
      } catch (err) {
        console.error("Failed to load stats:", err);
        // Giữ nguyên giá trị undefined để hiển thị loading
      } finally {
        setLoadingStats(false);
      }
    };

    void loadStats();
  }, []);

  // Load patients when modal opens (including disabled)
  const handleOpenPatientsModal = async () => {
    setShowPatientsModal(true);
    setLoadingPatientsList(true);
    try {
      console.log("Opening patients modal, loading data...");
      
      let activePatients: AdminUser[] = [];
      let allUsers: AdminUser[] = [];
      
      // Strategy 1: Thử /admin/patients (nếu có quyền Admin)
      try {
        activePatients = await fetchAdminPatients();
        console.log("✓ Loaded active patients from /admin/patients:", activePatients.length);
      } catch (err) {
        console.warn("✗ Cannot access /admin/patients (Receptionist may not have permission)", err);
      }
      
      // Strategy 2: Load all users including disabled (Receptionist có quyền)
      try {
        allUsers = await fetchAllUsersIncludingDisabled();
        console.log("✓ Loaded all users including disabled:", allUsers.length);
        
        // Nếu chưa có activePatients, filter từ allUsers
        if (activePatients.length === 0) {
          // Filter patients: không có degree/description/experience và isEnabled = true
          activePatients = allUsers.filter(u => 
            !u.degree && 
            !u.description && 
            !u.experience
          );
          console.log("✓ Filtered active patients from all users:", activePatients.length);
        }
      } catch (err) {
        console.error("✗ Failed to load all users including disabled:", err);
      }
      
      // Build complete patients list with status
      const patientsWithStatus: PatientWithStatus[] = [];
      const activePatientIds = new Set(activePatients.map(p => p.id));
      
      // Add active patients
      activePatients.forEach(p => {
        patientsWithStatus.push({ ...p, isEnabled: true });
      });
      
      // Add disabled patients from allUsers
      if (allUsers.length > 0) {
        allUsers.forEach(user => {
          // Skip if already added as active
          if (activePatientIds.has(user.id)) return;
          
          // Check if this is a disabled patient (not doctor/receptionist)
          const isLikelyPatient = !user.degree && !user.description && !user.experience;
          if (isLikelyPatient) {
            patientsWithStatus.push({ ...user, isEnabled: false });
          }
        });
      }
      
      console.log("✓ Final patients list:", patientsWithStatus.length);
      console.log("  - Active:", patientsWithStatus.filter(p => p.isEnabled !== false).length);
      console.log("  - Disabled:", patientsWithStatus.filter(p => p.isEnabled === false).length);
      
      setPatients(patientsWithStatus);
      
      if (patientsWithStatus.length === 0) {
        console.warn("⚠ No patients found. Possible reasons:");
        console.warn("  1. No patients in database");
        console.warn("  2. API permission issues");
        console.warn("  3. All users have degree/description (might be doctors)");
      }
    } catch (err) {
      console.error("✗ Unexpected error loading patients:", err);
      setPatients([]);
    } finally {
      setLoadingPatientsList(false);
    }
  };

  // Filter patients by search term
  const filteredPatients = patients.filter((patient) => {
    const search = searchTerm.toLowerCase();
    return (
      patient.fullName?.toLowerCase().includes(search) ||
      patient.email?.toLowerCase().includes(search) ||
      patient.phoneNumber?.toLowerCase().includes(search)
    );
  });

  // Load disabled patients when modal opens
  const handleOpenDisabledModal = async () => {
    setShowDisabledModal(true);
    setLoadingDisabledList(true);
    try {
      console.log("Opening disabled patients modal, loading data...");
      
      // Load disabled users from API
      const allDisabled = await fetchDisabledUsers();
      console.log("✓ Loaded disabled users:", allDisabled.length);
      
      // Filter to get only patients (not doctors/receptionists)
      const disabledPatientsList = allDisabled.filter(isPatientAccount);
      
      console.log("✓ Filtered disabled patients:", disabledPatientsList.length);
      setDisabledPatients(disabledPatientsList);
    } catch (err) {
      console.error("✗ Failed to load disabled patients:", err);
      setDisabledPatients([]);
    } finally {
      setLoadingDisabledList(false);
    }
  };

  // Filter disabled patients by search term
  const filteredDisabledPatients = disabledPatients.filter((patient) => {
    const search = searchTermDisabled.toLowerCase();
    return (
      patient.fullName?.toLowerCase().includes(search) ||
      patient.email?.toLowerCase().includes(search) ||
      patient.phoneNumber?.toLowerCase().includes(search)
    );
  });

  // Handle click unban / unlock button - show confirm modal
  const handleClickUnban = (patient: AdminUser) => {
    setPatientToUnban(patient);
    setUnlockReason("");
    setShowUnbanConfirmModal(true);
  };

  // Handle confirm unban / unlock booking
  const handleConfirmUnban = async () => {
    if (!patientToUnban) return;

    const patientId = patientToUnban.id;
    const isBookingOnlyLock = patientToUnban.isEnabled !== false && isBookingLockActive(patientToUnban);
    const trimmedReason = unlockReason.trim() || undefined;
    setShowUnbanConfirmModal(false);
    setUnbanningUserId(patientId);

    try {
      if (isBookingOnlyLock) {
        await unlockUserBooking(patientId, trimmedReason);
      } else {
        await unbanUser(patientId, trimmedReason);
      }

      // Reload locked patients & update patients modal list if open
      setLoadingDisabledList(true);
      try {
        const allDisabled = await fetchDisabledUsers();
        setDisabledPatients(allDisabled.filter(isPatientAccount));

        const activePatients = await fetchAdminPatients().catch(() => []);
        setTotalPatients(activePatients.length);
        setPatients((prev) =>
          prev.map((p) =>
            p.id === patientId
              ? {
                  ...p,
                  isEnabled: true,
                  isBookingLocked: false,
                  bookingLockedAt: null,
                  bookingLockedUntil: null,
                  bookingLockedReason: null,
                }
              : p,
          ),
        );
      } catch (reloadErr) {
        console.error("Failed to reload locked patients:", reloadErr);
        setDisabledPatients((prev) => prev.filter((p) => p.id !== patientId));
      } finally {
        setLoadingDisabledList(false);
      }

      setToast({
        show: true,
        msg: isBookingOnlyLock
          ? `Đã mở khóa quyền đặt lịch cho "${patientToUnban.fullName}" thành công.`
          : `Đã mở khóa tài khoản "${patientToUnban.fullName}" thành công.`,
        variant: "success",
      });
    } catch (err) {
      console.error("✗ Failed to unlock patient:", err);
      const errorMessage = err instanceof Error ? err.message : "Không thể thực hiện thao tác";
      setToast({
        show: true,
        msg: `Lỗi: ${errorMessage}`,
        variant: "danger",
      });
    } finally {
      setUnbanningUserId(null);
      setPatientToUnban(null);
      setUnlockReason("");
    }
  };

  return (
    <div className="recep-dashboard">
      <ToastContainer position="top-end" className="p-3" style={{ zIndex: 1100 }}>
        <Toast
          show={toast.show}
          bg={toast.variant}
          onClose={() => setToast((prev) => ({ ...prev, show: false }))}
          delay={4000}
          autohide
        >
          <Toast.Body className="text-white fw-semibold">{toast.msg}</Toast.Body>
        </Toast>
      </ToastContainer>

      {/* Header với Total Users Circle */}
      <div className="recep-dashboard__header">
        <div>
          <h2 className="recep-dashboard__title">Tổng quan Lễ tân</h2>
          <p className="recep-dashboard__subtitle">Quản lý và theo dõi các hoạt động của phòng khám</p>
        </div>
        <div className="recep-dashboard__header-right">
          {loadingPatients ? (
            <div className="total-users-circle total-users-circle--loading">
              <Spinner animation="border" size="sm" />
            </div>
          ) : (
            <TotalPatientsCircle count={totalPatients} />
          )}
        </div>
      </div>

      {/* Management Cards Grid */}
      <Row className="g-4 mt-3">
        <Col md={6} lg={4}>
          <ManagementCard
            title="Quản lý Ca làm việc"
            description="Xem và quản lý các ca làm việc của bác sĩ"
            icon={IconShift}
            link="/receptionist/shift"
            count={stats.shifts}
            loading={loadingStats}
            countLabel="ca hôm nay"
          />
        </Col>

        <Col md={6} lg={4}>
          <ManagementCard
            title="Quản lý Tài khoản"
            description="Xem và quản lý các tài khoản bệnh nhân"
            icon={IconUsers}
            onClick={handleOpenPatientsModal}
            count={totalPatients}
            loading={loadingPatients}
            countLabel="bệnh nhân"
          />
        </Col>

        <Col md={6} lg={4}>
          <ManagementCard
            title="Quản lý Lịch hẹn"
            description="Xem và quản lý các lịch hẹn khám bệnh"
            icon={IconAppointment}
            link="/receptionist/appointment"
            count={stats.appointments}
            loading={loadingStats}
            countLabel="lịch hẹn hôm nay"
          />
        </Col>

        <Col md={6} lg={4}>
          <ManagementCard
            title="Quản lý Sự kiện"
            description="Xem và quản lý các sự kiện của phòng khám"
            icon={IconEvent}
            link="/receptionist/events"
            count={stats.events}
            loading={loadingStats}
            countLabel="sự kiện"
          />
        </Col>

        <Col md={6} lg={4}>
          <ManagementCard
            title="Quản lý Phiếu giảm giá"
            description="Xem và quản lý các voucher của khách hàng"
            icon={IconVoucher}
            link="/receptionist/vouchers"
            count={stats.vouchers}
            loading={loadingStats}
            countLabel="voucher"
          />
        </Col>

        <Col md={6} lg={4}>
          <ManagementCard
            title="Danh sách tài khoản bị khóa"
            description="Xem và mở khóa tài khoản hoặc quyền đặt lịch (24h) của bệnh nhân"
            icon={IconLocked}
            onClick={handleOpenDisabledModal}
            count={disabledPatients.length}
            loading={loadingStats}
            countLabel="tài khoản bị khóa"
            highlightAlert={disabledPatients.length > 0}
          />
        </Col>
      </Row>

      {/* Patients Modal */}
      <Modal
        show={showPatientsModal}
        onHide={() => {
          setShowPatientsModal(false);
          setSearchTerm("");
        }}
        size="lg"
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>Danh sách Tài khoản Bệnh nhân</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {/* Search */}
          <Form.Group className="mb-3">
            <InputGroup>
              <Form.Control
                type="text"
                placeholder="Tìm kiếm theo tên, email hoặc số điện thoại..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
              {searchTerm && (
                <button
                  type="button"
                  className="btn btn-outline-secondary d-inline-flex align-items-center"
                  onClick={() => setSearchTerm("")}
                  aria-label="Xóa từ khóa tìm kiếm"
                >
                  <X size={15} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
            </InputGroup>
          </Form.Group>

          {/* Patients Table */}
          {loadingPatientsList ? (
            <div className="d-flex justify-content-center align-items-center py-5">
              <Spinner animation="border" />
              <span className="ms-2">Đang tải danh sách bệnh nhân...</span>
            </div>
          ) : filteredPatients.length === 0 ? (
            <div className="text-center text-muted py-5">
              {searchTerm ? "Không tìm thấy bệnh nhân phù hợp" : "Không có bệnh nhân nào"}
            </div>
          ) : (
            <div className="table-responsive" style={{ maxHeight: "500px", overflowY: "auto" }}>
              <Table hover striped className="align-middle mb-0">
                <thead className="table-light sticky-top">
                  <tr>
                    <th style={{ width: "50px" }}>ID</th>
                    <th>Họ và tên</th>
                    <th>Email</th>
                    <th>Số điện thoại</th>
                    <th>Trạng thái</th>
                    <th style={{ width: "130px" }}>Hành động</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredPatients.map((patient) => {
                    const bookingLocked = isBookingLockActive(patient);
                    const disabled = patient.isEnabled === false;
                    return (
                      <tr key={patient.id}>
                        <td>
                          <Badge bg="secondary">#{patient.id}</Badge>
                        </td>
                        <td>
                          <strong>{patient.fullName || "—"}</strong>
                        </td>
                        <td>{patient.email || "—"}</td>
                        <td>{patient.phoneNumber || "—"}</td>
                        <td>
                          {disabled ? (
                            <Badge bg="danger">Khóa tài khoản</Badge>
                          ) : bookingLocked ? (
                            <div>
                              <Badge bg="warning" text="dark">Khóa đặt lịch</Badge>
                              <div className="text-muted small" style={{ fontSize: "11.5px" }}>
                                Tự mở: {formatUnlockTimeVi(patient.bookingLockedUntil)}
                              </div>
                            </div>
                          ) : (
                            <Badge bg="success">Hoạt động</Badge>
                          )}
                        </td>
                        <td>
                          {disabled || bookingLocked ? (
                            unbanningUserId === patient.id ? (
                              <Spinner animation="border" size="sm" />
                            ) : (
                              <button
                                className="btn btn-sm btn-success"
                                onClick={() => handleClickUnban(patient)}
                                disabled={unbanningUserId !== null}
                              >
                                {disabled ? "Mở khóa TK" : "Mở đặt lịch"}
                              </button>
                            )
                          ) : (
                            <span className="text-muted small">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            </div>
          )}

          {/* Summary */}
          {!loadingPatientsList && (
            <div className="mt-3 text-muted small">
              Hiển thị {filteredPatients.length} / {patients.length} bệnh nhân
              {searchTerm && ` (đã lọc theo: "${searchTerm}")`}
            </div>
          )}
        </Modal.Body>
        <Modal.Footer>
          <div className="text-muted small me-auto">
            Tổng số: <strong>{patients.length}</strong> bệnh nhân
          </div>
          <button
            className="btn btn-secondary"
            onClick={() => {
              setShowPatientsModal(false);
              setSearchTerm("");
            }}
          >
            Đóng
          </button>
        </Modal.Footer>
      </Modal>

      {/* Disabled Patients Modal */}
      <Modal
        show={showDisabledModal}
        onHide={() => {
          setShowDisabledModal(false);
          setSearchTermDisabled("");
        }}
        size="lg"
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>Danh sách Tài khoản Bị khóa</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {/* Search */}
          <Form.Group className="mb-3">
            <InputGroup>
              <Form.Control
                type="text"
                placeholder="Tìm kiếm theo tên, email hoặc số điện thoại..."
                value={searchTermDisabled}
                onChange={(e) => setSearchTermDisabled(e.target.value)}
              />
              {searchTermDisabled && (
                <button
                  type="button"
                  className="btn btn-outline-secondary d-inline-flex align-items-center"
                  onClick={() => setSearchTermDisabled("")}
                  aria-label="Xóa từ khóa tìm kiếm"
                >
                  <X size={15} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
            </InputGroup>
          </Form.Group>

          {/* Disabled Patients Table */}
          {loadingDisabledList ? (
            <div className="d-flex justify-content-center align-items-center py-5">
              <Spinner animation="border" />
              <span className="ms-2">Đang tải danh sách tài khoản bị khóa...</span>
            </div>
          ) : filteredDisabledPatients.length === 0 ? (
            <div className="text-center text-muted py-5">
              {searchTermDisabled ? "Không tìm thấy tài khoản bị khóa phù hợp" : "Không có tài khoản nào bị khóa"}
            </div>
          ) : (
            <div className="table-responsive" style={{ maxHeight: "500px", overflowY: "auto" }}>
              <Table hover striped className="align-middle mb-0">
                <thead className="table-light sticky-top">
                  <tr>
                    <th style={{ width: "50px" }}>ID</th>
                    <th>Họ và tên</th>
                    <th>Email / SĐT</th>
                    <th>Loại khóa &amp; Thời hạn</th>
                    <th style={{ width: "135px" }}>Hành động</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDisabledPatients.map((patient) => {
                    const disabled = patient.isEnabled === false;
                    const bookingLocked = isBookingLockActive(patient);
                    return (
                      <tr key={patient.id}>
                        <td>
                          <Badge bg="secondary">#{patient.id}</Badge>
                        </td>
                        <td>
                          <strong>{patient.fullName || "—"}</strong>
                        </td>
                        <td>
                          <div>{patient.email || "—"}</div>
                          {patient.phoneNumber && (
                            <div className="text-muted small">{patient.phoneNumber}</div>
                          )}
                        </td>
                        <td>
                          {disabled && (
                            <div className="mb-1">
                              <Badge bg="danger">Khóa tài khoản (đăng nhập)</Badge>
                            </div>
                          )}
                          {bookingLocked && (
                            <div>
                              <Badge bg="warning" text="dark">
                                Khóa đặt lịch (24h)
                              </Badge>
                              <div className="text-muted small mt-1" style={{ fontSize: "12px" }}>
                                Tự mở: <strong>{formatUnlockTimeVi(patient.bookingLockedUntil)}</strong>
                              </div>
                              {patient.bookingLockedReason && (
                                <div className="text-muted small" style={{ fontSize: "11.5px" }}>
                                  {patient.bookingLockedReason}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          {unbanningUserId === patient.id ? (
                            <Spinner animation="border" size="sm" />
                          ) : (
                            <button
                              className="btn btn-sm btn-success"
                              onClick={() => handleClickUnban(patient)}
                              disabled={unbanningUserId !== null}
                            >
                              {disabled ? "Mở khóa TK" : "Mở đặt lịch"}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            </div>
          )}

          {/* Summary */}
          {!loadingDisabledList && (
            <div className="mt-3 text-muted small">
              Hiển thị {filteredDisabledPatients.length} / {disabledPatients.length} tài khoản bị khóa
              {searchTermDisabled && ` (đã lọc theo: "${searchTermDisabled}")`}
            </div>
          )}
        </Modal.Body>
        <Modal.Footer>
          <div className="text-muted small me-auto">
            Tổng số: <strong>{disabledPatients.length}</strong> tài khoản bị khóa
          </div>
          <button
            className="btn btn-secondary"
            onClick={() => {
              setShowDisabledModal(false);
              setSearchTermDisabled("");
            }}
          >
            Đóng
          </button>
        </Modal.Footer>
      </Modal>

      {/* Confirm Unban Modal */}
      <Modal
        show={showUnbanConfirmModal}
        onHide={() => {
          setShowUnbanConfirmModal(false);
          setPatientToUnban(null);
        }}
        centered
      >
        <Modal.Header closeButton>
          <Modal.Title>
            {patientToUnban && patientToUnban.isEnabled !== false && isBookingLockActive(patientToUnban)
              ? "Xác nhận Mở khóa Quyền đặt lịch"
              : "Xác nhận Mở khóa Tài khoản"}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {patientToUnban && (
            <div>
              <p className="mb-3">
                {patientToUnban.isEnabled !== false && isBookingLockActive(patientToUnban)
                  ? "Bạn có chắc chắn muốn mở khóa quyền đặt lịch khám mới sớm cho bệnh nhân này?"
                  : "Bạn có chắc chắn muốn mở khóa tài khoản bệnh nhân này?"}
              </p>
              <div className="border rounded p-3 bg-light">
                <div className="mb-2">
                  <strong>ID:</strong> <Badge bg="secondary">#{patientToUnban.id}</Badge>
                </div>
                <div className="mb-2">
                  <strong>Họ và tên:</strong> {patientToUnban.fullName || "—"}
                </div>
                <div className="mb-2">
                  <strong>Email:</strong> {patientToUnban.email || "—"}
                </div>
                <div className="mb-2">
                  <strong>Số điện thoại:</strong> {patientToUnban.phoneNumber || "—"}
                </div>
                {isBookingLockActive(patientToUnban) && (
                  <div className="mb-0">
                    <strong>Mốc tự mở khóa:</strong>{" "}
                    <span className="text-danger fw-semibold">
                      {formatUnlockTimeVi(patientToUnban.bookingLockedUntil)}
                    </span>
                    {patientToUnban.bookingLockedReason && (
                      <div className="small text-muted mt-1">{patientToUnban.bookingLockedReason}</div>
                    )}
                  </div>
                )}
              </div>
              <Form.Group className="mt-3">
                <Form.Label className="small fw-semibold">Lý do mở khóa (tùy chọn)</Form.Label>
                <Form.Control
                  size="sm"
                  type="text"
                  placeholder="VD: Bệnh nhân gọi hotline 1900 6868 xác nhận hủy nhầm..."
                  value={unlockReason}
                  onChange={(e) => setUnlockReason(e.target.value)}
                />
              </Form.Group>
              <div className="alert alert-warning mt-3 mb-0">
                <small>
                  <strong>Lưu ý:</strong>{" "}
                  {patientToUnban.isEnabled !== false && isBookingLockActive(patientToUnban)
                    ? "Sau khi mở khóa, bệnh nhân có thể đặt lịch khám mới lại ngay lập tức (không cần chờ hết 24 giờ) và sẽ nhận được thông báo xác nhận."
                    : "Sau khi mở khóa, tài khoản này sẽ có thể đăng nhập và đặt lịch bình thường."}
                </small>
              </div>
            </div>
          )}
        </Modal.Body>
        <Modal.Footer>
          <button
            className="btn btn-secondary"
            onClick={() => {
              setShowUnbanConfirmModal(false);
              setPatientToUnban(null);
            }}
            disabled={unbanningUserId !== null}
          >
            Hủy
          </button>
          <button
            className="btn btn-success"
            onClick={handleConfirmUnban}
            disabled={unbanningUserId !== null}
          >
            {unbanningUserId !== null ? (
              <>
                <Spinner animation="border" size="sm" className="me-2" />
                Đang xử lý...
              </>
            ) : (
              "Xác nhận Mở khóa"
            )}
          </button>
        </Modal.Footer>
      </Modal>
    </div>
  );
}
