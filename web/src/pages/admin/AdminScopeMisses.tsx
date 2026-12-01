import { useEffect, useState } from 'react';
import { Badge, Button, Card, Form, InputGroup, Spinner, Table } from 'react-bootstrap';
import {
  deleteCustomScopeExample,
  exportScopeExamplesJson,
  fetchScopeMisses,
  promoteScopeMissToExample,
  updateScopeMissReview,
  type CustomScopeExampleItem,
  type ScopeMissItem,
} from '../../api/aiReceptionist';
import { useToast } from '../../components/common/ToastProvider';

type ScopeLabel = 'IN_SCOPE' | 'UNCLEAR' | 'OFF_TOPIC';

export default function AdminScopeMisses() {
  const { showSuccess, showError } = useToast();
  const [misses, setMisses] = useState<ScopeMissItem[]>([]);
  const [customExamples, setCustomExamples] = useState<CustomScopeExampleItem[]>([]);
  const [customCount, setCustomCount] = useState(0);
  const [maxCustomExamples, setMaxCustomExamples] = useState(100);
  const [statusFilter, setStatusFilter] = useState<string>('NEW');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [draftLabels, setDraftLabels] = useState<Record<string, ScopeLabel>>({});

  const refreshData = async (nextStatus = statusFilter, nextSearch = search) => {
    setLoading(true);
    try {
      const data = await fetchScopeMisses({
        reviewedStatus: nextStatus === 'ALL' ? undefined : nextStatus,
        search: nextSearch.trim() || undefined,
      });
      setMisses(data.misses);
      setCustomExamples(data.customExamples);
      setCustomCount(data.customCount);
      setMaxCustomExamples(data.maxCustomExamples);
      const initialDrafts: Record<string, ScopeLabel> = {};
      for (const m of data.misses) {
        const sug = m.suggestedLabel?.scope;
        if (sug === 'IN_SCOPE' || sug === 'UNCLEAR' || sug === 'OFF_TOPIC') {
          initialDrafts[m._id] = sug;
        } else {
          initialDrafts[m._id] = m.scope === 'UNCLEAR' ? 'UNCLEAR' : 'OFF_TOPIC';
        }
      }
      setDraftLabels(initialDrafts);
    } catch {
      showError('Không thể tải danh sách scope_misses (chỉ Admin có quyền)');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refreshData(statusFilter, search);
  }, [statusFilter]);

  const handlePromote = async (item: ScopeMissItem) => {
    const scope = draftLabels[item._id] || 'IN_SCOPE';
    try {
      await promoteScopeMissToExample(item._id, {
        scope,
        intent: item.intent,
        text: item.redactedText.slice(0, 200),
      });
      showSuccess(`Đã thêm ví dụ "${scope}" vào scope_examples_custom`);
      await refreshData();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Không thể thêm vào ví dụ';
      showError(msg);
    }
  };

  const handleIgnore = async (item: ScopeMissItem) => {
    try {
      await updateScopeMissReview(item._id, { reviewedStatus: 'IGNORED' });
      showSuccess('Đã đánh dấu bỏ qua');
      await refreshData();
    } catch {
      showError('Không thể cập nhật trạng thái');
    }
  };

  const handleDeleteExample = async (id: number) => {
    try {
      await deleteCustomScopeExample(id);
      showSuccess('Đã xóa ví dụ tùy chỉnh');
      await refreshData();
    } catch {
      showError('Không thể xóa ví dụ tùy chỉnh');
    }
  };

  const handleExportJson = async () => {
    try {
      const data = await exportScopeExamplesJson();
      const blob = new Blob([JSON.stringify(data.examples, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `scope-examples-${data.exportedAt.slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showSuccess(`Đã xuất ${data.totalCount} ví dụ (${data.customCount} tùy chỉnh)`);
    } catch {
      showError('Không thể xuất file JSON');
    }
  };

  return (
    <div className="vstack gap-4">
      <div className="d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div>
          <h2 className="fw-bold mb-1">Rà soát Scope Misses &amp; Vòng lặp Few-Shot</h2>
          <div className="text-muted small">
            Dữ liệu đã ẩn PII. Ví dụ tùy chỉnh luôn được chèn vào prompt dưới dạng dữ liệu trích dẫn JSON, không bao giờ thành chỉ dẫn hệ thống.
          </div>
        </div>
        <div className="d-flex align-items-center gap-2">
          <Badge bg={customCount >= maxCustomExamples ? 'danger' : 'info'} className="px-3 py-2">
            Ví dụ tùy chỉnh: {customCount}/{maxCustomExamples}
          </Badge>
          <Button variant="outline-primary" size="sm" onClick={() => void handleExportJson()}>
            Xuất JSON
          </Button>
        </div>
      </div>

      <Card className="shadow-sm border-0">
        <Card.Header className="d-flex flex-wrap justify-content-between align-items-center gap-2 py-3">
          <div className="d-flex gap-2">
            {['NEW', 'LABELED', 'IGNORED', 'ALL'].map((st) => (
              <Button
                key={st}
                size="sm"
                variant={statusFilter === st ? 'primary' : 'outline-secondary'}
                onClick={() => setStatusFilter(st)}
              >
                {st}
              </Button>
            ))}
          </div>
          <InputGroup size="sm" style={{ maxWidth: 320 }}>
            <Form.Control
              placeholder="Tìm nội dung đã redact..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Button variant="outline-primary" onClick={() => void refreshData(statusFilter, search)}>
              Tìm
            </Button>
          </InputGroup>
        </Card.Header>
        <Card.Body className="p-0">
          {loading ? (
            <div className="p-4 text-center">
              <Spinner animation="border" size="sm" /> Đang tải dữ liệu...
            </div>
          ) : (
            <Table responsive hover className="mb-0 align-middle">
              <thead className="table-light">
                <tr>
                  <th>Nội dung (đã redact PII)</th>
                  <th>Lớp / Scope</th>
                  <th>Lần gặp</th>
                  <th>Trạng thái</th>
                  <th style={{ width: 170 }}>Gán nhãn</th>
                  <th className="text-end">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {misses.length === 0 && (
                  <tr>
                    <td colSpan={6} className="text-center py-4 text-muted">
                      Không có bản ghi nào trong nhóm này.
                    </td>
                  </tr>
                )}
                {misses.map((m) => (
                  <tr key={m._id}>
                    <td style={{ maxWidth: 360 }}>
                      <div className="fw-medium">{m.redactedText}</div>
                      {m.suggestedLabel?.scope && (
                        <div className="small text-muted">Đã gợi ý: {m.suggestedLabel.scope}</div>
                      )}
                    </td>
                    <td>
                      <Badge bg="secondary" className="me-1">{m.layer}</Badge>
                      <Badge bg={m.scope === 'UNCLEAR' ? 'warning' : 'dark'}>{m.scope}</Badge>
                    </td>
                    <td>{m.count}x</td>
                    <td>
                      <Badge bg={m.reviewedStatus === 'LABELED' ? 'success' : m.reviewedStatus === 'IGNORED' ? 'secondary' : 'primary'}>
                        {m.reviewedStatus}
                      </Badge>
                    </td>
                    <td>
                      <Form.Select
                        size="sm"
                        value={draftLabels[m._id] || 'IN_SCOPE'}
                        onChange={(e) =>
                          setDraftLabels((prev) => ({
                            ...prev,
                            [m._id]: e.target.value as ScopeLabel,
                          }))
                        }
                      >
                        <option value="IN_SCOPE">IN_SCOPE</option>
                        <option value="UNCLEAR">UNCLEAR</option>
                        <option value="OFF_TOPIC">OFF_TOPIC</option>
                      </Form.Select>
                    </td>
                    <td className="text-end">
                      <div className="d-flex justify-content-end gap-2">
                        <Button
                          size="sm"
                          variant="success"
                          disabled={customCount >= maxCustomExamples || m.redactedText.length > 200}
                          title={m.redactedText.length > 200 ? 'Vượt giới hạn 200 ký tự' : undefined}
                          onClick={() => void handlePromote(m)}
                        >
                          + Thêm vào ví dụ
                        </Button>
                        {m.reviewedStatus !== 'IGNORED' && (
                          <Button size="sm" variant="outline-secondary" onClick={() => void handleIgnore(m)}>
                            Bỏ qua
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Card.Body>
      </Card>

      <Card className="shadow-sm border-0">
        <Card.Header className="py-3">
          <Card.Title as="h5" className="mb-0">
            Ví dụ tùy chỉnh đang hoạt động (`scope_examples_custom`: {customExamples.length})
          </Card.Title>
        </Card.Header>
        <Card.Body className="p-0">
          <Table responsive hover className="mb-0 align-middle">
            <thead className="table-light">
              <tr>
                <th style={{ width: 70 }}>ID</th>
                <th>Văn bản (tối đa 200 ký tự)</th>
                <th>Nhãn Scope</th>
                <th className="text-end">Xóa</th>
              </tr>
            </thead>
            <tbody>
              {customExamples.length === 0 && (
                <tr>
                  <td colSpan={4} className="text-center py-3 text-muted">
                    Chưa có ví dụ tùy chỉnh nào.
                  </td>
                </tr>
              )}
              {customExamples.map((ex) => (
                <tr key={ex.id}>
                  <td>#{ex.id}</td>
                  <td>{ex.text}</td>
                  <td>
                    <Badge bg={ex.scope === 'IN_SCOPE' ? 'success' : ex.scope === 'UNCLEAR' ? 'warning' : 'danger'}>
                      {ex.scope}
                    </Badge>
                  </td>
                  <td className="text-end">
                    <Button size="sm" variant="outline-danger" onClick={() => void handleDeleteExample(ex.id)}>
                      Xóa
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card.Body>
      </Card>
    </div>
  );
}
