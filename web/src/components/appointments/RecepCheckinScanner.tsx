import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { Alert, Badge, Button, Card, Form, InputGroup, Spinner } from "react-bootstrap";
import {
  scanCheckinQrToken,
  type CheckinScanResult,
} from "../../api/checkinQr";

const MAX_SCAN_INPUT_LENGTH = 512;

type Props = {
  onScanSuccess?: (result: CheckinScanResult) => void;
};

function formatClinicTime(iso?: string | null): string {
  if (!iso) return "";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(dt);
}

export default function RecepCheckinScanner({ onScanSuccess }: Props) {
  const [scanValue, setScanValue] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<CheckinScanResult | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const refocusInput = () => {
    window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (scanning) return;

    const trimmed = scanValue.trim();
    if (!trimmed) {
      refocusInput();
      return;
    }

    if (trimmed.length > MAX_SCAN_INPUT_LENGTH) {
      setScanValue("");
      setLastResult(null);
      setScanError("Chuỗi quét QR vượt quá độ dài tối đa 512 ký tự.");
      refocusInput();
      return;
    }

    setScanning(true);
    setScanError(null);
    setScanValue("");

    try {
      const res = await scanCheckinQrToken(trimmed);
      if (res.ok && res.data) {
        setLastResult(res.data);
        setScanError(null);
        onScanSuccess?.(res.data);
      } else {
        setLastResult(null);
        setScanError(res.error || "Quét mã QR thất bại");
      }
    } finally {
      setScanning(false);
      refocusInput();
    }
  };

  const slotRange = lastResult?.slotStartTime
    ? `${lastResult.slotStartTime.slice(0, 5)}${lastResult.slotEndTime ? ` - ${lastResult.slotEndTime.slice(0, 5)}` : ""}`
    : null;
  const checkedTime = formatClinicTime(lastResult?.checkedInAt);

  return (
    <Card className="mb-3 border-primary-subtle shadow-sm">
      <Card.Body className="py-3">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
          <div>
            <strong className="text-primary">Quét QR check-in từng người</strong>
            <span className="text-muted small ms-2">
              Đưa con trỏ vào ô bên dưới rồi quét bằng máy đọc USB hoặc dán token QR và nhấn Enter.
            </span>
          </div>
          {lastResult && (
            <Badge bg={lastResult.alreadyCheckedIn ? "info" : "success"}>
              {lastResult.checkedInCount}/{lastResult.totalPatients} người đã check-in
            </Badge>
          )}
        </div>

        <Form onSubmit={(e) => void handleSubmit(e)}>
          <InputGroup>
            <Form.Control
              ref={inputRef}
              type="text"
              placeholder="Sẵn sàng nhận dữ liệu từ máy quét QR (tự gửi khi nhấn Enter)..."
              value={scanValue}
              onChange={(e) => setScanValue(e.target.value)}
              aria-label="Ô quét mã QR check-in"
              autoComplete="off"
              disabled={scanning}
            />
            <Button type="submit" variant="primary" disabled={scanning}>
              {scanning ? (
                <>
                  <Spinner animation="border" size="sm" className="me-1" />
                  Đang quét...
                </>
              ) : (
                "Check-in QR"
              )}
            </Button>
          </InputGroup>
        </Form>

        {scanError && (
          <Alert
            variant="danger"
            className="mt-2 mb-0 py-2 small"
            dismissible
            onClose={() => {
              setScanError(null);
              refocusInput();
            }}
          >
            {scanError}
          </Alert>
        )}

        {lastResult && (
          <Alert
            variant={lastResult.alreadyCheckedIn ? "info" : "success"}
            className="mt-2 mb-0 py-2 small"
            dismissible
            onClose={() => {
              setLastResult(null);
              refocusInput();
            }}
          >
            <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
              <div>
                <strong>{lastResult.message}</strong>
                {checkedTime && (
                  <span className="ms-2 text-muted">(lúc {checkedTime})</span>
                )}
              </div>
              <span className="badge bg-dark-subtle text-dark">
                {lastResult.checkedInCount}/{lastResult.totalPatients} người đã check-in
              </span>
            </div>
            <div className="mt-1 text-muted">
              Bệnh nhân: <strong>{lastResult.patientName}</strong>
              {slotRange ? ` · Khung giờ: ${slotRange}` : ""}
              {lastResult.doctorName ? ` · BS: ${lastResult.doctorName}` : ""}
              {lastResult.specialtyName ? ` · ${lastResult.specialtyName}` : ""}
            </div>
          </Alert>
        )}
      </Card.Body>
    </Card>
  );
}
