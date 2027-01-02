import { useEffect, useRef, useState } from "react";
import { Alert, Badge, Button, Col, Form, ListGroup, Modal, Row, Tab, Tabs } from "react-bootstrap";
import type { Appointment } from "../../api/appointment";
import {
  addEmrAddendum,
  saveEmrRecord,
  searchIcd10,
  type Icd10Entry,
  type LabAttachment,
  type MedicalRecord,
} from "../../api/emr";

type Props = {
  show: boolean;
  onHide: () => void;
  appointment: Appointment | null;
  records: MedicalRecord[];
  onSaved: (record: MedicalRecord) => void;
  readOnlyCompleted?: boolean;
};

type FormState = {
  chiefComplaint: string;
  clinicalExamNotes: string;
  internalNotes: string;
  diagnosis: string;
  icd10Code: string;
  icd10Name: string;
  bloodPressureSys: string;
  bloodPressureDia: string;
  heartRate: string;
  temperatureC: string;
  respiratoryRate: string;
  spo2: string;
  weightKg: string;
  heightCm: string;
  treatmentPlan: string;
  noPrescriptionNeeded: boolean;
  noPrescriptionReason: string;
  followUpDate: string;
  followUpInstructions: string;
  labAttachments: LabAttachment[];
};

type AddendumDraft = {
  reason: string;
  content: string;
  diagnosis: string;
  followUp: string;
};

type EmrDraftBundle = {
  form: FormState;
  addendum: AddendumDraft;
};

const toFormState = (record?: MedicalRecord): FormState => ({
  chiefComplaint: record?.chiefComplaint || "",
  clinicalExamNotes: record?.clinicalExamNotes || "",
  internalNotes: record?.internalNotes || "",
  diagnosis: record?.diagnosis || "",
  icd10Code: record?.icd10Code || "",
  icd10Name: record?.icd10Name || "",
  bloodPressureSys: record?.vitals?.bloodPressureSys != null ? String(record.vitals.bloodPressureSys) : "",
  bloodPressureDia: record?.vitals?.bloodPressureDia != null ? String(record.vitals.bloodPressureDia) : "",
  heartRate: record?.vitals?.heartRate != null ? String(record.vitals.heartRate) : "",
  temperatureC: record?.vitals?.temperatureC != null ? String(record.vitals.temperatureC) : "",
  respiratoryRate: record?.vitals?.respiratoryRate != null ? String(record.vitals.respiratoryRate) : "",
  spo2: record?.vitals?.spo2 != null ? String(record.vitals.spo2) : "",
  weightKg: record?.vitals?.weightKg != null ? String(record.vitals.weightKg) : "",
  heightCm: record?.vitals?.heightCm != null ? String(record.vitals.heightCm) : "",
  treatmentPlan: record?.treatmentPlan || "",
  noPrescriptionNeeded: Boolean(record?.noPrescriptionNeeded),
  noPrescriptionReason: record?.noPrescriptionReason || "",
  followUpDate: record?.followUpDate || "",
  followUpInstructions: record?.followUpInstructions || "",
  labAttachments: record?.labAttachments || [],
});

const emptyAddendumDraft = (): AddendumDraft => ({
  reason: "",
  content: "",
  diagnosis: "",
  followUp: "",
});

const parseOptionalNum = (val: string): number | null => {
  const trimmed = val.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
};

type InnerFormProps = {
  show: boolean;
  onHide: () => void;
  appointment: Appointment | null;
  patientsList: Array<{ id?: number | null; fullName?: string }>;
  activePatientIndex: number;
  onChangePatientIndex: (idx: number) => void;
  currentRecord?: MedicalRecord;
  savedDraft?: EmrDraftBundle;
  onDraftChange: (draft: EmrDraftBundle) => void;
  onClearDraft: () => void;
  dirtyTabIndices: Set<number>;
  onSaved: (record: MedicalRecord) => void;
  isCompleted: boolean;
};

function EmrRecordForm({
  show,
  onHide,
  appointment,
  patientsList,
  activePatientIndex,
  onChangePatientIndex,
  currentRecord,
  savedDraft,
  onDraftChange,
  onClearDraft,
  dirtyTabIndices,
  onSaved,
  isCompleted,
}: InnerFormProps) {
  const [form, setForm] = useState<FormState>(() => savedDraft?.form ?? toFormState(currentRecord));
  const [addendum, setAddendum] = useState<AddendumDraft>(() => savedDraft?.addendum ?? emptyAddendumDraft());
  const formRef = useRef<FormState>(form);
  const addendumRef = useRef<AddendumDraft>(addendum);
  const [icdQuery, setIcdQuery] = useState<string>("");
  const [icdOptions, setIcdOptions] = useState<Icd10Entry[]>([]);
  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string>("");
  const [successMsg, setSuccessMsg] = useState<string>("");

  const [attachTitle, setAttachTitle] = useState("");
  const [attachUrl, setAttachUrl] = useState("");
  const [attachCategory, setAttachCategory] = useState<LabAttachment["category"]>("LAB");

  useEffect(() => {
    if (!show || !icdQuery.trim()) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      const results = await searchIcd10(icdQuery.trim());
      if (!cancelled) setIcdOptions(results);
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [icdQuery, show]);

  const updateForm = (updater: (prev: FormState) => FormState) => {
    const next = updater(formRef.current);
    formRef.current = next;
    setForm(next);
    onDraftChange({ form: next, addendum: addendumRef.current });
  };

  const updateAddendum = (updater: (prev: AddendumDraft) => AddendumDraft) => {
    const next = updater(addendumRef.current);
    addendumRef.current = next;
    setAddendum(next);
    onDraftChange({ form: formRef.current, addendum: next });
  };

  const handleAddAttachment = () => {
    if (!attachTitle.trim() || !attachUrl.trim()) return;
    updateForm((prev) => ({
      ...prev,
      labAttachments: [
        ...prev.labAttachments,
        {
          title: attachTitle.trim(),
          url: attachUrl.trim(),
          category: attachCategory,
        },
      ],
    }));
    setAttachTitle("");
    setAttachUrl("");
  };

  const handleRemoveAttachment = (idx: number) => {
    updateForm((prev) => ({
      ...prev,
      labAttachments: prev.labAttachments.filter((_, i) => i !== idx),
    }));
  };

  const handleSave = async () => {
    if (!appointment) return;
    setSaving(true);
    setError("");
    setSuccessMsg("");
    const targetPatient = patientsList[activePatientIndex];
    const res = await saveEmrRecord(appointment.id, {
      patientIndex: activePatientIndex,
      patientProfileId:
        targetPatient && typeof targetPatient.id === "number" ? targetPatient.id : null,
      chiefComplaint: form.chiefComplaint || null,
      clinicalExamNotes: form.clinicalExamNotes || null,
      internalNotes: form.internalNotes || null,
      diagnosis: form.diagnosis || null,
      icd10Code: form.icd10Code || null,
      icd10Name: form.icd10Name || null,
      vitals: {
        bloodPressureSys: parseOptionalNum(form.bloodPressureSys),
        bloodPressureDia: parseOptionalNum(form.bloodPressureDia),
        heartRate: parseOptionalNum(form.heartRate),
        temperatureC: parseOptionalNum(form.temperatureC),
        respiratoryRate: parseOptionalNum(form.respiratoryRate),
        spo2: parseOptionalNum(form.spo2),
        weightKg: parseOptionalNum(form.weightKg),
        heightCm: parseOptionalNum(form.heightCm),
      },
      treatmentPlan: form.treatmentPlan || null,
      noPrescriptionNeeded: form.noPrescriptionNeeded,
      noPrescriptionReason: form.noPrescriptionReason || null,
      followUpDate: form.followUpDate || null,
      followUpInstructions: form.followUpInstructions || null,
      labAttachments: form.labAttachments,
    });
    if (res.ok && res.data) {
      onClearDraft();
      setSuccessMsg(`Đã lưu hồ sơ bệnh án (v${res.data.version}).`);
      onSaved(res.data);
    } else {
      setError(res.error || "Không thể lưu hồ sơ bệnh án.");
    }
    setSaving(false);
  };

  const handleAddAddendum = async () => {
    if (!appointment) return;
    if (addendum.reason.trim().length < 5 || addendum.content.trim().length < 5) {
      setError("Vui lòng nhập lý do và nội dung bổ sung tối thiểu 5 ký tự.");
      return;
    }
    setSaving(true);
    setError("");
    setSuccessMsg("");
    const res = await addEmrAddendum(appointment.id, {
      patientIndex: activePatientIndex,
      reason: addendum.reason.trim(),
      content: addendum.content.trim(),
      diagnosisUpdate: addendum.diagnosis.trim() || null,
      followUpDateUpdate: addendum.followUp.trim() || null,
    });
    if (res.ok && res.data) {
      onClearDraft();
      const cleared = emptyAddendumDraft();
      addendumRef.current = cleared;
      setAddendum(cleared);
      setSuccessMsg("Đã thêm ghi chú bổ sung sau hoàn tất (addendum).");
      onSaved(res.data);
    } else {
      setError(res.error || "Không thể thêm ghi chú bổ sung.");
    }
    setSaving(false);
  };

  return (
    <>
      <Modal.Header closeButton>
        <Modal.Title>
          Hồ sơ bệnh án (EMR) #{appointment?.appointmentNo || appointment?.id}{" "}
          {isCompleted && <Badge bg="secondary">Bổ sung (Addendum)</Badge>}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {patientsList.length > 1 && (
          <Tabs
            activeKey={String(activePatientIndex)}
            onSelect={(k) => onChangePatientIndex(Number(k || 0))}
            className="mb-3"
          >
            {patientsList.map((p, idx) => (
              <Tab
                key={idx}
                eventKey={String(idx)}
                title={`#${idx + 1}. ${p.fullName || "Bệnh nhân"}${dirtyTabIndices.has(idx) ? " *" : ""}`}
              />
            ))}
          </Tabs>
        )}

        {error && <Alert variant="danger">{error}</Alert>}
        {successMsg && <Alert variant="success">{successMsg}</Alert>}

        <Row className="g-3">
          <Col md={6}>
            <Form.Label className="fw-semibold small">Tìm mã bệnh ICD-10 (ngoại trú)</Form.Label>
            <Form.Control
              size="sm"
              placeholder="Gõ tên bệnh hoặc mã (vd: viêm họng, J02, I10)..."
              value={icdQuery}
              disabled={isCompleted}
              onChange={(e) => setIcdQuery(e.target.value)}
            />
            {!isCompleted && icdQuery.trim() && icdOptions.length > 0 && (
              <ListGroup className="mt-1 shadow-sm" style={{ maxHeight: 160, overflowY: "auto" }}>
                {icdOptions.map((item) => (
                  <ListGroup.Item
                    key={item.code}
                    action
                    type="button"
                    className="py-1 px-2 small"
                    onClick={() => {
                      updateForm((prev) => ({
                        ...prev,
                        icd10Code: item.code,
                        icd10Name: item.nameVi,
                        diagnosis: prev.diagnosis || item.nameVi,
                      }));
                      setIcdQuery("");
                      setIcdOptions([]);
                    }}
                  >
                    <strong>{item.code}</strong> — {item.nameVi}{" "}
                    <span className="text-muted">({item.category})</span>
                  </ListGroup.Item>
                ))}
              </ListGroup>
            )}
          </Col>
          <Col md={2}>
            <Form.Label className="fw-semibold small">Mã ICD-10</Form.Label>
            <Form.Control
              size="sm"
              placeholder="J02.9"
              value={form.icd10Code}
              disabled={isCompleted}
              onChange={(e) => updateForm((p) => ({ ...p, icd10Code: e.target.value.toUpperCase() }))}
            />
          </Col>
          <Col md={4}>
            <Form.Label className="fw-semibold small">Tên bệnh theo ICD-10</Form.Label>
            <Form.Control
              size="sm"
              value={form.icd10Name}
              disabled={isCompleted}
              onChange={(e) => updateForm((p) => ({ ...p, icd10Name: e.target.value }))}
            />
          </Col>

          <Col md={12}>
            <Form.Label className="fw-semibold small">Chẩn đoán lâm sàng</Form.Label>
            <Form.Control
              value={form.diagnosis}
              disabled={isCompleted}
              placeholder="Nhập chẩn đoán chính..."
              onChange={(e) => updateForm((p) => ({ ...p, diagnosis: e.target.value }))}
            />
          </Col>

          <Col md={12}>
            <div className="p-2 border rounded bg-light">
              <div className="fw-semibold small mb-2">Sinh hiệu (Vitals)</div>
              <Row className="g-2">
                <Col xs={6} md={3}>
                  <Form.Control
                    size="sm"
                    type="number"
                    placeholder="HA tâm thu (mmHg)"
                    value={form.bloodPressureSys}
                    disabled={isCompleted}
                    onChange={(e) => updateForm((p) => ({ ...p, bloodPressureSys: e.target.value }))}
                  />
                </Col>
                <Col xs={6} md={3}>
                  <Form.Control
                    size="sm"
                    type="number"
                    placeholder="HA tâm trương"
                    value={form.bloodPressureDia}
                    disabled={isCompleted}
                    onChange={(e) => updateForm((p) => ({ ...p, bloodPressureDia: e.target.value }))}
                  />
                </Col>
                <Col xs={6} md={2}>
                  <Form.Control
                    size="sm"
                    type="number"
                    placeholder="Mạch (l/p)"
                    value={form.heartRate}
                    disabled={isCompleted}
                    onChange={(e) => updateForm((p) => ({ ...p, heartRate: e.target.value }))}
                  />
                </Col>
                <Col xs={6} md={2}>
                  <Form.Control
                    size="sm"
                    type="number"
                    step="0.1"
                    placeholder="Nhiệt (°C)"
                    value={form.temperatureC}
                    disabled={isCompleted}
                    onChange={(e) => updateForm((p) => ({ ...p, temperatureC: e.target.value }))}
                  />
                </Col>
                <Col xs={6} md={2}>
                  <Form.Control
                    size="sm"
                    type="number"
                    placeholder="SpO2 (%)"
                    value={form.spo2}
                    disabled={isCompleted}
                    onChange={(e) => updateForm((p) => ({ ...p, spo2: e.target.value }))}
                  />
                </Col>
                <Col xs={6} md={4}>
                  <Form.Control
                    size="sm"
                    type="number"
                    placeholder="Nhịp thở (l/p)"
                    value={form.respiratoryRate}
                    disabled={isCompleted}
                    onChange={(e) => updateForm((p) => ({ ...p, respiratoryRate: e.target.value }))}
                  />
                </Col>
                <Col xs={6} md={4}>
                  <Form.Control
                    size="sm"
                    type="number"
                    step="0.1"
                    placeholder="Cân nặng (kg)"
                    value={form.weightKg}
                    disabled={isCompleted}
                    onChange={(e) => updateForm((p) => ({ ...p, weightKg: e.target.value }))}
                  />
                </Col>
                <Col xs={6} md={4}>
                  <Form.Control
                    size="sm"
                    type="number"
                    placeholder="Chiều cao (cm)"
                    value={form.heightCm}
                    disabled={isCompleted}
                    onChange={(e) => updateForm((p) => ({ ...p, heightCm: e.target.value }))}
                  />
                </Col>
              </Row>
            </div>
          </Col>

          <Col md={6}>
            <Form.Label className="fw-semibold small">Lý do khám / Bệnh sử</Form.Label>
            <Form.Control
              as="textarea"
              rows={2}
              value={form.chiefComplaint}
              disabled={isCompleted}
              onChange={(e) => updateForm((p) => ({ ...p, chiefComplaint: e.target.value }))}
            />
          </Col>
          <Col md={6}>
            <Form.Label className="fw-semibold small">Ghi chú thăm khám lâm sàng</Form.Label>
            <Form.Control
              as="textarea"
              rows={2}
              value={form.clinicalExamNotes}
              disabled={isCompleted}
              onChange={(e) => updateForm((p) => ({ ...p, clinicalExamNotes: e.target.value }))}
            />
          </Col>
          <Col md={6}>
            <Form.Label className="fw-semibold small">Hướng xử trí / Lời dặn bệnh nhân</Form.Label>
            <Form.Control
              as="textarea"
              rows={2}
              value={form.treatmentPlan}
              disabled={isCompleted}
              onChange={(e) => updateForm((p) => ({ ...p, treatmentPlan: e.target.value }))}
            />
          </Col>
          <Col md={6}>
            <Form.Label className="fw-semibold small">Ghi chú nội bộ (ẩn khỏi bệnh nhân)</Form.Label>
            <Form.Control
              as="textarea"
              rows={2}
              value={form.internalNotes}
              disabled={isCompleted}
              onChange={(e) => updateForm((p) => ({ ...p, internalNotes: e.target.value }))}
            />
          </Col>

          <Col md={4}>
            <Form.Label className="fw-semibold small">Ngày tái khám</Form.Label>
            <Form.Control
              type="date"
              size="sm"
              value={form.followUpDate}
              disabled={isCompleted}
              onChange={(e) => updateForm((p) => ({ ...p, followUpDate: e.target.value }))}
            />
          </Col>
          <Col md={8}>
            <Form.Label className="fw-semibold small">Hướng dẫn tái khám</Form.Label>
            <Form.Control
              size="sm"
              value={form.followUpInstructions}
              disabled={isCompleted}
              placeholder="Ví dụ: Mang kết quả xét nghiệm máu khi tái khám..."
              onChange={(e) => updateForm((p) => ({ ...p, followUpInstructions: e.target.value }))}
            />
          </Col>

          <Col md={12}>
            <Form.Check
              type="checkbox"
              id="emr-no-prescription-needed"
              label="Khám tư vấn không cần kê thuốc (cho phép hoàn thành khám không cần đơn thuốc)"
              checked={form.noPrescriptionNeeded}
              disabled={isCompleted}
              onChange={(e) =>
                updateForm((p) => ({ ...p, noPrescriptionNeeded: e.target.checked }))
              }
            />
            {form.noPrescriptionNeeded && (
              <Form.Control
                size="sm"
                className="mt-2"
                placeholder="Ghi rõ lý do không kê thuốc (vd: theo dõi thêm, hướng dẫn chế độ ăn)..."
                value={form.noPrescriptionReason}
                disabled={isCompleted}
                onChange={(e) =>
                  updateForm((p) => ({ ...p, noPrescriptionReason: e.target.value }))
                }
              />
            )}
          </Col>

          <Col md={12}>
            <div className="border rounded p-2">
              <div className="fw-semibold small mb-2">Đính kèm xét nghiệm / chẩn đoán hình ảnh</div>
              {form.labAttachments.length > 0 && (
                <ul className="small mb-2 ps-3">
                  {form.labAttachments.map((att, idx) => (
                    <li key={idx} className="mb-1">
                      <Badge bg="info" className="me-1">{att.category}</Badge>
                      <a href={att.url} target="_blank" rel="noopener noreferrer">
                        {att.title}
                      </a>
                      {!isCompleted && (
                        <Button
                          variant="link"
                          size="sm"
                          className="text-danger p-0 ms-2"
                          onClick={() => handleRemoveAttachment(idx)}
                        >
                          Xóa
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {!isCompleted && (
                <Row className="g-2 align-items-center">
                  <Col md={3}>
                    <Form.Select
                      size="sm"
                      value={attachCategory}
                      onChange={(e) => setAttachCategory(e.target.value as LabAttachment["category"])}
                    >
                      <option value="LAB">Xét nghiệm</option>
                      <option value="IMAGING">Chẩn đoán hình ảnh</option>
                      <option value="REFERRAL">Giấy chuyển tuyến</option>
                      <option value="OTHER">Khác</option>
                    </Form.Select>
                  </Col>
                  <Col md={3}>
                    <Form.Control
                      size="sm"
                      placeholder="Tên tài liệu"
                      value={attachTitle}
                      onChange={(e) => setAttachTitle(e.target.value)}
                    />
                  </Col>
                  <Col md={4}>
                    <Form.Control
                      size="sm"
                      placeholder="URL kết quả (https://...)"
                      value={attachUrl}
                      onChange={(e) => setAttachUrl(e.target.value)}
                    />
                  </Col>
                  <Col md={2}>
                    <Button
                      size="sm"
                      variant="outline-primary"
                      className="w-100"
                      onClick={handleAddAttachment}
                    >
                      + Thêm
                    </Button>
                  </Col>
                </Row>
              )}
            </div>
          </Col>
        </Row>

        {currentRecord?.addenda && currentRecord.addenda.length > 0 && (
          <div className="mt-3 p-3 border rounded bg-light">
            <h6 className="fw-bold mb-2">Lịch sử bổ sung sau hoàn tất (Addenda)</h6>
            {currentRecord.addenda.map((ad, idx) => (
              <div key={idx} className="small border-bottom pb-2 mb-2">
                <div className="fw-semibold">
                  {ad.reason} — <span className="text-muted">{ad.addedByName || "Bác sĩ"}</span>
                </div>
                <div>{ad.content}</div>
                {ad.diagnosisUpdate && <div><strong>Cập nhật chẩn đoán:</strong> {ad.diagnosisUpdate}</div>}
                {ad.followUpDateUpdate && <div><strong>Cập nhật tái khám:</strong> {ad.followUpDateUpdate}</div>}
              </div>
            ))}
          </div>
        )}

        {isCompleted && (
          <div className="mt-3 p-3 border border-warning rounded bg-warning-subtle">
            <h6 className="fw-bold mb-2">Thêm ghi chú bổ sung sau hoàn tất (Addendum)</h6>
            <Row className="g-2">
              <Col md={12}>
                <Form.Control
                  size="sm"
                  placeholder="Lý do bổ sung (bắt buộc, tối thiểu 5 ký tự)..."
                  value={addendum.reason}
                  onChange={(e) => updateAddendum((p) => ({ ...p, reason: e.target.value }))}
                />
              </Col>
              <Col md={12}>
                <Form.Control
                  as="textarea"
                  rows={2}
                  size="sm"
                  placeholder="Nội dung bổ sung (bắt buộc, tối thiểu 5 ký tự)..."
                  value={addendum.content}
                  onChange={(e) => updateAddendum((p) => ({ ...p, content: e.target.value }))}
                />
              </Col>
              <Col md={8}>
                <Form.Control
                  size="sm"
                  placeholder="Cập nhật chẩn đoán (tùy chọn)"
                  value={addendum.diagnosis}
                  onChange={(e) => updateAddendum((p) => ({ ...p, diagnosis: e.target.value }))}
                />
              </Col>
              <Col md={4}>
                <Form.Control
                  size="sm"
                  type="date"
                  value={addendum.followUp}
                  onChange={(e) => updateAddendum((p) => ({ ...p, followUp: e.target.value }))}
                />
              </Col>
            </Row>
          </div>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onHide} disabled={saving}>
          Đóng
        </Button>
        {!isCompleted ? (
          <Button variant="primary" onClick={handleSave} disabled={saving}>
            {saving ? "Đang lưu..." : "Lưu hồ sơ bệnh án"}
          </Button>
        ) : (
          <Button variant="warning" onClick={handleAddAddendum} disabled={saving}>
            {saving ? "Đang lưu..." : "Lưu bổ sung (Addendum)"}
          </Button>
        )}
      </Modal.Footer>
    </>
  );
}

export default function EmrRecordModal({
  show,
  onHide,
  appointment,
  records,
  onSaved,
  readOnlyCompleted = false,
}: Props) {
  const apptId = appointment?.id ?? 0;
  const patientsList =
    Array.isArray(appointment?.patients) && appointment.patients.length > 0
      ? appointment.patients
      : [{ fullName: appointment?.patientName || "Bệnh nhân" }];

  const [tabState, setTabState] = useState<{ apptId: number; index: number }>({
    apptId,
    index: 0,
  });
  const [drafts, setDrafts] = useState<Record<string, EmrDraftBundle>>({});

  const activePatientIndex = tabState.apptId === apptId ? tabState.index : 0;
  const currentRecord = records.find((r) => (r.patientIndex ?? 0) === activePatientIndex);
  const isCompleted = readOnlyCompleted || appointment?.status === "COMPLETED";
  const draftKey = `${apptId}:${activePatientIndex}`;
  const dirtyTabIndices = new Set<number>();
  for (const key of Object.keys(drafts)) {
    if (key.startsWith(`${apptId}:`)) {
      const idx = Number(key.slice(`${apptId}:`.length));
      if (Number.isInteger(idx)) dirtyTabIndices.add(idx);
    }
  }

  const formKey = `${apptId}-${activePatientIndex}-${show ? "open" : "closed"}`;

  return (
    <Modal show={show} onHide={onHide} size="xl" centered scrollable>
      <EmrRecordForm
        key={formKey}
        show={show}
        onHide={onHide}
        appointment={appointment}
        patientsList={patientsList}
        activePatientIndex={activePatientIndex}
        onChangePatientIndex={(idx) => setTabState({ apptId, index: idx })}
        currentRecord={currentRecord}
        savedDraft={drafts[draftKey]}
        dirtyTabIndices={dirtyTabIndices}
        onDraftChange={(next) =>
          setDrafts((prev) => ({
            ...prev,
            [draftKey]: next,
          }))
        }
        onClearDraft={() =>
          setDrafts((prev) => {
            if (!(draftKey in prev)) return prev;
            const copy = { ...prev };
            delete copy[draftKey];
            return copy;
          })
        }
        onSaved={onSaved}
        isCompleted={isCompleted}
      />
    </Modal>
  );
}
