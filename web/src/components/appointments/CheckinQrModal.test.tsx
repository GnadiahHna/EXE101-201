import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Appointment } from '../../api/appointment';
import { fetchPatientCheckinToken } from '../../api/checkinQr';
import CheckinQrModal from './CheckinQrModal';

vi.mock('../../api/checkinQr', () => ({
  fetchPatientCheckinToken: vi.fn(),
}));

const mockedFetch = vi.mocked(fetchPatientCheckinToken);

const sampleAppointment: Appointment = {
  id: 42,
  appointmentNo: 'OFF00042',
  appointmentDate: '2026-12-20',
  appointmentTime: '08:00',
  status: 'CONFIRMED',
  doctorName: 'BS. Nguyễn Văn A',
  specialtyName: 'Nội tổng quát',
};

const makeSyntheticQrToken = (tag: string): string =>
  ['v1', btoa(JSON.stringify({ a: '1', p: 0, e: 1900000000 })), tag].join('.');

describe('CheckinQrModal component', () => {
  beforeEach(() => {
    mockedFetch.mockReset();
  });

  it('renders a local SVG QR code without external api.qrserver.com and shows countdown', async () => {
    mockedFetch.mockResolvedValueOnce({
      ok: true,
      data: {
        token: makeSyntheticQrToken('sig'),
        expiresAt: new Date(Date.now() + 900_000).toISOString(),
        expiresInSeconds: 900,
        patientName: 'Nguyễn Văn B',
        patientIndex: 0,
        appointmentId: 42,
        appointmentNo: 'OFF00042',
      },
    });

    const { container } = render(
      <CheckinQrModal
        show
        onHide={vi.fn()}
        appointment={sampleAppointment}
        patientIndex={0}
        patientName="Nguyễn Văn B"
        slotLabel="08:00 - 08:20"
      />,
    );

    const qrImg = await screen.findByRole('img', { name: 'Mã QR check-in cho Nguyễn Văn B' });
    expect(qrImg.tagName.toLowerCase()).toBe('svg');
    expect(container.innerHTML).not.toContain('qrserver.com');
    expect(screen.getByText(/Mã có hiệu lực trong:/)).toBeInTheDocument();
  });

  it('calls onAlreadyCheckedIn once without refetch loop when API returns ALREADY_CHECKED_IN', async () => {
    const onAlreadyCheckedIn = vi.fn();
    mockedFetch.mockResolvedValueOnce({
      ok: false,
      code: 'ALREADY_CHECKED_IN',
      error: 'Người khám đã check-in.',
    });

    const { rerender } = render(
      <CheckinQrModal
        show
        onHide={vi.fn()}
        appointment={sampleAppointment}
        patientIndex={0}
        patientName="Nguyễn Văn B"
        slotLabel="08:00 - 08:20"
        onAlreadyCheckedIn={onAlreadyCheckedIn}
      />,
    );

    await waitFor(() => {
      expect(onAlreadyCheckedIn).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText(/Đã hoàn tất check-in/)).toBeInTheDocument();

    // Parent re-renders with a new inline callback reference: must NOT re-fetch
    rerender(
      <CheckinQrModal
        show
        onHide={vi.fn()}
        appointment={sampleAppointment}
        patientIndex={0}
        patientName="Nguyễn Văn B"
        slotLabel="08:00 - 08:20"
        onAlreadyCheckedIn={() => {
          onAlreadyCheckedIn();
        }}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  it('ignores stale in-flight token response after modal closes', async () => {
    let resolveDeferred!: (value: {
      ok: true;
      data: {
        token: string;
        expiresAt: string;
        expiresInSeconds: number;
        patientName: string;
        patientIndex: number;
        appointmentId: number;
        appointmentNo: string;
      };
    }) => void;

    mockedFetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDeferred = resolve;
        }),
    );

    const { rerender } = render(
      <CheckinQrModal
        show
        onHide={vi.fn()}
        appointment={sampleAppointment}
        patientIndex={0}
        patientName="Nguyễn Văn B"
        slotLabel="08:00 - 08:20"
      />,
    );

    await waitFor(() => {
      expect(mockedFetch).toHaveBeenCalledTimes(1);
    });

    rerender(
      <CheckinQrModal
        show={false}
        onHide={vi.fn()}
        appointment={sampleAppointment}
        patientIndex={0}
        patientName="Nguyễn Văn B"
        slotLabel="08:00 - 08:20"
      />,
    );

    await act(async () => {
      resolveDeferred({
        ok: true,
        data: {
          token: makeSyntheticQrToken('stale'),
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          expiresInSeconds: 900,
          patientName: 'Nguyễn Văn B',
          patientIndex: 0,
          appointmentId: 42,
          appointmentNo: 'OFF00042',
        },
      });
      await Promise.resolve();
    });

    expect(screen.queryByRole('img', { name: /Mã QR check-in/ })).not.toBeInTheDocument();
  });
});
