import { useEffect, useState } from 'react';
import { Badge, Button, Card, Form, Modal, Spinner, Table } from 'react-bootstrap';
import {
  ackHandoffTicket,
  fetchHandoffTickets,
  resolveHandoffTicket,
  type HandoffTicketSummary,
} from '../../api/aiReceptionist';
import { useToast } from '../../components/common/ToastProvider';

const REASON_LABELS: Record<string, string> = {
  EMERGENCY: '🚨 Cấp cứu',
  POLICY_EXCEPTION: '⚖️ Ngoại lệ chính sách',
  COMPLAINT: '📢 Khiếu nại',
  HUMAN_REQUEST: '👤 Gặp lễ tân',
  NO_ANSWER: '❓ KB chưa có câu trả lời',
  COMPLEX: '🧩 Yêu cầu phức tạp',
};

export default function RecepHandoffs() {
  const { showSuccess, showError } = useToast();
  const [tickets, setTickets] = useState<HandoffTicketSummary[]>([]);
  const [statusFilter, setStatusFilter] = useState<string>('OPEN');
  const [reasonFilter, setReasonFilter] = useState<string>('ALL');
  const [loading, setLoading] = useState<boolean>(true);
  const [busyId, setBusyId] = useState<number | null>(null);

  // Resolve Modal
  const [resolveTarget, setResolveTarget] = useState<HandoffTicketSummary | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [replyToPatient, setReplyToPatient] = useState(true);

  const loadTickets = async () => {
    try {
      const data = await fetchHandoffTickets({
        status: statusFilter,
        reason: reasonFilter,
      });
      setTickets(data.tickets || []);
    } catch {
      showError('Không thể tải danh sách phiếu chuyển lễ tân');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTickets();
    const timer = setInterval(() => void loadTickets(), 20000);
    return () => clearInterval(timer);
  }, [statusFilter, reasonFilter]);

  const handleAck = async (ticket: HandoffTicketSummary) => {
    if (!ticket.id) return;
    try {
      setBusyId(ticket.id);
      await ackHandoffTicket(ticket.id);
      showSuccess(`Đã nhận xử lý phiếu #${ticket.code}`);
      await loadTickets();
    } catch {
      showError('Không thể tiếp nhận phiếu');
    } finally {
      setBusyId(null);
    }
  };

  const handleResolveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolveTarget?.id || !resolutionNote.trim()) return;
    try {
      setBusyId(resolveTarget.id);
      await resolveHandoffTicket(resolveTarget.id, {
        resolutionNote: resolutionNote.trim(),
        replyToPatient,
      });
      showSuccess(`Đã hoàn tất phiếu #${resolveTarget.code}`);
      setResolveTarget(null);
      setResolutionNote('');
      await loadTickets();
    } catch {
      showError('Không thể hoàn tất phiếu');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="p-3">
      <div className="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
        <div>
          <h4 className="fw-bold mb-1">Hàng đợi Chuyển Lễ tân (AI Handoffs)</h4>
          <p className="text-muted small mb-0">
            Ca khẩn cấp được ưu tiên lên đầu hàng đợi kèm thời gian chờ xử lý.
          </p>
        </div>
        <div className="d-flex gap-2">
          <Form.Select
            size="sm"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Lọc theo trạng thái"
          >
            <option value="OPEN">Chưa hoàn tất (NEW &amp; ACKED)</option>
            <option value="ALL">Tất cả trạng thái</option>
            <option value="NEW">Mới (NEW)</option>
            <option value="ACKED">Đang xử lý (ACKED)</option>
            <option value="RESOLVED">Đã xong (RESOLVED)</option>
          </Form.Select>
          <Form.Select
            size="sm"
            value={reasonFilter}
            onChange={(e) => setReasonFilter(e.target.value)}
            aria-label="Lọc theo lý do"
          >
            <option value="ALL">Tất cả lý do</option>
            <option value="EMERGENCY">Cấp cứu</option>
            <option value="HUMAN_REQUEST">Yêu cầu gặp người</option>
            <option value="POLICY_EXCEPTION">Ngoại lệ chính sách</option>
            <option value="COMPLAINT">Khiếu nại</option>
            <option value="NO_ANSWER">KB chưa có câu trả lời</option>
          </Form.Select>
          <Button size="sm" variant="outline-primary" onClick={() => void loadTickets()}>
            Làm mới
          </Button>
        </div>
      </div>

      <Card className="border-0 shadow-sm">
        <Card.Body className="p-0">
          {loading ? (
            <div className="p-4 text-center">
              <Spinner animation="border" size="sm" /> Đang tải hàng đợi...
            </div>
          ) : (
            <Table responsive hover className="mb-0 align-middle">
              <thead className="table-light">
                <tr>
                  <th>Mã / Thời gian chờ</th>
                  <th>Lý do & Mức độ</th>
                  <th>Tóm tắt & Tin gần nhất</th>
                  <th>Liên hệ</th>
                  <th>Trạng thái</th>
                  <th className="text-end">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {tickets.length === 0 && (
                  <tr>
                    <td colSpan={6} className="text-center py-4 text-muted">
                      Chưa có phiếu chuyển lễ tân nào phù hợp bộ lọc.
                    </td>
                  </tr>
                )}
                {tickets.map((t) => {
                  const isEmergency = t.urgency === 'emergency' || t.reason === 'EMERGENCY';
                  return (
                    <tr key={t.code} className={isEmergency && t.status !== 'RESOLVED' ? 'table-danger' : ''}>
                      <td>
                        <div className="fw-bold">{t.code}</div>
                        <div className="small text-muted">
                          ⏱ Chờ: <strong>{t.waitingMinutes ?? 0} phút</strong>
                        </div>
                      </td>
                      <td>
                        <div>{REASON_LABELS[t.reason] || t.reason}</div>
                        <Badge bg={isEmergency ? 'danger' : 'secondary'} className="mt-1">
                          {t.urgency}
                        </Badge>
                      </td>
                      <td style={{ maxWidth: 360 }}>
                        <div className="small fw-medium">{t.summary}</div>
                        {t.lastMessages && t.lastMessages.length > 0 && (
                          <div className="small text-muted mt-1">
                            Tin cuối: "{t.lastMessages[t.lastMessages.length - 1].text.slice(0, 100)}"
                          </div>
                        )}
                        {t.resolutionNote && (
                          <div className="small text-success mt-1">Ghi chú XL: {t.resolutionNote}</div>
                        )}
                      </td>
                      <td className="small">
                        {t.contact?.phone ? (
                          <div>📞 {t.contact.phone}</div>
                        ) : (
                          <span className="text-muted">Qua tài khoản / chưa để lại SĐT</span>
                        )}
                      </td>
                      <td>
                        <Badge
                          bg={
                            t.status === 'NEW'
                              ? 'warning'
                              : t.status === 'ACKED'
                              ? 'primary'
                              : 'success'
                          }
                        >
                          {t.status}
                        </Badge>
                      </td>
                      <td className="text-end">
                        <div className="d-flex justify-content-end gap-1">
                          {t.status === 'NEW' && (
                            <Button
                              size="sm"
                              variant="outline-primary"
                              disabled={busyId === t.id}
                              onClick={() => void handleAck(t)}
                            >
                              Nhận xử lý
                            </Button>
                          )}
                          {t.status !== 'RESOLVED' && (
                            <Button
                              size="sm"
                              variant="success"
                              disabled={busyId === t.id}
                              onClick={() => {
                                setResolveTarget(t);
                                setResolutionNote('');
                                setReplyToPatient(true);
                              }}
                            >
                              Giải quyết
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card.Body>
      </Card>

      <Modal show={Boolean(resolveTarget)} onHide={() => setResolveTarget(null)} centered>
        <Form onSubmit={handleResolveSubmit}>
          <Modal.Header closeButton>
            <Modal.Title>Hoàn tất phiếu #{resolveTarget?.code}</Modal.Title>
          </Modal.Header>
          <Modal.Body>
            <Form.Group className="mb-3">
              <Form.Label>Nội dung xử lý / Phản hồi cho bệnh nhân</Form.Label>
              <Form.Control
                as="textarea"
                rows={3}
                required
                placeholder="Nhập kết quả xử lý hoặc hướng dẫn lễ tân gửi cho bệnh nhân..."
                value={resolutionNote}
                onChange={(e) => setResolutionNote(e.target.value)}
              />
            </Form.Group>
            <Form.Check
              type="checkbox"
              id="reply-patient-notif"
              label="Gửi nội dung này qua Trung tâm Thông báo cho bệnh nhân (nếu có tài khoản)"
              checked={replyToPatient}
              onChange={(e) => setReplyToPatient(e.target.checked)}
            />
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" onClick={() => setResolveTarget(null)}>
              Hủy
            </Button>
            <Button type="submit" variant="success" disabled={!resolutionNote.trim() || Boolean(busyId)}>
              Hoàn tất phiếu
            </Button>
          </Modal.Footer>
        </Form>
      </Modal>
    </div>
  );
}
