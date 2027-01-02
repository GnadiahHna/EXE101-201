import { useEffect, useRef, useState } from "react";
import { Alert, Badge, Button, Form, Modal, Spinner, Table } from "react-bootstrap";
import {
  downloadPrescriptionPdf,
  getPrescriptionPrintData,
  type PrescriptionPrintData,
} from "../../api/emr";
import "../../styles/prescriptionPrint.css";

type Props = {
  show: boolean;
  onHide: () => void;
  appointmentId: number | null;
  patientIndex?: number;
  initialVersion?: number;
};

const formatDateVi = (value?: string | null) => {
  if (!value) return "—";
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) {
    const [y, m, d] = value.slice(0, 10).split("-");
    return `${d}/${m}/${y}`;
  }
  return value;
};

const genderText = (gender?: string) => {
  if (gender === "Male") return "Nam";
  if (gender === "Female") return "Nữ";
  return "Khác";
};

export default function PrescriptionPrintModal({
  show,
  onHide,
  appointmentId,
  patientIndex = 0,
  initialVersion,
}: Props) {
  const contextKey = `${appointmentId ?? 0}:${patientIndex}:${initialVersion ?? ""}:${show ? 1 : 0}`;
  const [selection, setSelection] = useState<{
    key: string;
    patientIndex: number;
    version?: number;
  }>({ key: "", patientIndex, version: initialVersion });
  const selectedPatientIndex = selection.key === contextKey ? selection.patientIndex : patientIndex;
  const selectedVersion = selection.key === contextKey ? selection.version : initialVersion;
  const requestKey = `${appointmentId ?? 0}:${selectedPatientIndex}:${selectedVersion ?? "latest"}`;

  const requestIdRef = useRef(0);
  const activeRequestKeyRef = useRef(requestKey);
  const downloadReqIdRef = useRef(0);
  const [printState, setPrintState] = useState<{
    key: string;
    data: PrescriptionPrintData;
  } | null>(null);
  const [patientsMeta, setPatientsMeta] = useState<{
    appointmentId: number;
    patients: PrescriptionPrintData["patients"];
  } | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [downloadState, setDownloadState] = useState<{
    key: string;
    downloading: boolean;
    error: string;
  } | null>(null);
  const [error, setError] = useState<string>("");

  useEffect(() => {
    activeRequestKeyRef.current = requestKey;
  }, [requestKey]);

  useEffect(() => {
    if (!show || !appointmentId) return;
    let cancelled = false;
    const reqId = ++requestIdRef.current;
    (async () => {
      setLoading(true);
      setError("");
      setPrintState(null);
      const res = await getPrescriptionPrintData(appointmentId, {
        patientIndex: selectedPatientIndex,
        version: selectedVersion,
      });
      if (cancelled || reqId !== requestIdRef.current) return;
      if (res.ok && res.data) {
        setPrintState({ key: requestKey, data: res.data });
        setPatientsMeta({ appointmentId, patients: res.data.patients });
      } else {
        setPrintState(null);
        setError(res.error || "Không thể tải bản in đơn thuốc.");
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
      requestIdRef.current += 1;
      downloadReqIdRef.current += 1;
    };
  }, [show, appointmentId, selectedPatientIndex, selectedVersion, requestKey]);

  const activeData =
    show && printState && printState.key === requestKey ? printState.data : null;
  const availablePatients =
    show && patientsMeta && patientsMeta.appointmentId === appointmentId
      ? patientsMeta.patients
      : [];
  const downloading = Boolean(show && downloadState?.key === requestKey && downloadState.downloading);
  const downloadError = show && downloadState?.key === requestKey ? downloadState.error : "";

  const handleDownloadPdf = async () => {
    if (!appointmentId || !activeData || loading || error) return;
    const startedKey = requestKey;
    const dlId = ++downloadReqIdRef.current;
    setDownloadState({ key: startedKey, downloading: true, error: "" });
    const safeAppt = (activeData.appointmentNo || String(appointmentId)).replace(/[^A-Za-z0-9_-]/g, "");
    const res = await downloadPrescriptionPdf(appointmentId, {
      patientIndex: activeData.patientIndex,
      version: activeData.version,
      fileName: `don-thuoc-${safeAppt}-p${activeData.patientIndex}-v${activeData.version}.pdf`,
    });
    if (dlId !== downloadReqIdRef.current || activeRequestKeyRef.current !== startedKey) return;
    setDownloadState({
      key: startedKey,
      downloading: false,
      error: res.ok ? "" : (res.error || "Không thể tải PDF đơn thuốc."),
    });
  };

  return (
    <Modal show={show} onHide={onHide} size="xl" centered>
      <Modal.Header closeButton className="tt52-no-print">
        <Modal.Title>Đơn thuốc chuẩn Thông tư 52/2017/TT-BYT</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {(availablePatients.length > 1 || (activeData && activeData.availableVersions.length > 1)) && (
          <div className="d-flex flex-wrap gap-3 align-items-end mb-3 tt52-no-print">
            {availablePatients.length > 1 && (
              <Form.Group>
                <Form.Label className="small fw-semibold mb-1">Người khám</Form.Label>
                <Form.Select
                  size="sm"
                  aria-label="Chọn người khám"
                  value={selectedPatientIndex}
                  onChange={(e) =>
                    setSelection({
                      key: contextKey,
                      patientIndex: Number(e.target.value),
                      version: undefined,
                    })
                  }
                >
                  {availablePatients.map((p) => (
                    <option key={p.patientIndex} value={p.patientIndex}>
                      #{p.patientIndex + 1}. {p.fullName}
                      {p.relationship ? ` (${p.relationship})` : ""}
                    </option>
                  ))}
                </Form.Select>
              </Form.Group>
            )}
            {activeData && activeData.availableVersions.length > 1 && (
              <Form.Group>
                <Form.Label className="small fw-semibold mb-1">Phiên bản đơn</Form.Label>
                <Form.Select
                  size="sm"
                  aria-label="Chọn phiên bản đơn"
                  value={selectedVersion ?? activeData.version}
                  onChange={(e) =>
                    setSelection({
                      key: contextKey,
                      patientIndex: selectedPatientIndex,
                      version: Number(e.target.value),
                    })
                  }
                >
                  {activeData.availableVersions.map((ver, idx) => (
                    <option key={ver} value={ver}>
                      Phiên bản v{ver}
                      {idx === 0 ? " (Mới nhất)" : ""}
                    </option>
                  ))}
                </Form.Select>
              </Form.Group>
            )}
          </div>
        )}

        {error && (
          <Alert variant="danger" className="tt52-no-print">
            {error}
          </Alert>
        )}

        {downloadError && (
          <Alert variant="warning" className="tt52-no-print">
            {downloadError}
          </Alert>
        )}

        {loading ? (
          <div className="text-center py-5">
            <Spinner animation="border" size="sm" className="me-2" />
            Đang tải đơn thuốc...
          </div>
        ) : activeData ? (
          <div className="tt52-sheet tt52-print-root">
            <div className="tt52-header">
              <div>
                <div className="fw-bold fs-6 text-uppercase">{activeData.clinic.name}</div>
                <div className="small text-muted">Địa chỉ: {activeData.clinic.address}</div>
                <div className="small text-muted">Hotline: {activeData.clinic.hotline}</div>
              </div>
              <div className="text-end small">
                <div>
                  <strong>Mã lịch hẹn:</strong> #{activeData.appointmentNo || activeData.appointmentId}
                </div>
                <div>
                  <strong>Phiên bản:</strong> <Badge bg="secondary">v{activeData.version}</Badge>{" "}
                  {activeData.isAmendment && <Badge bg="warning" text="dark">Bổ sung sau hoàn tất</Badge>}
                </div>
              </div>
            </div>

            <div className="tt52-title">
              <h3>ĐƠN THUỐC</h3>
              <div className="small text-muted">(Theo mẫu Thông tư 52/2017/TT-BYT)</div>
            </div>

            {activeData.isAmendment && activeData.amendmentReason && (
              <div className="alert alert-warning py-2 px-3 small mb-3">
                <strong>Lý do bổ sung/điều chỉnh đơn:</strong> {activeData.amendmentReason}
              </div>
            )}

            <div className="tt52-meta-grid">
              <div>
                <strong>Họ và tên:</strong> {activeData.patient.fullName}
              </div>
              <div>
                <strong>Giới tính:</strong> {genderText(activeData.patient.gender)}
              </div>
              <div>
                <strong>Ngày sinh:</strong> {formatDateVi(activeData.patient.dob)}
              </div>
              <div>
                <strong>Số điện thoại:</strong> {activeData.patient.phoneNumber || "—"}
              </div>
              <div>
                <strong>Ngày khám:</strong> {formatDateVi(activeData.appointmentDate)} {activeData.appointmentTime}
              </div>
              {activeData.emr?.vitals?.weightKg ? (
                <div>
                  <strong>Cân nặng:</strong> {activeData.emr.vitals.weightKg} kg
                </div>
              ) : null}
            </div>

            <div className="mb-3">
              <div>
                <strong>Chẩn đoán:</strong>{" "}
                {activeData.emr?.icd10Code ? `[${activeData.emr.icd10Code}] ` : ""}
                {activeData.emr?.icd10Name ? `${activeData.emr.icd10Name} ` : ""}
                {activeData.emr?.diagnosis || (!activeData.emr?.icd10Code ? activeData.reason || "Khám ngoại trú" : "")}
              </div>
              {activeData.emr?.secondaryDiagnoses?.length ? (
                <div className="small mt-1">
                  <strong>Chẩn đoán phụ:</strong>{" "}
                  {activeData.emr.secondaryDiagnoses
                    .map((s) => [s.icd10Code, s.diagnosis || s.icd10Name].filter(Boolean).join(" "))
                    .filter(Boolean)
                    .join("; ")}
                </div>
              ) : null}
            </div>

            {activeData.medicines.length === 0 ? (
              <div className="alert alert-light border small">
                Chưa có thuốc được kê cho người khám / phiên bản này.
              </div>
            ) : (
              <Table bordered size="sm" className="tt52-med-table">
                <thead className="table-light">
                  <tr>
                    <th style={{ width: "6%" }}>STT</th>
                    <th style={{ width: "28%" }}>Tên thuốc / Hoạt chất</th>
                    <th style={{ width: "18%" }}>Hàm lượng / Dạng bào chế</th>
                    <th style={{ width: "12%" }}>Số lượng</th>
                    <th style={{ width: "36%" }}>Liều dùng, Đường dùng & Hướng dẫn</th>
                  </tr>
                </thead>
                <tbody>
                  {activeData.medicines.map((med, idx) => (
                    <tr key={med.id || idx}>
                      <td className="text-center">{idx + 1}</td>
                      <td>
                        <div className="fw-semibold">{med.medicineName}</div>
                        {med.activeIngredient && (
                          <div className="small text-muted">Hoạt chất: {med.activeIngredient}</div>
                        )}
                      </td>
                      <td>
                        <div>{med.strength || "—"}</div>
                        {med.dosageForm && <div className="small text-muted">{med.dosageForm}</div>}
                      </td>
                      <td>{med.quantity || "—"}</td>
                      <td>
                        <div>
                          {med.dose ? `Mỗi lần ${med.dose}` : med.dosage || ""}
                          {med.frequency ? `, ${med.frequency}` : ""}
                        </div>
                        <div className="small text-muted">
                          Đường dùng: {med.route || "Uống"} · Thời gian:{" "}
                          {med.durationDays ? `${med.durationDays} ngày` : med.duration || "—"}
                        </div>
                        {med.instructions && (
                          <div className="small fst-italic mt-1">HD: {med.instructions}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}

            {(activeData.emr?.treatmentPlan || activeData.emr?.followUpDate) && (
              <div className="mt-3 small">
                {activeData.emr.treatmentPlan && (
                  <div className="mb-1">
                    <strong>Lời dặn bác sĩ:</strong> {activeData.emr.treatmentPlan}
                  </div>
                )}
                {activeData.emr.followUpDate && (
                  <div>
                    <strong>Ngày tái khám:</strong> {formatDateVi(activeData.emr.followUpDate)}
                    {activeData.emr.followUpInstructions ? ` — ${activeData.emr.followUpInstructions}` : ""}
                  </div>
                )}
              </div>
            )}

            <div className="tt52-signature-box">
              <div className="small">Ngày kê: {formatDateVi(activeData.prescribedAt || activeData.appointmentDate)}</div>
              <div className="fw-bold mt-1">BÁC SĨ KHÁM / KÊ ĐƠN</div>
              <div className="small text-muted fst-italic">(Ký và ghi rõ họ tên)</div>
              <div style={{ height: "48px" }} />
              <div className="fw-bold">
                {[activeData.doctor.degree, activeData.doctor.fullName].filter(Boolean).join(" ")}
              </div>
              <div className="small text-muted">
                Số CCHN: {activeData.doctor.practiceLicenseNo || "Chưa cập nhật"}
              </div>
            </div>
          </div>
        ) : null}
      </Modal.Body>
      <Modal.Footer className="tt52-no-print">
        <Button variant="outline-secondary" onClick={onHide}>
          Đóng
        </Button>
        <Button
          variant="outline-primary"
          onClick={() => window.print()}
          disabled={loading || Boolean(error) || !activeData}
        >
          In đơn thuốc (TT 52)
        </Button>
        <Button
          variant="primary"
          onClick={handleDownloadPdf}
          disabled={loading || downloading || Boolean(error) || !activeData || activeData.medicines.length === 0}
        >
          {downloading ? "Đang tải PDF..." : "Tải PDF (.pdf)"}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
