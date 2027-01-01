import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Appointment } from '../../api/appointment';

const fetchDetailMock = vi.fn();
const createPrescriptionsMock = vi.fn();
const updatePrescriptionsMock = vi.fn();
const getPrescriptionsByAppointmentMock = vi.fn();

vi.mock('../../api/appointment', () => ({
  fetchDetail: (...args: unknown[]) => fetchDetailMock(...args),
}));

vi.mock('../../api/prescription', () => ({
  createPrescriptions: (...args: unknown[]) => createPrescriptionsMock(...args),
  updatePrescriptions: (...args: unknown[]) => updatePrescriptionsMock(...args),
  getPrescriptionsByAppointment: (...args: unknown[]) => getPrescriptionsByAppointmentMock(...args),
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

describe('AddPrescription allergy safety banner and overrideReason', () => {
  beforeEach(() => {
    fetchDetailMock.mockReset();
    createPrescriptionsMock.mockReset();
    updatePrescriptionsMock.mockReset();
    getPrescriptionsByAppointmentMock.mockReset();
  });

  it('shows per-patient allergy banner upfront and requires clinical reason before override', async () => {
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
      <MemoryRouter initialEntries={['/doctor/appointment/77/prescription']}>
        <Routes>
          <Route path="/doctor/appointment/:id/prescription" element={<AddPrescription />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/Tiền sử dị ứng đã ghi nhận/i)).toBeInTheDocument();
    expect(screen.getByText(/Bé Minh \(Con\):/i)).toBeInTheDocument();
    expect(screen.getByText('Penicillin')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Nhập tên biệt dược/thuốc'), {
      target: { value: 'Amoxicillin 500mg' },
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

    // Override with empty/short reason is blocked client-side before hitting API
    const overrideBtn = screen.getByRole('button', { name: /Xác nhận ghi đè/i });
    fireEvent.click(overrideBtn);
    expect(await screen.findByText(/tối thiểu 5 ký tự/i)).toBeInTheDocument();
    expect(createPrescriptionsMock).toHaveBeenCalledTimes(1);

    const reasonInput = screen.getByLabelText(/Lý do lâm sàng bắt buộc/i);
    fireEvent.change(reasonInput, { target: { value: 'ok' } });
    fireEvent.click(overrideBtn);
    expect(createPrescriptionsMock).toHaveBeenCalledTimes(1);

    // Valid clinical reason submits override with reason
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
        },
      ],
      true,
      'Bệnh nhân đã test nội bì âm tính, bác sĩ theo dõi trực tiếp'
    );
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

    expect(await screen.findByPlaceholderText('Nhập tên biệt dược/thuốc')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('Nhập tên biệt dược/thuốc'), {
      target: { value: 'Amoxicillin 500mg' },
    });
    fireEvent.change(screen.getByPlaceholderText('Số lượng'), { target: { value: '500' } });
    fireEvent.change(screen.getByPlaceholderText('Số ngày/tuần'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu đơn thuốc' }));

    const reasonInput = await screen.findByLabelText(/Lý do lâm sàng bắt buộc/i);
    fireEvent.change(reasonInput, { target: { value: 'Lý do tạm thời' } });

    // Adding a row MUST clear stale warning & overrideReason
    fireEvent.click(screen.getByRole('button', { name: '+ Thêm thuốc' }));
    await waitFor(() => {
      expect(screen.queryByText(/CẢNH BÁO NGUY CƠ DỊ ỨNG THUỐC/i)).not.toBeInTheDocument();
    });

    // Re-trigger warning with 2 rows present, then remove a row -> MUST also clear warning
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
});
