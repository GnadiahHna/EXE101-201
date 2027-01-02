import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import DoctorPatients from './DoctorPatients';

const fetchDoctorPatientsMock = vi.fn();
const fetchDoctorPatientHistoryMock = vi.fn();
const getPrescriptionPrintDataMock = vi.fn();

vi.mock('../../api/emr', () => ({
  fetchDoctorPatients: (...args: unknown[]) => fetchDoctorPatientsMock(...args),
  fetchDoctorPatientHistory: (...args: unknown[]) => fetchDoctorPatientHistoryMock(...args),
  getPrescriptionPrintData: (...args: unknown[]) => getPrescriptionPrintDataMock(...args),
  downloadPrescriptionPdf: vi.fn().mockResolvedValue({ ok: true }),
}));

describe('DoctorPatients page', () => {
  beforeEach(() => {
    fetchDoctorPatientsMock.mockReset();
    fetchDoctorPatientHistoryMock.mockReset();
    getPrescriptionPrintDataMock.mockReset();
  });

  it('renders doctor patients with allergies/ICD-10 and opens visit history timeline', async () => {
    fetchDoctorPatientsMock.mockResolvedValue({
      ok: true,
      data: [
        {
          patientKey: 'profile:10',
          patientProfileId: 10,
          fullName: 'Bé Lê Minh',
          gender: 'Male',
          dob: '2020-08-20',
          phoneNumber: '0901000200',
          allergies: ['Penicillin'],
          medicalHistory: ['Hen phế quản'],
          visitCount: 2,
          completedCount: 1,
          latestVisitDate: '2027-01-01',
          latestDiagnosis: 'Viêm họng cấp',
          latestIcd10Code: 'J02.9',
        },
      ],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });

    fetchDoctorPatientHistoryMock.mockResolvedValue({
      ok: true,
      data: {
        patient: {
          patientKey: 'profile:10',
          fullName: 'Bé Lê Minh',
          phoneNumber: '0901000200',
          allergies: ['Penicillin'],
          medicalHistory: ['Hen phế quản'],
          visitCount: 2,
        },
        visits: [
          {
            appointmentId: 501,
            appointmentNo: 'OFF0501',
            appointmentDate: '2027-01-01',
            appointmentTime: '09:00',
            status: 'COMPLETED',
            specialtyName: 'Nhi khoa',
            patientIndex: 1,
            medicalRecord: {
              id: 1,
              appointmentId: 501,
              patientId: 2,
              patientIndex: 1,
              doctorId: 1,
              diagnosis: 'Viêm họng cấp',
              icd10Code: 'J02.9',
              clinicalExamNotes: 'Họng đỏ nhẹ',
              internalNotes: 'Lưu ý tái khám sau 5 ngày',
              treatmentPlan: 'Hạ sốt và theo dõi',
              secondaryDiagnoses: [],
              vitals: {},
              noPrescriptionNeeded: false,
              labAttachments: [],
              addenda: [],
              version: 1,
            },
            prescriptions: [
              {
                id: 99,
                medicineName: 'Hapacol 250mg',
                strength: '250mg',
                dose: '1 gói',
                frequency: '3 lần/ngày',
                duration: '3 ngày',
                version: 2,
              },
            ],
            prescriptionVersionCount: 2,
          },
        ],
      },
    });

    render(<DoctorPatients />);

    expect(await screen.findByText('Bé Lê Minh')).toBeInTheDocument();
    expect(screen.getByText('J02.9')).toBeInTheDocument();
    expect(screen.getByText(/Penicillin/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Xem lịch sử' }));

    await waitFor(() => {
      expect(fetchDoctorPatientHistoryMock).toHaveBeenCalledWith('profile:10');
    });
    expect(await screen.findByText(/#OFF0501/)).toBeInTheDocument();
    expect(screen.getByText(/Hapacol 250mg/)).toBeInTheDocument();
    expect(screen.getByText(/2 phiên bản/)).toBeInTheDocument();
    expect(screen.getByText(/Lưu ý tái khám sau 5 ngày/)).toBeInTheDocument();
  });

  it('ignores stale openPatientHistory and stale search responses', async () => {
    let resolveListA!: (val: unknown) => void;
    let resolveListB!: (val: unknown) => void;
    let listCall = 0;

    fetchDoctorPatientsMock.mockImplementation(() => {
      listCall += 1;
      if (listCall === 1) {
        return Promise.resolve({
          ok: true,
          data: [
            {
              patientKey: 'profile:1',
              patientProfileId: 1,
              fullName: 'Bệnh nhân A',
              allergies: [],
              medicalHistory: [],
              visitCount: 1,
              completedCount: 1,
            },
            {
              patientKey: 'profile:2',
              patientProfileId: 2,
              fullName: 'Bệnh nhân B',
              allergies: [],
              medicalHistory: [],
              visitCount: 1,
              completedCount: 1,
            },
          ],
          pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
        });
      }
      if (listCall === 2) {
        return new Promise((r) => {
          resolveListA = r;
        });
      }
      return new Promise((r) => {
        resolveListB = r;
      });
    });

    let resolveHistA!: (val: unknown) => void;
    let resolveHistB!: (val: unknown) => void;
    fetchDoctorPatientHistoryMock.mockImplementation((key: string) => {
      if (key === 'profile:1') {
        return new Promise((r) => {
          resolveHistA = r;
        });
      }
      return new Promise((r) => {
        resolveHistB = r;
      });
    });

    render(<DoctorPatients />);
    expect(await screen.findByText('Bệnh nhân A')).toBeInTheDocument();

    // Open A history (stays pending), close modal, open B history, resolve B first then stale A
    const historyBtns = screen.getAllByRole('button', { name: 'Xem lịch sử' });
    fireEvent.click(historyBtns[0]);
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    fireEvent.click(historyBtns[1]);

    resolveHistB({
      ok: true,
      data: {
        patient: { patientKey: 'profile:2', fullName: 'Bệnh nhân B', allergies: [], medicalHistory: [], visitCount: 1 },
        visits: [
          {
            appointmentId: 202,
            appointmentNo: 'OFF0202',
            appointmentDate: '2027-01-02',
            appointmentTime: '10:00',
            status: 'COMPLETED',
            patientIndex: 0,
            prescriptions: [],
            prescriptionVersionCount: 0,
          },
        ],
      },
    });
    expect(await screen.findByText(/#OFF0202/)).toBeInTheDocument();

    // Late stale response for A must be ignored
    await act(async () => {
      resolveHistA({
        ok: true,
        data: {
          patient: { patientKey: 'profile:1', fullName: 'Bệnh nhân A', allergies: [], medicalHistory: [], visitCount: 1 },
          visits: [
            {
              appointmentId: 101,
              appointmentNo: 'OFF0101',
              appointmentDate: '2027-01-01',
              appointmentTime: '09:00',
              status: 'COMPLETED',
              patientIndex: 0,
              prescriptions: [],
              prescriptionVersionCount: 0,
            },
          ],
        },
      });
    });
    await waitFor(() => {
      expect(screen.getByText(/#OFF0202/)).toBeInTheDocument();
      expect(screen.queryByText(/#OFF0101/)).not.toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));

    // Trigger two searches; second resolves first, stale first resolves later
    const searchInput = screen.getByPlaceholderText('Tìm tên, SĐT, chẩn đoán, ICD-10...');
    fireEvent.change(searchInput, { target: { value: 'first' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm' }));
    fireEvent.change(searchInput, { target: { value: 'second' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tìm' }));

    resolveListB({
      ok: true,
      data: [
        {
          patientKey: 'profile:22',
          patientProfileId: 22,
          fullName: 'Kết quả mới B',
          allergies: [],
          medicalHistory: [],
          visitCount: 1,
          completedCount: 1,
        },
      ],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    });
    expect(await screen.findByText('Kết quả mới B')).toBeInTheDocument();

    await act(async () => {
      resolveListA({
        ok: true,
        data: [
          {
            patientKey: 'profile:11',
            patientProfileId: 11,
            fullName: 'Kết quả cũ A',
            allergies: [],
            medicalHistory: [],
            visitCount: 1,
            completedCount: 1,
          },
        ],
        pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
      });
    });
    await waitFor(() => {
      expect(screen.getByText('Kết quả mới B')).toBeInTheDocument();
      expect(screen.queryByText('Kết quả cũ A')).not.toBeInTheDocument();
    });
  });
});
