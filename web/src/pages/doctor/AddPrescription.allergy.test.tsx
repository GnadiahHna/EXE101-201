import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Appointment } from '../../api/appointment';

const fetchDetailMock = vi.fn();
const createPrescriptionsMock = vi.fn();
const updatePrescriptionsMock = vi.fn();
const getPrescriptionsByAppointmentMock = vi.fn();
const amendPrescriptionMock = vi.fn();
const getPrescriptionHistoryMock = vi.fn();

vi.mock('../../api/appointment', () => ({
  fetchDetail: (...args: unknown[]) => fetchDetailMock(...args),
}));

vi.mock('../../api/prescription', () => ({
  createPrescriptions: (...args: unknown[]) => createPrescriptionsMock(...args),
  updatePrescriptions: (...args: unknown[]) => updatePrescriptionsMock(...args),
  getPrescriptionsByAppointment: (...args: unknown[]) => getPrescriptionsByAppointmentMock(...args),
}));

vi.mock('../../api/emr', () => ({
  amendPrescription: (...args: unknown[]) => amendPrescriptionMock(...args),
  getPrescriptionHistory: (...args: unknown[]) => getPrescriptionHistoryMock(...args),
  getPrescriptionPrintData: vi.fn().mockResolvedValue({ ok: false, error: 'none' }),
  downloadPrescriptionPdf: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock('../../api/prescriptionSafety', () => ({
  checkPrescriptionSafety: vi.fn().mockResolvedValue({
    ok: true,
    data: {
      allergyWarnings: [],
      interactionWarnings: [],
      contraindicationWarnings: [],
      doseWarnings: [],
      unlistedDrugs: [],
      catalogMatches: [],
      blockingWarnings: [],
      summary: {
        totalMedicines: 0,
        catalogMatchedCount: 0,
        unlistedCount: 0,
        allergyWarningCount: 0,
        interactionWarningCount: 0,
        contraindicationWarningCount: 0,
        doseWarningCount: 0,
        blockingCount: 0,
        hasWarnings: false,
        hasBlockingWarnings: false,
      },
    },
  }),
}));

import AddPrescription from './AddPrescription';

const multiPatientAppt: Appointment = {
  id: 77,
  appointmentNo: 'OFF0077',
  appointmentDate: '2027-01-05',
  appointmentTime: '09:00',
  status: 'IN_PROGRESS',
  patientName: 'Nguyễn Văn A, Bé Minh',
  doctorName: 'BS. Trần B',
  patients: [
    {
      id: 1,
      fullName: 'Nguyễn Văn A',
      relationship: 'Bản thân',
      intake: { symptoms: 'Đau đầu', allergies: [] },
    },
    {
      id: 2,
      fullName: 'Bé Minh',
      relationship: 'Con',
      intake: { symptoms: 'Viêm họng', allergies: ['Penicillin'] },
    },
  ],
};

describe('AddPrescription allergy safety banner, structured TT 52 fields, multi-patient & amendment', () => {
  beforeEach(() => {
    fetchDetailMock.mockReset();
    createPrescriptionsMock.mockReset();
    updatePrescriptionsMock.mockReset();
    getPrescriptionsByAppointmentMock.mockReset();
    amendPrescriptionMock.mockReset();
    getPrescriptionHistoryMock.mockReset();
    getPrescriptionsByAppointmentMock.mockResolvedValue({ ok: true, data: [] });
  });

  it('shows per-patient allergy banner upfront, sends structured TT 52 fields + target patient, and requires clinical reason before override', async () => {
    fetchDetailMock.mockResolvedValue({ ok: true, data: multiPatientAppt });
    createPrescriptionsMock
      .mockResolvedValueOnce({
        ok: false,
        isAllergyWarning: true,
        errorCode: 'ALLERGY_WARNING',
        error: 'CẢNH BÁO DỊ ỨNG THUỐC: Penicillin',
        allergyDetails: [
          {
            medicineName: 'Amoxicillin 500mg',
            matchedAllergy: 'penicillin',
            allergyGroup: 'Penicillin',
            patientIndex: 1,
            patientId: 2,
            patientName: 'Bé Minh',
            message: '[Bé Minh] Thuốc Amoxicillin 500mg có nguy cơ dị ứng Penicillin.',
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        data: [],
      });

    render(
      <MemoryRouter initialEntries={['/doctor/appointment/77/prescription?patientIndex=1']}>
        <Routes>
          <Route path="/doctor/appointment/:id/prescription" element={<AddPrescription />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Tiền sử dị ứng đã ghi nhận/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Lưu đơn thuốc' })).not.toBeDisabled();
    });
    expect(screen.getByText(/Bé Minh \(Con\):/i)).toBeInTheDocument();
    expect(screen.getByText('Penicillin')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Nhập tên biệt dược/thuốc'), {
      target: { value: 'Amoxicillin 500mg' },
    });
    fireEvent.change(screen.getByPlaceholderText('Hoạt chất (INN)'), {
      target: { value: 'Amoxicillin' },
    });
    fireEvent.change(screen.getByPlaceholderText('Hàm lượng (vd: 500mg)'), {
      target: { value: '500mg' },
    });
    fireEvent.change(screen.getByPlaceholderText('Liều/lần (vd: 1 viên)'), {
      target: { value: '1 viên' },
    });
    fireEvent.change(screen.getByPlaceholderText('Tần suất (vd: 2 lần/ngày)'), {
      target: { value: '3 lần/ngày' },
    });
    fireEvent.change(screen.getByPlaceholderText('Tổng SL (vd: 14 viên)'), {
      target: { value: '15 viên' },
    });
    fireEvent.change(screen.getByLabelText('Dạng bào chế'), {
      target: { value: 'Viên nang' },
    });
    fireEvent.change(screen.getByPlaceholderText('Số lượng'), {
      target: { value: '500' },
    });
    fireEvent.change(screen.getByPlaceholderText('Số ngày/tuần'), {
      target: { value: '5' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Lưu đơn thuốc' }));

    expect(await screen.findByText(/CẢNH BÁO NGUY CƠ DỊ ỨNG THUỐC/i)).toBeInTheDocument();
    expect(screen.getByText('[Bé Minh] Thuốc Amoxicillin 500mg có nguy cơ dị ứng Penicillin.')).toBeInTheDocument();
    expect(createPrescriptionsMock).toHaveBeenCalledTimes(1);

    const overrideBtn = screen.getByRole('button', { name: /Xác nhận ghi đè/i });
    fireEvent.click(overrideBtn);
    expect(await screen.findByText(/tối thiểu 5 ký tự/i)).toBeInTheDocument();
    expect(createPrescriptionsMock).toHaveBeenCalledTimes(1);

    const reasonInput = screen.getByLabelText(/Lý do lâm sàng bắt buộc/i);
    fireEvent.change(reasonInput, {
      target: { value: 'Bệnh nhân đã test nội bì âm tính, bác sĩ theo dõi trực tiếp' },
    });
    fireEvent.click(overrideBtn);

    await waitFor(() => {
      expect(createPrescriptionsMock).toHaveBeenCalledTimes(2);
    });
    expect(createPrescriptionsMock).toHaveBeenLastCalledWith(
      77,
      [
        {
          medicineName: 'Amoxicillin 500mg',
          dosage: '500 mg',
          duration: '5 ngày',
          instructions: null,
          activeIngredient: 'Amoxicillin',
          strength: '500mg',
          dosageForm: 'Viên nang',
          dose: '1 viên',
          frequency: '3 lần/ngày',
          durationDays: 5,
          route: 'Uống',
          quantity: '15 viên',
        },
      ],
      true,
      'Bệnh nhân đã test nội bì âm tính, bác sĩ theo dõi trực tiếp',
      { patientIndex: 1, patientProfileId: 2 }
    );
  });

  it('requires amendmentReason in post-completion amend mode before calling API', async () => {
    fetchDetailMock.mockResolvedValue({
      ok: true,
      data: { ...multiPatientAppt, status: 'COMPLETED' },
    });
    getPrescriptionsByAppointmentMock.mockResolvedValue({
      ok: true,
      data: [
        {
          id: 90,
          medicineName: 'Paracetamol 500mg',
          dosage: '500 mg',
          duration: '3 ngày',
          version: 1,
        },
      ],
    });
    amendPrescriptionMock.mockResolvedValue({ ok: true, data: [] });

    render(
      <MemoryRouter initialEntries={['/doctor/appointment/77/prescription?amend=true']}>
        <Routes>
          <Route path="/doctor/appointment/:id/prescription" element={<AddPrescription />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('Bổ sung / Điều chỉnh đơn thuốc sau hoàn tất')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('Paracetamol 500mg')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Lưu bổ sung đơn (Addendum)' })).not.toBeDisabled();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu bổ sung đơn (Addendum)' }));
    expect(await screen.findByText(/tối thiểu 5 ký tự/i)).toBeInTheDocument();
    expect(amendPrescriptionMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Lý do bổ sung/i), {
      target: { value: 'Đổi liều theo kết quả xét nghiệm mới' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu bổ sung đơn (Addendum)' }));

    await waitFor(() => {
      expect(amendPrescriptionMock).toHaveBeenCalledTimes(1);
    });
  });

  it('clears allergy warning and overrideReason when adding or removing medication rows', async () => {
    fetchDetailMock.mockResolvedValue({ ok: true, data: multiPatientAppt });
    createPrescriptionsMock.mockResolvedValue({
      ok: false,
      isAllergyWarning: true,
      errorCode: 'ALLERGY_WARNING',
      error: 'CẢNH BÁO DỊ ỨNG THUỐC: Penicillin',
      allergyDetails: [
        {
          medicineName: 'Amoxicillin 500mg',
          matchedAllergy: 'penicillin',
          allergyGroup: 'Penicillin',
          patientIndex: 1,
          patientId: 2,
          patientName: 'Bé Minh',
          message: '[Bé Minh] Thuốc Amoxicillin 500mg có nguy cơ dị ứng Penicillin.',
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={['/doctor/appointment/77/prescription']}>
        <Routes>
          <Route path="/doctor/appointment/:id/prescription" element={<AddPrescription />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Tiền sử dị ứng đã ghi nhận/i)).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Lưu đơn thuốc' })).not.toBeDisabled();
    });
    fireEvent.change(screen.getByPlaceholderText('Nhập tên biệt dược/thuốc'), {
      target: { value: 'Amoxicillin 500mg' },
    });
    fireEvent.change(screen.getByPlaceholderText('Số lượng'), { target: { value: '500' } });
    fireEvent.change(screen.getByPlaceholderText('Số ngày/tuần'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu đơn thuốc' }));

    const reasonInput = await screen.findByLabelText(/Lý do lâm sàng bắt buộc/i);
    fireEvent.change(reasonInput, { target: { value: 'Lý do tạm thời' } });

    fireEvent.click(screen.getByRole('button', { name: '+ Thêm thuốc' }));
    await waitFor(() => {
      expect(screen.queryByText(/CẢNH BÁO NGUY CƠ DỊ ỨNG THUỐC/i)).not.toBeInTheDocument();
    });

    const medInputs = screen.getAllByPlaceholderText('Nhập tên biệt dược/thuốc');
    const qtyInputs = screen.getAllByPlaceholderText('Số lượng');
    const durInputs = screen.getAllByPlaceholderText('Số ngày/tuần');
    fireEvent.change(medInputs[1], { target: { value: 'Paracetamol 500mg' } });
    fireEvent.change(qtyInputs[1], { target: { value: '500' } });
    fireEvent.change(durInputs[1], { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu đơn thuốc' }));

    expect(await screen.findByText(/CẢNH BÁO NGUY CƠ DỊ ỨNG THUỐC/i)).toBeInTheDocument();
    const removeButtons = screen.getAllByRole('button', { name: '×' });
    fireEvent.click(removeButtons[0]);
    await waitFor(() => {
      expect(screen.queryByText(/CẢNH BÁO NGUY CƠ DỊ ỨNG THUỐC/i)).not.toBeInTheDocument();
    });
  });

  it('in ?edit=true mode, switching from BN #1 (has Rx) to BN #2 (no Rx) clears rows and calls createPrescriptions', async () => {
    fetchDetailMock.mockResolvedValue({ ok: true, data: multiPatientAppt });
    getPrescriptionsByAppointmentMock.mockImplementation((_apptId: number, opts?: { patientIndex?: number }) => {
      if ((opts?.patientIndex ?? 0) === 0) {
        return Promise.resolve({
          ok: true,
          data: [
            {
              id: 11,
              medicineName: 'Paracetamol 500mg',
              dosage: '500 mg',
              duration: '3 ngày',
              version: 1,
            },
          ],
        });
      }
      return Promise.resolve({ ok: true, data: [] });
    });
    createPrescriptionsMock.mockResolvedValue({ ok: true, data: [] });

    render(
      <MemoryRouter initialEntries={['/doctor/appointment/77/prescription?edit=true']}>
        <Routes>
          <Route path="/doctor/appointment/:id/prescription" element={<AddPrescription />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByDisplayValue('Paracetamol 500mg')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cập nhật đơn thuốc' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lịch sử phiên bản' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /#2\. Bé Minh/i }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Lưu đơn thuốc' })).not.toBeDisabled();
    });
    expect(screen.queryByDisplayValue('Paracetamol 500mg')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Lịch sử phiên bản' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'In / Tải PDF (TT 52)' })).not.toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Nhập tên biệt dược/thuốc'), {
      target: { value: 'Vitamin C 500mg' },
    });
    fireEvent.change(screen.getByPlaceholderText('Số lượng'), { target: { value: '500' } });
    fireEvent.change(screen.getByPlaceholderText('Số ngày/tuần'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu đơn thuốc' }));

    await waitFor(() => {
      expect(createPrescriptionsMock).toHaveBeenCalledTimes(1);
    });
    expect(updatePrescriptionsMock).not.toHaveBeenCalled();
    expect(createPrescriptionsMock).toHaveBeenCalledWith(
      77,
      [
        expect.objectContaining({
          medicineName: 'Vitamin C 500mg',
        }),
      ],
      false,
      undefined,
      { patientIndex: 1, patientProfileId: 2 }
    );
  });
});
