import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scanCheckinQrToken } from '../../api/checkinQr';
import RecepCheckinScanner from './RecepCheckinScanner';

vi.mock('../../api/checkinQr', () => ({
  scanCheckinQrToken: vi.fn(),
}));

const mockedScan = vi.mocked(scanCheckinQrToken);

describe('RecepCheckinScanner component', () => {
  beforeEach(() => {
    mockedScan.mockReset();
  });

  it('ignores empty Enter submissions and rejects strings longer than 512 characters', async () => {
    render(<RecepCheckinScanner />);

    const input = screen.getByLabelText('Ô quét mã QR check-in');
    fireEvent.submit(input.closest('form')!);
    expect(mockedScan).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'a'.repeat(513) } });
    fireEvent.submit(input.closest('form')!);
    expect(mockedScan).not.toHaveBeenCalled();
    expect(
      await screen.findByText('Chuỗi quét QR vượt quá độ dài tối đa 512 ký tự.'),
    ).toBeInTheDocument();
    expect(input).toHaveValue('');
  });

  it('trims valid token, displays k/n progress, clears input, and keeps focus', async () => {
    const onScanSuccess = vi.fn();
    mockedScan.mockResolvedValueOnce({
      ok: true,
      data: {
        alreadyCheckedIn: false,
        message: 'Check-in thành công',
        patientIndex: 0,
        patientName: 'Trần Minh C',
        checkedInAt: '2026-12-20T01:05:00.000Z',
        checkInMethod: 'QR',
        checkedInCount: 1,
        totalPatients: 2,
        slotStartTime: '08:00:00',
        slotEndTime: '08:20:00',
        doctorName: 'BS. Lê D',
        specialtyName: 'Tim mạch',
        appointment: {
          id: 99,
          appointmentNo: 'OFF00099',
          appointmentDate: '2026-12-20',
          appointmentTime: '08:00',
          status: 'CHECK_IN',
        },
      },
    });

    render(<RecepCheckinScanner onScanSuccess={onScanSuccess} />);
    const input = screen.getByLabelText('Ô quét mã QR check-in');
    fireEvent.change(input, { target: { value: '  v1.payload.sig  ' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => {
      expect(mockedScan).toHaveBeenCalledWith('v1.payload.sig');
      expect(onScanSuccess).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText('Trần Minh C')).toBeInTheDocument();
    expect(screen.getAllByText('1/2 người đã check-in').length).toBeGreaterThanOrEqual(1);
    expect(input).toHaveValue('');

    await waitFor(() => {
      expect(input).toHaveFocus();
    });
  });

  it('shows info alert when backend returns alreadyCheckedIn', async () => {
    mockedScan.mockResolvedValueOnce({
      ok: true,
      data: {
        alreadyCheckedIn: true,
        message: 'Người khám đã check-in trước đó',
        patientIndex: 0,
        patientName: 'Trần Minh C',
        checkedInAt: '2026-12-20T01:05:00.000Z',
        checkInMethod: 'QR',
        checkedInCount: 2,
        totalPatients: 2,
        slotStartTime: '08:00:00',
        slotEndTime: '08:20:00',
        doctorName: 'BS. Lê D',
        specialtyName: 'Tim mạch',
        appointment: {
          id: 99,
          appointmentNo: 'OFF00099',
          appointmentDate: '2026-12-20',
          appointmentTime: '08:00',
          status: 'CHECK_IN',
        },
      },
    });

    render(<RecepCheckinScanner />);
    const input = screen.getByLabelText('Ô quét mã QR check-in');
    fireEvent.change(input, { target: { value: 'v1.already.checked' } });
    fireEvent.submit(input.closest('form')!);

    expect(await screen.findByText('Người khám đã check-in trước đó')).toBeInTheDocument();
    expect(screen.getAllByText('2/2 người đã check-in').length).toBeGreaterThanOrEqual(1);
  });
});
