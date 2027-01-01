import { useEffect, useRef, useState } from "react";
import {
  Alert,
  Badge,
  Button,
  Container,
  Form,
  InputGroup,
  Modal,
  Spinner,
  Table,
} from "react-bootstrap";
import {
  fetchDoctorPatientHistory,
  fetchDoctorPatients,
  type DoctorPatientHistoryResponse,
  type DoctorPatientSummary,
  type PaginationMeta,
} from "../../api/emr";
import AppointmentStatus, { normStatus } from "../../components/appointment/AppointmentStatus";
import PrescriptionPrintModal from "../../components/prescription/PrescriptionPrintModal";
import Paging from "../../components/common/Paging";

const formatDateVi = (value?: string | null) => {
  if (!value) return "—";
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
    const [y, m, d] = value.slice(0, 10).split("-");
    return `${d}/${m}/${y}`;
  }
  return value;
};

export default function DoctorPatients() {
  const [patients, setPatients] = useState<DoctorPatientSummary[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta>({
    page: 1,
    limit: 20,
    total: 0,
    totalPages: 1,
  });
  const [searchInput, setSearchInput] = useState<string>("");
  const [activeSearch, setActiveSearch] = useState<string>("");
  const [searchTrigger, setSearchTrigger] = useState<number>(0);
  const [page, setPage] = useState<number>(1);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>("");

  const listRequestIdRef = useRef<number>(0);
  const historyRequestIdRef = useRef<number>(0);

  const [showHistory, setShowHistory] = useState<boolean>(false);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [historyError, setHistoryError] = useState<string>("");
  const [historyData, setHistoryData] = useState<DoctorPatientHistoryResponse | null>(null);

  const [printTarget, setPrintTarget] = useState<{
    appointmentId: number;
    patientIndex: number;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const reqId = ++listRequestIdRef.current;
    (async () => {
      setLoading(true);
      const res = await fetchDoctorPatients({
        search: activeSearch || undefined,
        page,
        limit: 20,
      });
      if (cancelled || reqId !== listRequestIdRef.current) return;
      if (res.ok) {
        setPatients(res.data);
        if (res.pagination) setPagination(res.pagination);
        setError("");
      } else {
        setError(res.error || "Không thể tải danh sách bệnh nhân.");
        setPatients([]);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
      listRequestIdRef.current += 1;
    };
  }, [activeSearch, page, searchTrigger]);

  const openPatientHistory = async (patient: DoctorPatientSummary) => {
    const reqId = ++historyRequestIdRef.current;
    setShowHistory(true);
    setHistoryLoading(true);
    setHistoryError("");
    setHistoryData(null);
    const res = await fetchDoctorPatientHistory(patient.patientKey);
    if (reqId !== historyRequestIdRef.current) return;
    if (res.ok && res.data) {
      setHistoryData(res.data);
    } else {
      setHistoryError(res.error || "Không thể tải lịch sử khám.");
    }
    setHistoryLoading(false);
  };

  const closeHistoryModal = () => {
    historyRequestIdRef.current += 1;
    setShowHistory(false);
    setHistoryLoading(false);
    setHistoryError("");
    setHistoryData(null);
  };

  const handleSearch = () => {
    setPage(1);
    setActiveSearch(searchInput.trim());
    setSearchTrigger((n) => n + 1);
  };

  return (
    <Container fluid className="py-4">
      <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-3">
        <div>
          <h4 className="mb-1">Bệnh nhân của tôi</h4>
          <p className="text-muted small mb-0">
            Tra cứu lịch sử khám, chẩn đoán ICD-10, dị ứng và đơn thuốc của bệnh nhân bạn phụ trách.
          </p>
        </div>
        <InputGroup style={{ maxWidth: 360 }}>
          <Form.Control
            placeholder="Tìm tên, SĐT, chẩn đoán, ICD-10..."
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSearch();
            }}
          />
          <Button variant="primary" onClick={handleSearch}>
            Tìm
          </Button>
          {activeSearch && (
            <Button
              variant="outline-secondary"
              onClick={() => {
                setSearchInput("");
                setActiveSearch("");
                setPage(1);
                setSearchTrigger((n) => n + 1);
              }}
            >
              Xóa
            </Button>
          )}
        </InputGroup>
      </div>

      {error && <Alert variant="danger">{error}</Alert>}

      <div className="bg-white border rounded-3 p-3 shadow-sm">
        <Table responsive hover className="align-middle mb-2">
          <thead className="table-light">
            <tr>
              <th>Họ và tên</th>
              <th>Liên hệ</th>
              <th>Dị ứng / Bệnh nền</th>
              <th>Chẩn đoán gần nhất</th>
              <th>Lần khám</th>
              <th>Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr>
                <td colSpan={6} className="text-center py-4">
                  <Spinner animation="border" size="sm" className="me-2" />
                  Đang tải danh sách bệnh nhân...
                </td>
              </tr>
            )}
            {!loading && patients.length === 0 && (
              <tr>
                <td colSpan={6} className="text-center text-muted py-4">
                  Chưa có bệnh nhân phù hợp.
                </td>
              </tr>
            )}
            {!loading &&
              patients.map((patient) => (
                <tr key={patient.patientKey}>
                  <td>
                    <div className="fw-semibold">{patient.fullName}</div>
                    <div className="small text-muted">
                      {patient.gender === "Male" ? "Nam" : patient.gender === "Female" ? "Nữ" : "Khác"}
                      {patient.dob ? ` · NS: ${formatDateVi(patient.dob)}` : ""}
                    </div>
                  </td>
                  <td className="small">{patient.phoneNumber || "—"}</td>
                  <td className="small">
                    {patient.allergies.length > 0 ? (
                      <Badge bg="danger" className="me-1">
                        ⚠️ {patient.allergies.join(", ")}
                      </Badge>
                    ) : (
                      <span className="text-muted">Chưa ghi nhận dị ứng</span>
                    )}
                    {patient.medicalHistory.length > 0 && (
                      <div className="text-muted mt-1">{patient.medicalHistory.join(", ")}</div>
                    )}
                  </td>
                  <td className="small">
                    {patient.latestIcd10Code ? (
                      <Badge bg="info" text="dark" className="me-1">
                        {patient.latestIcd10Code}
                      </Badge>
                    ) : null}
                    {patient.latestDiagnosis || patient.latestIcd10Name || "—"}
                    {patient.latestFollowUpDate && (
                      <div className="text-muted">Tái khám: {formatDateVi(patient.latestFollowUpDate)}</div>
                    )}
                  </td>
                  <td className="small">
                    <div>
                      <strong>{patient.visitCount}</strong> lượt ({patient.completedCount} hoàn tất)
                    </div>
                    <div className="text-muted">
                      Gần nhất: {formatDateVi(patient.latestVisitDate)}
                    </div>
                  </td>
                  <td>
                    <Button
                      size="sm"
                      variant="outline-primary"
                      onClick={() => openPatientHistory(patient)}
                    >
                      Xem lịch sử
                    </Button>
                  </td>
                </tr>
              ))}
          </tbody>
        </Table>
        <Paging
          total={pagination.total}
          page={page}
          pageSize={pagination.limit}
          onChange={setPage}
        />
      </div>

      {/* Patient History Modal */}
      <Modal show={showHistory} onHide={closeHistoryModal} size="xl" centered scrollable>
        <Modal.Header closeButton>
          <Modal.Title>
            Lịch sử khám: {historyData?.patient.fullName || "..."}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {historyLoading ? (
            <div className="text-center py-5">
              <Spinner animation="border" size="sm" className="me-2" />
              Đang tải lịch sử khám...
            </div>
          ) : historyError ? (
            <Alert variant="danger">{historyError}</Alert>
          ) : historyData ? (
            <>
              <div className="p-3 rounded bg-light border mb-3">
                <div className="row g-2 small">
                  <div className="col-md-4">
                    <strong>Họ tên:</strong> {historyData.patient.fullName}
                  </div>
                  <div className="col-md-4">
                    <strong>SĐT:</strong> {historyData.patient.phoneNumber || "—"}
                  </div>
                  <div className="col-md-4">
                    <strong>Tổng lượt khám:</strong> {historyData.patient.visitCount}
                  </div>
                  <div className="col-md-6">
                    <strong>Dị ứng:</strong>{" "}
                    {historyData.patient.allergies.length > 0 ? (
                      <span className="text-danger fw-semibold">
                        {historyData.patient.allergies.join(", ")}
                      </span>
                    ) : (
                      "Chưa ghi nhận"
                    )}
                  </div>
                  <div className="col-md-6">
                    <strong>Tiền sử bệnh lý:</strong>{" "}
                    {historyData.patient.medicalHistory.length > 0
                      ? historyData.patient.medicalHistory.join(", ")
                      : "—"}
                  </div>
                </div>
              </div>

              {historyData.visits.map((visit) => (
                <div key={`${visit.appointmentId}-${visit.patientIndex}`} className="border rounded p-3 mb-3">
                  <div className="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
                    <div>
                      <strong>#{visit.appointmentNo}</strong> · {formatDateVi(visit.appointmentDate)}{" "}
                      {visit.appointmentTime}
                      {visit.specialtyName ? ` · ${visit.specialtyName}` : ""}
                    </div>
                    <div className="d-flex gap-2 align-items-center">
                      <AppointmentStatus status={normStatus(visit.status)} withBadge />
                      {visit.prescriptions.length > 0 && (
                        <Button
                          size="sm"
                          variant="outline-info"
                          onClick={() =>
                            setPrintTarget({
                              appointmentId: visit.appointmentId,
                              patientIndex: visit.patientIndex,
                            })
                          }
                        >
                          In / Tải PDF (TT 52)
                        </Button>
                      )}
                    </div>
                  </div>

                  {visit.medicalRecord ? (
                    <div className="small bg-light p-2 rounded mb-2">
                      <div>
                        <strong>Chẩn đoán:</strong>{" "}
                        {visit.medicalRecord.icd10Code ? `[${visit.medicalRecord.icd10Code}] ` : ""}
                        {visit.medicalRecord.diagnosis || visit.medicalRecord.icd10Name || "—"}
                      </div>
                      {visit.medicalRecord.clinicalExamNotes && (
                        <div>
                          <strong>Ghi chú khám:</strong> {visit.medicalRecord.clinicalExamNotes}
                        </div>
                      )}
                      {visit.medicalRecord.treatmentPlan && (
                        <div>
                          <strong>Hướng xử trí:</strong> {visit.medicalRecord.treatmentPlan}
                        </div>
                      )}
                      {visit.medicalRecord.followUpDate && (
                        <div>
                          <strong>Tái khám:</strong> {formatDateVi(visit.medicalRecord.followUpDate)}
                        </div>
                      )}
                      {visit.medicalRecord.internalNotes && (
                        <div className="text-muted">
                          <strong>Ghi chú nội bộ:</strong> {visit.medicalRecord.internalNotes}
                        </div>
                      )}
                      {visit.medicalRecord.addenda?.length > 0 && (
                        <div className="mt-1">
                          <strong>Bổ sung ({visit.medicalRecord.addenda.length}):</strong>{" "}
                          {visit.medicalRecord.addenda.map((ad) => `${ad.reason}: ${ad.content}`).join(" | ")}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="small text-muted mb-2">Chưa có hồ sơ bệnh án chi tiết.</div>
                  )}

                  {visit.prescriptions.length > 0 ? (
                    <div className="small">
                      <strong>
                        Đơn thuốc (v{visit.prescriptions[0]?.version ?? 1}
                        {visit.prescriptionVersionCount > 1
                          ? `, ${visit.prescriptionVersionCount} phiên bản`
                          : ""}
                        ):
                      </strong>
                      <ul className="mb-0 ps-3 mt-1">
                        {visit.prescriptions.map((rx) => (
                          <li key={rx.id}>
                            <strong>{rx.medicineName}</strong>
                            {rx.strength ? ` (${rx.strength})` : ""} — {rx.dose || rx.dosage}
                            {rx.frequency ? `, ${rx.frequency}` : ""} · {rx.duration}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <div className="small text-muted">Không kê đơn thuốc.</div>
                  )}
                </div>
              ))}
            </>
          ) : null}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" onClick={closeHistoryModal}>
            Đóng
          </Button>
        </Modal.Footer>
      </Modal>

      <PrescriptionPrintModal
        show={!!printTarget}
        onHide={() => setPrintTarget(null)}
        appointmentId={printTarget?.appointmentId ?? null}
        patientIndex={printTarget?.patientIndex ?? 0}
      />
    </Container>
  );
}
