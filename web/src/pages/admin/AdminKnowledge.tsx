import { useEffect, useState } from 'react';
import { Badge, Button, Card, Form, InputGroup, Modal, Nav, Spinner, Table } from 'react-bootstrap';
import {
  createKnowledgeEntry,
  deleteKnowledgeEntry,
  fetchKnowledgeEntries,
  fetchUnansweredQuestions,
  updateKnowledgeEntry,
  updateUnansweredQuestionStatus,
  type KnowledgeEntryItem,
  type UnansweredQuestionItem,
} from '../../api/aiReceptionist';
import { useToast } from '../../components/common/ToastProvider';

const SPECIALTY_OPTIONS = [
  { id: '', label: 'Chung (Tất cả)' },
  { id: '1', label: 'Nội tổng quát' },
  { id: '2', label: 'Cơ Xương Khớp' },
  { id: '3', label: 'Răng Hàm Mặt' },
  { id: '4', label: 'Mắt' },
  { id: '5', label: 'Tim mạch' },
];

export default function AdminKnowledge() {
  const { showSuccess, showError } = useToast();
  const [activeTab, setActiveTab] = useState<'kb' | 'unanswered'>('kb');
  const [entries, setEntries] = useState<KnowledgeEntryItem[]>([]);
  const [unanswered, setUnanswered] = useState<UnansweredQuestionItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  // Modal Form state
  const [showModal, setShowModal] = useState(false);
  const [editingEntry, setEditingEntry] = useState<KnowledgeEntryItem | null>(null);
  const [sourceUnansweredId, setSourceUnansweredId] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [answer, setAnswer] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [specialtyId, setSpecialtyId] = useState<string>('');
  const [isActive, setIsActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadData = async () => {
    setLoading(true);
    try {
      const [kbList, uList] = await Promise.all([
        fetchKnowledgeEntries({ search }),
        fetchUnansweredQuestions({ status: 'ALL' }),
      ]);
      setEntries(kbList);
      setUnanswered(uList);
    } catch {
      showError('Không thể tải dữ liệu Knowledge Base');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const openCreateModal = (prefillTitle = '', fromUnansweredId: number | null = null) => {
    setEditingEntry(null);
    setSourceUnansweredId(fromUnansweredId);
    setTitle(prefillTitle);
    setAnswer('');
    setTagsText('');
    setSpecialtyId('');
    setIsActive(true);
    setShowModal(true);
  };

  const openEditModal = (entry: KnowledgeEntryItem) => {
    setEditingEntry(entry);
    setSourceUnansweredId(null);
    setTitle(entry.title);
    setAnswer(entry.answer);
    setTagsText((entry.tags || []).join(', '));
    setSpecialtyId(entry.specialtyId ? String(entry.specialtyId) : '');
    setIsActive(entry.isActive);
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !answer.trim()) return;
    try {
      setSaving(true);
      const payload = {
        title: title.trim(),
        answer: answer.trim(),
        tags: tagsText,
        specialtyId: specialtyId ? Number(specialtyId) : null,
        isActive,
        ...(sourceUnansweredId ? { unansweredId: sourceUnansweredId } : {}),
      };
      if (editingEntry) {
        await updateKnowledgeEntry(editingEntry.id, payload);
        showSuccess('Cập nhật mục Knowledge Base thành công');
      } else {
        await createKnowledgeEntry(payload);
        showSuccess('Thêm mục Knowledge Base thành công');
      }
      setShowModal(false);
      await loadData();
    } catch {
      showError('Không thể lưu mục Knowledge Base');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (entry: KnowledgeEntryItem) => {
    try {
      await updateKnowledgeEntry(entry.id, { isActive: !entry.isActive });
      showSuccess(entry.isActive ? 'Đã tạm tắt mục KB' : 'Đã bật lại mục KB');
      await loadData();
    } catch {
      showError('Không thể đổi trạng thái');
    }
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm('Bạn có chắc muốn xóa mục Knowledge Base này?')) return;
    try {
      await deleteKnowledgeEntry(id);
      showSuccess('Đã xóa mục KB');
      await loadData();
    } catch {
      showError('Không thể xóa mục KB');
    }
  };

  const handleIgnoreUnanswered = async (id: number) => {
    try {
      await updateUnansweredQuestionStatus(id, 'IGNORED');
      await loadData();
    } catch {
      showError('Không thể cập nhật trạng thái');
    }
  };

  const openUnansweredCount = unanswered.filter((u) => u.status === 'OPEN').length;

  return (
    <div className="p-3">
      <div className="d-flex justify-content-between align-items-center mb-3 flex-wrap gap-2">
        <div>
          <h4 className="fw-bold mb-1">Quản lý Knowledge Base & Câu hỏi chưa trả lời</h4>
          <p className="text-muted small mb-0">
            Hỗ trợ biến động như <code>{'{{OPEN_HOURS}}'}</code>, <code>{'{{ADDRESS}}'}</code>,{' '}
            <code>{'{{CANCEL_MIN_HOURS}}'}</code> để không bị sai lệch cấu hình.
          </p>
        </div>
        <Button variant="primary" size="sm" onClick={() => openCreateModal()}>
          + Thêm kiến thức mới
        </Button>
      </div>

      <Nav variant="tabs" className="mb-3">
        <Nav.Item>
          <Nav.Link active={activeTab === 'kb'} onClick={() => setActiveTab('kb')}>
            Knowledge Base ({entries.length})
          </Nav.Link>
        </Nav.Item>
        <Nav.Item>
          <Nav.Link active={activeTab === 'unanswered'} onClick={() => setActiveTab('unanswered')}>
            Câu hỏi chưa trả lời{' '}
            {openUnansweredCount > 0 && <Badge bg="danger">{openUnansweredCount}</Badge>}
          </Nav.Link>
        </Nav.Item>
      </Nav>

      {activeTab === 'kb' && (
        <>
          <InputGroup className="mb-3" style={{ maxWidth: 420 }}>
            <Form.Control
              placeholder="Tìm theo tiêu đề hoặc nội dung..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Button variant="outline-secondary" onClick={() => void loadData()}>
              Tìm kiếm
            </Button>
          </InputGroup>

          <Card className="border-0 shadow-sm">
            <Card.Body className="p-0">
              {loading ? (
                <div className="p-4 text-center">
                  <Spinner animation="border" size="sm" /> Đang tải...
                </div>
              ) : (
                <Table responsive hover className="mb-0 align-middle">
                  <thead className="table-light">
                    <tr>
                      <th>ID</th>
                      <th>Tiêu đề & Tags</th>
                      <th>Nội dung trả lời (Rendered)</th>
                      <th>Chuyên khoa</th>
                      <th>Trạng thái</th>
                      <th className="text-end">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((item) => (
                      <tr key={item.id}>
                        <td>#{item.id}</td>
                        <td style={{ maxWidth: 240 }}>
                          <div className="fw-semibold">{item.title}</div>
                          <div className="small text-muted">{(item.tags || []).join(', ')}</div>
                        </td>
                        <td style={{ maxWidth: 380 }} className="small">
                          {item.renderedAnswer || item.answer}
                        </td>
                        <td className="small">{item.specialtyName || 'Chung'}</td>
                        <td>
                          <Badge
                            bg={item.isActive ? 'success' : 'secondary'}
                            style={{ cursor: 'pointer' }}
                            onClick={() => void handleToggleActive(item)}
                          >
                            {item.isActive ? 'Đang bật' : 'Đang tắt'}
                          </Badge>
                        </td>
                        <td className="text-end">
                          <div className="d-flex justify-content-end gap-1">
                            <Button size="sm" variant="outline-primary" onClick={() => openEditModal(item)}>
                              Sửa
                            </Button>
                            <Button size="sm" variant="outline-danger" onClick={() => void handleDelete(item.id)}>
                              Xóa
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card.Body>
          </Card>
        </>
      )}

      {activeTab === 'unanswered' && (
        <Card className="border-0 shadow-sm">
          <Card.Body className="p-0">
            <Table responsive hover className="mb-0 align-middle">
              <thead className="table-light">
                <tr>
                  <th>Câu hỏi mẫu (đã ẩn danh PII)</th>
                  <th>Số lượt hỏi</th>
                  <th>Trạng thái</th>
                  <th className="text-end">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {unanswered.length === 0 && (
                  <tr>
                    <td colSpan={4} className="text-center py-4 text-muted">
                      Chưa ghi nhận câu hỏi chưa trả lời nào.
                    </td>
                  </tr>
                )}
                {unanswered.map((uq) => (
                  <tr key={uq.id}>
                    <td>{uq.sampleQuestion}</td>
                    <td>
                      <Badge bg="dark">{uq.count}</Badge>
                    </td>
                    <td>
                      <Badge bg={uq.status === 'OPEN' ? 'warning' : uq.status === 'RESOLVED' ? 'success' : 'secondary'}>
                        {uq.status}
                      </Badge>
                    </td>
                    <td className="text-end">
                      {uq.status === 'OPEN' && (
                        <div className="d-flex justify-content-end gap-1">
                          <Button
                            size="sm"
                            variant="primary"
                            onClick={() => openCreateModal(uq.sampleQuestion, uq.id)}
                          >
                            + Thêm vào KB
                          </Button>
                          <Button
                            size="sm"
                            variant="outline-secondary"
                            onClick={() => void handleIgnoreUnanswered(uq.id)}
                          >
                            Bỏ qua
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
      )}

      <Modal show={showModal} onHide={() => setShowModal(false)} size="lg" centered>
        <Form onSubmit={handleSave}>
          <Modal.Header closeButton>
            <Modal.Title>{editingEntry ? `Sửa KB #${editingEntry.id}` : 'Thêm mục Knowledge Base'}</Modal.Title>
          </Modal.Header>
          <Modal.Body>
            <Form.Group className="mb-3">
              <Form.Label>Tiêu đề / Câu hỏi thường gặp</Form.Label>
              <Form.Control required value={title} onChange={(e) => setTitle(e.target.value)} />
            </Form.Group>
            <Form.Group className="mb-3">
              <Form.Label>Nội dung trả lời chính thức</Form.Label>
              <Form.Control
                as="textarea"
                rows={4}
                required
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />
            </Form.Group>
            <div className="row g-3">
              <div className="col-md-6">
                <Form.Group>
                  <Form.Label>Tags từ khóa (cách nhau dấu phẩy)</Form.Label>
                  <Form.Control
                    placeholder="vd: dau xe, gui xe, bai xe"
                    value={tagsText}
                    onChange={(e) => setTagsText(e.target.value)}
                  />
                </Form.Group>
              </div>
              <div className="col-md-6">
                <Form.Group>
                  <Form.Label>Chuyên khoa</Form.Label>
                  <Form.Select value={specialtyId} onChange={(e) => setSpecialtyId(e.target.value)}>
                    {SPECIALTY_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </Form.Select>
                </Form.Group>
              </div>
            </div>
            <Form.Check
              className="mt-3"
              type="switch"
              id="kb-active-switch"
              label="Kích hoạt trong AI Lễ tân"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" onClick={() => setShowModal(false)}>
              Đóng
            </Button>
            <Button type="submit" variant="primary" disabled={saving}>
              {saving ? 'Đang lưu...' : 'Lưu lại'}
            </Button>
          </Modal.Footer>
        </Form>
      </Modal>
    </div>
  );
}
