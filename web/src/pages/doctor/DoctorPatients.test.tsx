import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
});
