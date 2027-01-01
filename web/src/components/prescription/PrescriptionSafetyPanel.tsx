import { Alert, Spinner } from "react-bootstrap";
import type { PrescriptionSafetyReport } from "../../api/prescriptionSafety";

type PrescriptionSafetyPanelProps = {
  report: PrescriptionSafetyReport | null;
  checking: boolean;
  error?: string | null;
};

export default function PrescriptionSafetyPanel({
  report,
  checking,
  error,
}: PrescriptionSafetyPanelProps) {
  if (checking) {
    return (
      <div className="d-flex align-items-center gap-2 text-muted small mb-3" role="status">
        <Spinner animation="border" size="sm" />
        <span>Đang kiểm tra dược thư, dị ứng chéo và tương tác thuốc...</span>
      </div>
    );
  }

  if (error) {
    return (
      <Alert variant="warning" className="py-2 small mb-3" role="alert">
        Không thể hoàn tất kiểm tra dược thư tự động: {error}
      </Alert>
    );
  }

  if (!report || report.summary.totalMedicines === 0) {
    return null;
  }

  const {
    allergyWarnings,
    interactionWarnings,
    contraindicationWarnings,
    doseWarnings,
    unlistedDrugs,
    summary,
  } = report;

  const highDoseWarnings = doseWarnings.filter(
    (warning) => warning.severity !== "INFO" && warning.code !== "DOSE_UNVERIFIED"
  );
  const unverifiedDoseWarnings = doseWarnings.filter(
    (warning) => warning.severity === "INFO" || warning.code === "DOSE_UNVERIFIED"
  );

  const isAllClean = summary.unlistedCount === 0 && !summary.hasWarnings;

  return (
    <div className="mb-3 d-flex flex-column gap-2" data-testid="prescription-safety-panel">
      {allergyWarnings.length > 0 && (
        <Alert variant="danger" className="py-2 mb-0" role="alert">
          <div className="fw-bold small mb-1">
            Cảnh báo dị ứng / dị ứng chéo ({allergyWarnings.length})
          </div>
          <ul className="mb-0 ps-3 small">
            {allergyWarnings.map((warning, idx) => (
              <li key={`${warning.code}-${warning.medicineName || idx}`}>
                {warning.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      {interactionWarnings.length > 0 && (
        <Alert variant="warning" className="py-2 mb-0" role="alert">
          <div className="fw-bold small mb-1">
            Tương tác thuốc / trùng hoạt chất ({interactionWarnings.length})
          </div>
          <ul className="mb-0 ps-3 small">
            {interactionWarnings.map((warning, idx) => (
              <li key={`${warning.code}-${warning.medicineA || idx}-${warning.medicineB || idx}`}>
                <span className="fw-semibold">[{warning.severity}]</span> {warning.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      {contraindicationWarnings.length > 0 && (
        <Alert variant="warning" className="py-2 mb-0" role="alert">
          <div className="fw-bold small mb-1">
            Chống chỉ định theo bệnh nền ({contraindicationWarnings.length})
          </div>
          <ul className="mb-0 ps-3 small">
            {contraindicationWarnings.map((warning, idx) => (
              <li key={`${warning.code}-${warning.medicineName || idx}`}>
                <span className="fw-semibold">[{warning.severity}]</span> {warning.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      {highDoseWarnings.length > 0 && (
        <Alert variant="danger" className="py-2 mb-0" role="alert">
          <div className="fw-bold small mb-1">
            Cảnh báo vượt liều tối đa ({highDoseWarnings.length})
          </div>
          <ul className="mb-0 ps-3 small">
            {highDoseWarnings.map((warning, idx) => (
              <li key={`${warning.code}-${warning.medicineName || idx}`}>
                {warning.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      {unverifiedDoseWarnings.length > 0 && (
        <Alert variant="warning" className="py-2 mb-0" role="status">
          <div className="fw-bold small mb-1">
            Chưa kiểm tra được liều tự động ({unverifiedDoseWarnings.length})
          </div>
          <ul className="mb-0 ps-3 small">
            {unverifiedDoseWarnings.map((warning, idx) => (
              <li key={`${warning.code}-${warning.medicineName || idx}`}>
                {warning.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}

      {unlistedDrugs.length > 0 && (
        <Alert variant="info" className="py-2 mb-0 border-warning" role="status">
          <div className="fw-bold small mb-1">
            Chưa có trong danh mục kiểm tra dược thư (ATC) ({unlistedDrugs.length})
          </div>
          <ul className="mb-0 ps-3 small">
            {unlistedDrugs.map((item, idx) => (
              <li key={`${item.code}-${item.medicineName}-${idx}`}>{item.message}</li>
            ))}
          </ul>
        </Alert>
      )}

      {isAllClean && (
        <Alert variant="success" className="py-2 mb-0 small" role="status">
          Đã đối chiếu dược thư: {summary.catalogMatchedCount}/{summary.totalMedicines} thuốc nằm
          trong danh mục (ATC), chưa phát hiện cảnh báo dị ứng, tương tác thuốc, chống chỉ định hay
          vượt liều tối đa.
        </Alert>
      )}
    </div>
  );
}
