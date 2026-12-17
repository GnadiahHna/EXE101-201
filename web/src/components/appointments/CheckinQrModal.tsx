import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Modal, Spinner } from "react-bootstrap";
import { encode } from "uqr";
import type { Appointment } from "../../api/appointment";
import {
  fetchPatientCheckinToken,
  type CheckinQrTokenPayload,
} from "../../api/checkinQr";

type Props = {
  show: boolean;
  onHide: () => void;
  appointment: Appointment | null;
  patientIndex: number;
  patientName: string;
  patientRelationship?: string;
  slotLabel: string;
  onAlreadyCheckedIn?: () => void;
};

function formatDisplayDate(dateStr?: string): string {
  if (!dateStr) return "—";
  const parts = dateStr.split("-");
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatCountdown(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const mins = String(Math.floor(safe / 60)).padStart(2, "0");
  const secs = String(safe % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

type TokenState = {
  payload: CheckinQrTokenPayload;
  deadlineMs: number;
};

export default function CheckinQrModal({
  show,
  onHide,
  appointment,
  patientIndex,
  patientName,
  patientRelationship,
  slotLabel,
  onAlreadyCheckedIn,
}: Props) {
  const [tokenState, setTokenState] = useState<TokenState | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);

  const refreshedForTokenRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);
  const showRef = useRef(show);
  const onAlreadyCheckedInRef = useRef(onAlreadyCheckedIn);
  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const tokenData = tokenState?.payload ?? null;
  const appointmentId = appointment?.id ?? null;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    showRef.current = show;
  }, [show]);

  useEffect(() => {
    onAlreadyCheckedInRef.current = onAlreadyCheckedIn;
  }, [onAlreadyCheckedIn]);

  const invalidateInFlight = useCallback(() => {
    requestSeqRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
  }, []);

  const clearTokenState = useCallback(() => {
    setTokenState(null);
    setErrorMsg(null);
    setErrorCode(null);
    setRemainingSeconds(0);
    setLoading(false);
    refreshedForTokenRef.current = null;
  }, []);

  const handleClose = useCallback(() => {
    invalidateInFlight();
    clearTokenState();
    onHide();
  }, [clearTokenState, invalidateInFlight, onHide]);

  const requestToken = useCallback(
    async (apptId: number, idx: number, silent = false) => {
      invalidateInFlight();
      const seq = requestSeqRef.current;
      const controller = new AbortController();
      abortControllerRef.current = controller;

      if (!silent) {
        setLoading(true);
      }
      setErrorMsg(null);
      setErrorCode(null);

      const res = await fetchPatientCheckinToken(apptId, idx, controller.signal);

      if (
        !isMountedRef.current ||
        !showRef.current ||
        seq !== requestSeqRef.current ||
        controller.signal.aborted ||
        res.aborted
      ) {
        return;
      }

      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }

      if (res.ok && res.data) {
        const ttlSec = Math.max(0, Math.floor(res.data.expiresInSeconds));
        const deadlineMs = Date.now() + ttlSec * 1000;
        setTokenState({ payload: res.data, deadlineMs });
        setRemainingSeconds(ttlSec);
      } else {
        // Clear stale token immediately when backend returns 409 or any blocking error
        setTokenState(null);
        setRemainingSeconds(0);
        setErrorMsg(res.error || "Không thể lấy mã QR check-in");
        setErrorCode(res.code || null);
        if (res.code === "ALREADY_CHECKED_IN") {
          onAlreadyCheckedInRef.current?.();
        }
      }

      if (!silent) {
        setLoading(false);
      }
    },
    [invalidateInFlight],
  );

  // Fetch when modal opens for a specific appointment & patient; abort and wipe on close or target switch
  useEffect(() => {
    if (!show || appointmentId === null) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        void requestToken(appointmentId, patientIndex, false);
      }
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      invalidateInFlight();
      clearTokenState();
    };
  }, [show, appointmentId, patientIndex, clearTokenState, invalidateInFlight, requestToken]);

  // Countdown tick anchored to local receive time (immune to client clock skew) + auto-refresh < 60s
  useEffect(() => {
    if (!show || !tokenState || appointmentId === null) return;

    const { payload, deadlineMs } = tokenState;

    const interval = window.setInterval(() => {
      const secsLeft = Math.max(0, Math.floor((deadlineMs - Date.now()) / 1000));
      setRemainingSeconds(secsLeft);

      if (
        secsLeft > 0 &&
        secsLeft < 60 &&
        !errorCode &&
        refreshedForTokenRef.current !== payload.token
      ) {
        refreshedForTokenRef.current = payload.token;
        void requestToken(appointmentId, patientIndex, true);
      }
    }, 1000);

    return () => {
      window.clearInterval(interval);
    };
  }, [show, tokenState, appointmentId, patientIndex, errorCode, requestToken]);

  const qrSvg = useMemo(() => {
    if (!tokenData?.token) return null;
    const encoded = encode(tokenData.token, { ecc: "M", border: 2 });
    const modules: string[] = [];
    for (let y = 0; y < encoded.size; y += 1) {
      const row = encoded.data[y];
      for (let x = 0; x < encoded.size; x += 1) {
        if (row[x]) {
          modules.push(`M${x},${y}h1v1h-1z`);
        }
      }
    }
    return {
      size: encoded.size,
      path: modules.join(""),
    };
  }, [tokenData]);

  return (
    <Modal show={show} onHide={handleClose} centered>
      <Modal.Header closeButton>
        <Modal.Title className="fs-5">Mã QR Check-in: {patientName}</Modal.Title>
      </Modal.Header>

      <Modal.Body className="text-center py-4">
        <div className="mb-3 d-flex flex-wrap justify-content-center gap-2">
          <span className="badge bg-primary-subtle text-primary px-3 py-2 fs-6">
            Mã lịch hẹn: #{appointment?.appointmentNo || appointment?.id}
          </span>
          <span className="badge bg-success-subtle text-success px-3 py-2 fs-6">
            Giờ khám: {slotLabel}
          </span>
        </div>

        {loading ? (
          <div className="py-5 d-flex flex-column align-items-center gap-2 text-muted">
            <Spinner animation="border" size="sm" />
            <span>Đang tạo mã QR bảo mật...</span>
          </div>
        ) : errorMsg ? (
          <Alert
            variant={errorCode === "ALREADY_CHECKED_IN" ? "success" : "warning"}
            className="text-start"
          >
            <div className="fw-semibold mb-1">
              {errorCode === "ALREADY_CHECKED_IN" ? "Đã hoàn tất check-in" : "Không thể hiển thị mã QR"}
            </div>
            <div>{errorMsg}</div>
          </Alert>
        ) : qrSvg && tokenData ? (
          <>
            <div className="d-flex justify-content-center my-3">
              <div
                className="p-2 border rounded shadow-sm bg-white"
                style={{ display: "inline-block" }}
              >
                <svg
                  width="200"
                  height="200"
                  viewBox={`0 0 ${qrSvg.size} ${qrSvg.size}`}
                  role="img"
                  aria-label={`Mã QR check-in cho ${patientName}`}
                  shapeRendering="crispEdges"
                >
                  <rect width={qrSvg.size} height={qrSvg.size} fill="#ffffff" />
                  <path d={qrSvg.path} fill="#111827" />
                </svg>
              </div>
            </div>

            <div className="mb-2 small">
              {remainingSeconds > 0 ? (
                <span className="badge bg-light text-dark border px-3 py-2">
                  Mã có hiệu lực trong: <strong>{formatCountdown(remainingSeconds)}</strong>
                </span>
              ) : (
                <div className="d-flex justify-content-center align-items-center gap-2">
                  <span className="text-danger fw-semibold">Mã QR đã hết hạn</span>
                  {appointment && (
                    <Button
                      size="sm"
                      variant="outline-primary"
                      onClick={() => void requestToken(appointment.id, patientIndex, false)}
                    >
                      Làm mới mã QR
                    </Button>
                  )}
                </div>
              )}
            </div>

            <p className="text-muted small mb-2">
              Vui lòng quét mã QR này tại máy quét của phòng khám để xác nhận có mặt và nhận STT trên màn hình (riêng cho {patientName}).
            </p>
          </>
        ) : null}

        <div
          className="bg-light p-3 rounded small text-start mx-auto mt-3"
          style={{ maxWidth: "340px" }}
        >
          <div>
            <strong>Người khám:</strong> {patientName}
            {patientRelationship && (
              <span className="text-muted ms-1">({patientRelationship})</span>
            )}
          </div>
          <div>
            <strong>Bác sĩ:</strong> {appointment?.doctorName || "—"}
          </div>
          <div>
            <strong>Giờ khám:</strong>{" "}
            <span className="text-primary fw-bold">{slotLabel}</span> — Ngày{" "}
            {formatDisplayDate(appointment?.appointmentDate)}
          </div>
        </div>
      </Modal.Body>

      <Modal.Footer>
        {appointment && !loading && errorCode !== "ALREADY_CHECKED_IN" && (
          <Button
            variant="outline-secondary"
            onClick={() => void requestToken(appointment.id, patientIndex, false)}
          >
            Làm mới mã
          </Button>
        )}
        <Button variant="primary" onClick={handleClose}>
          Đóng
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
