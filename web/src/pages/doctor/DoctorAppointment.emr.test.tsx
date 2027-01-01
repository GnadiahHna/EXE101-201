import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { Appointment } from '../../api/appointment';
import DoctorAppointment from './DoctorAppointment';

const fetchMyShiftsMock = vi.fn();
const fetchByShiftsMock = vi.fn();
const getPrescriptionsByAppointmentMock = vi.fn();
const getEmrByAppointmentMock = vi.fn();
const saveEmrRecordMock = vi.fn();

vi.mock('../../api/shift', () => ({
  fetchMyShifts: (...args: unknown[]) => fetchMyShiftsMock(...args),
  fetchShiftsByDoctorAndDate: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../api/appointment', async () => {
  const actual = await vi.importActual<typeof import('../../api/appointment')>('../../api/appointment');
  return {
    ...actual,
    fetchByShifts: (...args: unknown[]) => fetchByShiftsMock(...args),
    fetchDetail: vi.fn().mockResolvedValue({ ok: false, error: 'none' }),
    startAppointment: vi.fn(),
    completeAppointment: vi.fn(),
    cancelAppointment: vi.fn(),
    rescheduleAppointment: vi.fn(),
  };
});

vi.mock('../../api/prescription', () => ({
  getPrescriptionsByAppointment: (...args: unknown[]) => getPrescriptionsByAppointmentMock(...args),
}));

vi.mock('../../api/emr', () => ({
  getEmrByAppointment: (...args: unknown[]) => getEmrByAppointmentMock(...args),
  saveEmrRecord: (...args: unknown[]) => saveEmrRecordMock(...args),
  addEmrAddendum: vi.fn(),
  searchIcd10: vi.fn().mockResolvedValue({ ok: true, data: [] }),
  getPrescriptionPrintData: vi.fn().mockResolvedValue({ ok: false, error: 'none' }),
  downloadPrescriptionPdf: vi.fn().mockResolvedValue({ ok: true }),
}));

const apptA: Appointment = {
  id: 901,
  appointmentNo: 'OFF0901',
  appointmentDate: '2027-01-05',
  appointmentTime: '08:00',
  status: 'IN_PROGRESS',
  patientName: 'Bệnh nhân A',
  patients: [
    { id: 1, fullName: 'Bệnh nhân A', relationship: 'SELF' },
    { id: 2, fullName: 'Con của A', relationship: 'CHILD' },
  ],
};

const apptB: Appointment = {
  id: 902,
  appointmentNo: 'OFF0902',
  appointmentDate: '2027-01-05',
  appointmentTime: '09:00',
  status: 'IN_PROGRESS',
  patientName: 'Bệnh nhân B',
  patients: [{ id: 3, fullName: 'Bệnh nhân B', relationship: 'SELF' }],
};

describe('DoctorAppointment EMR guards & EmrRecordModal tab drafts', () => {
  beforeEach(() => {
    fetchMyShiftsMock.mockReset();
    fetchByShiftsMock.mockReset();
    getPrescriptionsByAppointmentMock.mockReset();
    getEmrByAppointmentMock.mockReset();
    saveEmrRecordMock.mockReset();

    fetchMyShiftsMock.mockResolvedValue([{ id: 10, date: '2027-01-05', shift: 'MORNING' }]);
    fetchByShiftsMock.mockResolvedValue({ ok: true, data: [apptA, apptB] });
    getPrescriptionsByAppointmentMock.mockResolvedValue({ ok: true, data: [] });
  });

  it('guards EMR state across appointment switches, handles retry on error, preserves tab drafts, and ignores late onSaved from A', async () => {
    let resolveSaveA!: (val: unknown) => void;
    saveEmrRecordMock.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveSaveA = r;
        })
    );

    getEmrByAppointmentMock.mockImplementation((id: number) => {
      if (id === 901) {
        return Promise.resolve({
          ok: true,
          data: [
            {
              id: 1,
              appointmentId: 901,
              patientId: 1,
              patientIndex: 0,
              patientName: 'Bệnh nhân A',
              doctorId: 5,
              diagnosis: 'Chẩn đoán riêng của A',
              secondaryDiagnoses: [],
              vitals: {},
              noPrescriptionNeeded: false,
              labAttachments: [],
              addenda: [],
              version: 1,
            },
          ],
        });
      }
      // First load for B fails; retry succeeds
      return Promise.resolve({ ok: false, error: 'Không tải được EMR của B' });
    });

    render(
      <MemoryRouter>
        <DoctorAppointment />
      </MemoryRouter>
    );

    expect(await screen.findByText('Bệnh nhân A')).toBeInTheDocument();
    const viewBtns = screen.getAllByRole('button', { name: 'View' });

    // Open A and edit draft across patient tabs
    fireEvent.click(viewBtns[0]);
    expect(await screen.findByText(/Chẩn đoán riêng của A/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Sửa bệnh án (EMR)' }));
    const diagInput = await screen.findByPlaceholderText('Nhập chẩn đoán chính...');
    fireEvent.change(diagInput, { target: { value: 'Bản nháp A đang sửa' } });

    // Switch to tab 2 and back -> draft must be preserved and dirty marker `*` shown
    fireEvent.click(screen.getByRole('tab', { name: /#2\. Con của A/i }));
    expect(await screen.findByRole('tab', { name: /#1\. Bệnh nhân A \*/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /#1\. Bệnh nhân A \*/i }));
    expect(await screen.findByDisplayValue('Bản nháp A đang sửa')).toBeInTheDocument();

    // Start saving EMR A (leave in-flight), close both modals, open B
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hồ sơ bệnh án' }));
    const closeIconBtns = screen.getAllByLabelText('Close');
    fireEvent.click(closeIconBtns[closeIconBtns.length - 1]);
    await waitFor(() => {
      expect(screen.queryByPlaceholderText('Nhập chẩn đoán chính...')).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    await waitFor(() => {
      expect(screen.queryByText(/Chi tiết lịch hẹn #OFF0901/)).not.toBeInTheDocument();
    });

    // Open B -> error initially disables EMR open buttons and MUST NOT show A's diagnosis
    fireEvent.click(viewBtns[1]);
    expect(await screen.findByText('Không tải được EMR của B')).toBeInTheDocument();
    expect(screen.queryByText(/Chẩn đoán riêng của A/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ghi bệnh án (EMR)' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Bệnh án (EMR)' })).toBeDisabled();

    // Retry B -> succeeds with B's EMR
    getEmrByAppointmentMock.mockResolvedValueOnce({
      ok: true,
      data: [
        {
          id: 2,
          appointmentId: 902,
          patientId: 3,
          patientIndex: 0,
          patientName: 'Bệnh nhân B',
          doctorId: 5,
          diagnosis: 'Chẩn đoán riêng của B',
          secondaryDiagnoses: [],
          vitals: {},
          noPrescriptionNeeded: false,
          labAttachments: [],
          addenda: [],
          version: 1,
        },
      ],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText(/Chẩn đoán riêng của B/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sửa bệnh án (EMR)' })).not.toBeDisabled();

    // Resolve late save from A -> MUST NOT overwrite B's EMR
    resolveSaveA({
      ok: true,
      data: {
        id: 1,
        appointmentId: 901,
        patientId: 1,
        patientIndex: 0,
        patientName: 'Bệnh nhân A',
        doctorId: 5,
        diagnosis: 'Bản nháp A đang sửa',
        secondaryDiagnoses: [],
        vitals: {},
        noPrescriptionNeeded: false,
        labAttachments: [],
        addenda: [],
        version: 2,
      },
    });
    await waitFor(() => {
      expect(screen.getByText(/Chẩn đoán riêng của B/)).toBeInTheDocument();
      expect(screen.queryByText(/Bản nháp A đang sửa/)).not.toBeInTheDocument();
    });
  });
});
