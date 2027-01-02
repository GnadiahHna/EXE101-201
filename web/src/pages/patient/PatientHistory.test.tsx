import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Appointment } from '../../api/appointment';
import PatientHistory from './PatientHistory';

const fetchMyHistoryAppointmentsMock = vi.fn();
const getPrescriptionsByAppointmentMock = vi.fn();
const getEmrByAppointmentMock = vi.fn();

vi.mock('../../api/appointment', () => ({
  fetchMyHistoryAppointments: (...args: unknown[]) => fetchMyHistoryAppointmentsMock(...args),
}));

vi.mock('../../api/prescription', () => ({
  getPrescriptionsByAppointment: (...args: unknown[]) => getPrescriptionsByAppointmentMock(...args),
}));

vi.mock('../../api/emr', () => ({
  getEmrByAppointment: (...args: unknown[]) => getEmrByAppointmentMock(...args),
  getPrescriptionPrintData: vi.fn().mockResolvedValue({ ok: false, error: 'none' }),
  downloadPrescriptionPdf: vi.fn().mockResolvedValue({ ok: true }),
}));

const apptA: Appointment = {
  id: 101,
  appointmentNo: 'OFF0101',
  appointmentDate: '2027-01-01',
  appointmentTime: '08:00',
  status: 'COMPLETED',
  doctorName: 'BS. A',
  specialtyName: 'Nội tổng quát',
  reason: 'Khám A',
  patients: [
    { id: 1, fullName: 'Nguyễn Văn A', relationship: 'SELF' },
    { id: 2, fullName: 'Bé Minh', relationship: 'CHILD' },
  ],
};

const apptB: Appointment = {
  id: 202,
  appointmentNo: 'OFF0202',
  appointmentDate: '2027-01-02',
  appointmentTime: '09:00',
  status: 'COMPLETED',
  doctorName: 'BS. B',
  specialtyName: 'Nhi khoa',
  reason: 'Khám B',
  patients: [{ id: 1, fullName: 'Nguyễn Văn A', relationship: 'SELF' }],
};

describe('PatientHistory EMR error/retry, multi-patient label, and stale response guard', () => {
  beforeEach(() => {
    fetchMyHistoryAppointmentsMock.mockReset();
    getPrescriptionsByAppointmentMock.mockReset();
    getEmrByAppointmentMock.mockReset();
  });

  it('shows separate emrError with Retry while keeping prescriptions visible, and labels single EMR on multi-patient appointment', async () => {
    fetchMyHistoryAppointmentsMock.mockResolvedValue({ ok: true, data: [apptA] });
    getPrescriptionsByAppointmentMock.mockResolvedValue({
      ok: true,
      data: [
        {
          id: 1,
          medicineName: 'Paracetamol 500mg',
          dosage: '500 mg',
          duration: '3 ngày',
          version: 1,
        },
      ],
    });
    getEmrByAppointmentMock
      .mockResolvedValueOnce({ ok: false, error: 'Lỗi tải hồ sơ EMR tạm thời.' })
      .mockResolvedValueOnce({
        ok: true,
        data: [
          {
            id: 55,
            appointmentId: 101,
            patientId: 1,
            patientIndex: 1,
            patientName: 'Bé Minh',
            doctorId: 10,
            diagnosis: 'Viêm họng cấp',
            icd10Code: 'J02.9',
            secondaryDiagnoses: [],
            vitals: {},
            noPrescriptionNeeded: false,
            labAttachments: [],
            addenda: [],
            version: 1,
          },
        ],
      });

    render(<PatientHistory />);
    expect(await screen.findByText('Khám A')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Xem chi tiết' }));

    expect(await screen.findByText('Paracetamol 500mg')).toBeInTheDocument();
    expect(await screen.findByText('Lỗi tải hồ sơ EMR tạm thời.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('#2. Bé Minh')).toBeInTheDocument();
    expect(screen.getByText(/Viêm họng cấp/)).toBeInTheDocument();
  });

  it('ignores stale openDetail response for A arriving after closing via Esc and opening B', async () => {
    fetchMyHistoryAppointmentsMock.mockResolvedValue({ ok: true, data: [apptA, apptB] });

    let resolveRxA!: (val: unknown) => void;
    let resolveEmrA!: (val: unknown) => void;

    getPrescriptionsByAppointmentMock.mockImplementation((id: number) => {
      if (id === 101) {
        return new Promise((r) => {
          resolveRxA = r;
        });
      }
      return Promise.resolve({
        ok: true,
        data: [{ id: 2, medicineName: 'Thuốc B', dosage: '10 mg', duration: '2 ngày', version: 1 }],
      });
    });

    getEmrByAppointmentMock.mockImplementation((id: number) => {
      if (id === 101) {
        return new Promise((r) => {
          resolveEmrA = r;
        });
      }
      return Promise.resolve({
        ok: true,
        data: [
          {
            id: 66,
            appointmentId: 202,
            patientId: 1,
            patientIndex: 0,
            doctorId: 10,
            diagnosis: 'Chẩn đoán B',
            secondaryDiagnoses: [],
            vitals: {},
            noPrescriptionNeeded: false,
            labAttachments: [],
            addenda: [],
            version: 1,
          },
        ],
      });
    });

    render(<PatientHistory />);
    expect(await screen.findByText('Khám A')).toBeInTheDocument();

    const detailBtns = screen.getAllByRole('button', { name: 'Xem chi tiết' });
    fireEvent.click(detailBtns[0]);
    // Close modal while A is still loading via Escape key
    fireEvent.keyDown(document.querySelector('.modal') as Element, { key: 'Escape', code: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByText(/Chi tiết lịch hẹn #OFF0101/)).not.toBeInTheDocument();
    });

    fireEvent.click(detailBtns[1]);
    expect(await screen.findByText('Thuốc B')).toBeInTheDocument();
    expect(await screen.findByText(/Chẩn đoán B/)).toBeInTheDocument();

    // Now resolve stale A responses -> must be completely ignored
    await act(async () => {
      resolveRxA({
        ok: true,
        data: [{ id: 1, medicineName: 'Thuốc A Cũ', dosage: '500 mg', duration: '5 ngày', version: 1 }],
      });
      resolveEmrA({
        ok: true,
        data: [
          {
            id: 55,
            appointmentId: 101,
            patientId: 1,
            patientIndex: 0,
            doctorId: 10,
            diagnosis: 'Chẩn đoán A Cũ',
            secondaryDiagnoses: [],
            vitals: {},
            noPrescriptionNeeded: false,
            labAttachments: [],
            addenda: [],
            version: 1,
          },
        ],
      });
    });

    await waitFor(() => {
      expect(screen.getByText('Thuốc B')).toBeInTheDocument();
      expect(screen.getByText(/Chẩn đoán B/)).toBeInTheDocument();
      expect(screen.queryByText('Thuốc A Cũ')).not.toBeInTheDocument();
      expect(screen.queryByText(/Chẩn đoán A Cũ/)).not.toBeInTheDocument();
    });
  });
});
