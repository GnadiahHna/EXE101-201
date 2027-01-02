import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import PrescriptionPrintModal from './PrescriptionPrintModal';

const getPrescriptionPrintDataMock = vi.fn();
const downloadPrescriptionPdfMock = vi.fn();

vi.mock('../../api/emr', () => ({
  getPrescriptionPrintData: (...args: unknown[]) => getPrescriptionPrintDataMock(...args),
  downloadPrescriptionPdf: (...args: unknown[]) => downloadPrescriptionPdfMock(...args),
}));

const patient0Data = {
  appointmentId: 77,
  appointmentNo: 'OFF0077',
  appointmentDate: '2027-01-05',
  patientIndex: 0,
  version: 2,
  availableVersions: [2, 1],
  isAmendment: false,
  amendmentReason: null,
  prescribedAt: '2027-01-05T08:00:00Z',
  clinic: { name: 'Clinic Test', address: '123 Test', phone: '0123456789' },
  patient: { fullName: 'Nguyễn Văn A', gender: 'Male', dob: '1990-01-01', phoneNumber: '0901000111' },
  patients: [
    { patientIndex: 0, fullName: 'Nguyễn Văn A', relationship: 'SELF' },
    { patientIndex: 1, fullName: 'Bé Minh', relationship: 'CHILD' },
  ],
  doctor: { fullName: 'BS. Trần B', degree: 'BS.CKII', practiceLicenseNo: '00123/HCM' },
  emr: null,
  medicines: [
    {
      id: 1,
      medicineName: 'Amoxicillin 500mg',
      activeIngredient: 'Amoxicillin',
      strength: '500mg',
      dosageForm: 'Viên nang',
      dose: '1 viên',
      frequency: '3 lần/ngày',
      dosage: '500 mg',
      duration: '5 ngày',
      durationDays: 5,
      route: 'Uống',
      quantity: '15 viên',
      instructions: 'Uống sau ăn',
    },
  ],
};

describe('PrescriptionPrintModal stale data guard', () => {
  beforeEach(() => {
    getPrescriptionPrintDataMock.mockReset();
    downloadPrescriptionPdfMock.mockReset();
  });

  it('clears previous patient prescription and disables Print/PDF when switching to a patient whose fetch fails', async () => {
    getPrescriptionPrintDataMock.mockImplementation((_id: number, opts?: { patientIndex?: number }) => {
      if ((opts?.patientIndex ?? 0) === 0) {
        return Promise.resolve({ ok: true, data: patient0Data });
      }
      return Promise.resolve({ ok: false, error: 'Chưa có đơn thuốc cho người khám này.' });
    });

    render(
      <PrescriptionPrintModal
        show={true}
        onHide={() => {}}
        appointmentId={77}
        patientIndex={0}
      />
    );

    expect(await screen.findByText('Amoxicillin 500mg')).toBeInTheDocument();
    const printBtn = screen.getByRole('button', { name: 'In đơn thuốc (TT 52)' });
    const pdfBtn = screen.getByRole('button', { name: 'Tải PDF (.pdf)' });
    expect(printBtn).not.toBeDisabled();
    expect(pdfBtn).not.toBeDisabled();

    // Switch to patient 1 whose fetch fails
    const patientSelect = screen.getByLabelText('Chọn người khám');
    fireEvent.change(patientSelect, { target: { value: '1' } });

    expect(await screen.findByText('Chưa có đơn thuốc cho người khám này.')).toBeInTheDocument();
    expect(screen.queryByText('Amoxicillin 500mg')).not.toBeInTheDocument();
    expect(printBtn).toBeDisabled();
    expect(pdfBtn).toBeDisabled();

    // Switching back to patient 0 still works cleanly
    fireEvent.change(patientSelect, { target: { value: '0' } });
    await waitFor(() => {
      expect(screen.getByText('Amoxicillin 500mg')).toBeInTheDocument();
    });
    expect(printBtn).not.toBeDisabled();
    expect(pdfBtn).not.toBeDisabled();
  });

  it('isolates PDF downloadError so Print and Retry remain enabled, and ignores late download error after switching patient', async () => {
    let rejectOrResolveSlowDl!: (val: unknown) => void;
    getPrescriptionPrintDataMock.mockImplementation((_id: number, opts?: { patientIndex?: number }) => {
      if ((opts?.patientIndex ?? 0) === 0) {
        return Promise.resolve({ ok: true, data: patient0Data });
      }
      return Promise.resolve({
        ok: true,
        data: {
          ...patient0Data,
          patientIndex: 1,
          patient: { ...patient0Data.patient, fullName: 'Bé Minh' },
          medicines: [{ ...patient0Data.medicines[0], id: 2, medicineName: 'Hapacol 250mg' }],
        },
      });
    });

    downloadPrescriptionPdfMock
      .mockResolvedValueOnce({ ok: false, error: 'Lỗi mạng tải PDF tạm thời.' })
      .mockResolvedValueOnce({ ok: true })
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            rejectOrResolveSlowDl = r;
          })
      );

    render(
      <PrescriptionPrintModal
        show={true}
        onHide={() => {}}
        appointmentId={77}
        patientIndex={0}
      />
    );

    expect(await screen.findByText('Amoxicillin 500mg')).toBeInTheDocument();
    const printBtn = screen.getByRole('button', { name: 'In đơn thuốc (TT 52)' });
    const pdfBtn = screen.getByRole('button', { name: 'Tải PDF (.pdf)' });

    // First download fails -> shows error, keeps prescription & both buttons enabled
    fireEvent.click(pdfBtn);
    expect(await screen.findByText('Lỗi mạng tải PDF tạm thời.')).toBeInTheDocument();
    expect(screen.getByText('Amoxicillin 500mg')).toBeInTheDocument();
    expect(printBtn).not.toBeDisabled();
    expect(pdfBtn).not.toBeDisabled();

    // Retry succeeds -> clears downloadError
    fireEvent.click(pdfBtn);
    await waitFor(() => {
      expect(downloadPrescriptionPdfMock).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('Lỗi mạng tải PDF tạm thời.')).not.toBeInTheDocument();
    });

    // Start a slow download on patient 0, switch to patient 1, resolve patient 0 with failure -> ignored
    fireEvent.click(pdfBtn);
    const patientSelect = screen.getByLabelText('Chọn người khám');
    fireEvent.change(patientSelect, { target: { value: '1' } });
    expect(await screen.findByText('Hapacol 250mg')).toBeInTheDocument();

    await act(async () => {
      rejectOrResolveSlowDl({ ok: false, error: 'Lỗi tải PDF cũ của bệnh nhân 0.' });
    });
    expect(screen.queryByText('Lỗi tải PDF cũ của bệnh nhân 0.')).not.toBeInTheDocument();
    expect(screen.getByText('Hapacol 250mg')).toBeInTheDocument();
  });
});
