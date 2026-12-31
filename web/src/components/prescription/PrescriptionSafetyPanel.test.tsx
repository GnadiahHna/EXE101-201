import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrescriptionSafetyReport } from '../../api/prescriptionSafety';
import { checkPrescriptionSafety } from '../../api/prescriptionSafety';
import { fetchDetail } from '../../api/appointment';
import AddPrescription from '../../pages/doctor/AddPrescription';
import PrescriptionSafetyPanel from './PrescriptionSafetyPanel';

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ id: '42' }),
}));

vi.mock('../../api/appointment', () => ({
  fetchDetail: vi.fn(),
}));

vi.mock('../../api/prescription', () => ({
  createPrescriptions: vi.fn(),
  updatePrescriptions: vi.fn(),
  getPrescriptionsByAppointment: vi.fn(),
}));

vi.mock('../../api/prescriptionSafety', () => ({
  checkPrescriptionSafety: vi.fn(),
}));

const mockedCheckSafety = vi.mocked(checkPrescriptionSafety);
const mockedFetchDetail = vi.mocked(fetchDetail);

describe('PrescriptionSafetyPanel component', () => {
  it('renders allergy, interaction, contraindication, dose, and unlisted warnings', () => {
    const report: PrescriptionSafetyReport = {
      allergyWarnings: [
        {
          code: 'ALLERGY_CROSS_REACTIVITY',
          severity: 'HIGH',
          message: 'Nguy cơ dị ứng chéo giữa Penicillin và Cephalexin.',
        },
      ],
      interactionWarnings: [
        {
          code: 'DDI_WARFARIN_NSAID',
          severity: 'MAJOR',
          message: 'Tăng nguy cơ xuất huyết khi phối hợp Warfarin và Ibuprofen.',
        },
      ],
      contraindicationWarnings: [
        {
          code: 'CI_NSAID_GI',
          severity: 'HIGH',
          message: 'Thận trọng NSAID trên bệnh nhân loét dạ dày.',
        },
      ],
      doseWarnings: [
        {
          code: 'MAX_SINGLE_DOSE_EXCEEDED',
          severity: 'HIGH',
          message: 'Liều dùng Paracetamol vượt quá liều đơn tối đa.',
        },
      ],
      unlistedDrugs: [
        {
          medicineName: 'ThuocBiAn 100mg',
          code: 'UNLISTED_DRUG',
          message: "Thuốc 'ThuocBiAn 100mg' chưa có trong danh mục kiểm tra dược thư (ATC).",
        },
      ],
      catalogMatches: [],
      blockingWarnings: [],
      summary: {
        totalMedicines: 3,
        catalogMatchedCount: 2,
        unlistedCount: 1,
        allergyWarningCount: 1,
        interactionWarningCount: 1,
        contraindicationWarningCount: 1,
        doseWarningCount: 1,
        blockingCount: 3,
        hasWarnings: true,
        hasBlockingWarnings: true,
      },
    };

    render(<PrescriptionSafetyPanel report={report} checking={false} />);

    expect(screen.getByText('Nguy cơ dị ứng chéo giữa Penicillin và Cephalexin.')).toBeInTheDocument();
    expect(screen.getByText(/Tăng nguy cơ xuất huyết/)).toBeInTheDocument();
    expect(screen.getByText(/Thận trọng NSAID/)).toBeInTheDocument();
    expect(screen.getByText(/Liều dùng Paracetamol vượt quá/)).toBeInTheDocument();
    expect(screen.getByText(/Chưa có trong danh mục kiểm tra dược thư \(ATC\)/)).toBeInTheDocument();
  });

  it('shows green clean summary when all drugs match catalog with zero warnings', () => {
    const cleanReport: PrescriptionSafetyReport = {
      allergyWarnings: [],
      interactionWarnings: [],
      contraindicationWarnings: [],
      doseWarnings: [],
      unlistedDrugs: [],
      catalogMatches: [],
      blockingWarnings: [],
      summary: {
        totalMedicines: 1,
        catalogMatchedCount: 1,
        unlistedCount: 0,
        allergyWarningCount: 0,
        interactionWarningCount: 0,
        contraindicationWarningCount: 0,
        doseWarningCount: 0,
        blockingCount: 0,
        hasWarnings: false,
        hasBlockingWarnings: false,
      },
    };

    render(<PrescriptionSafetyPanel report={cleanReport} checking={false} />);
    expect(screen.getByText(/Đã đối chiếu dược thư: 1\/1 thuốc nằm trong danh mục/)).toBeInTheDocument();
  });
});

describe('AddPrescription live safety integration', () => {
  beforeEach(() => {
    mockedCheckSafety.mockReset();
    mockedFetchDetail.mockResolvedValue({
      ok: true,
      data: {
        id: 42,
        patientName: 'Nguyễn Văn A',
        doctorName: 'BS. Trần B',
        appointmentDate: '2026-12-20',
        appointmentTime: '09:00',
        status: 'IN_PROGRESS',
      },
    } as never);
  });

  it('invokes checkPrescriptionSafety and displays inline ATC and unlisted warnings', async () => {
    mockedCheckSafety.mockResolvedValue({
      ok: true,
      data: {
        allergyWarnings: [],
        interactionWarnings: [],
        contraindicationWarnings: [],
        doseWarnings: [],
        unlistedDrugs: [
          {
            medicineName: 'ThuocBiAn 100mg',
            code: 'UNLISTED_DRUG',
            message: "Thuốc 'ThuocBiAn 100mg' chưa có trong danh mục kiểm tra dược thư (ATC).",
          },
        ],
        catalogMatches: [
          {
            medicineName: 'Amoxicillin 500mg',
            found: true,
            atcCode: 'J01CA04',
            canonicalName: 'Amoxicillin',
            activeIngredient: 'Amoxicillin',
            activeIngredients: ['Amoxicillin'],
            drugClass: 'Penicillin',
            allergyGroup: 'Penicillin',
            maxSingleDoseMg: 1000,
            maxDailyDoseMg: 3000,
          },
          {
            medicineName: 'ThuocBiAn 100mg',
            found: false,
            atcCode: null,
            canonicalName: null,
            activeIngredient: null,
            activeIngredients: [],
            drugClass: null,
            allergyGroup: null,
            maxSingleDoseMg: null,
            maxDailyDoseMg: null,
          },
        ],
        blockingWarnings: [],
        summary: {
          totalMedicines: 2,
          catalogMatchedCount: 1,
          unlistedCount: 1,
          allergyWarningCount: 0,
          interactionWarningCount: 0,
          contraindicationWarningCount: 0,
          doseWarningCount: 0,
          blockingCount: 0,
          hasWarnings: false,
          hasBlockingWarnings: false,
        },
      },
    });

    render(<AddPrescription />);

    const firstInput = await screen.findByPlaceholderText('Nhập tên biệt dược/thuốc');
    fireEvent.change(firstInput, { target: { value: 'Amoxicillin 500mg' } });

    fireEvent.click(screen.getByRole('button', { name: '+ Thêm thuốc' }));
    const inputs = screen.getAllByPlaceholderText('Nhập tên biệt dược/thuốc');
    fireEvent.change(inputs[1], { target: { value: 'ThuocBiAn 100mg' } });

    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra dược thư' }));

    await waitFor(() => {
      expect(mockedCheckSafety).toHaveBeenCalledWith(42, [
        { medicineName: 'Amoxicillin 500mg', dosage: '', instructions: '' },
        { medicineName: 'ThuocBiAn 100mg', dosage: '', instructions: '' },
      ]);
    });

    expect(await screen.findByText('ATC J01CA04 · Amoxicillin')).toBeInTheDocument();
    expect(screen.getByText(/Chưa có trong danh mục kiểm tra dược thư \(ATC\)/)).toBeInTheDocument();
    expect(screen.getByText('⚠️ Chưa có trong danh mục kiểm tra')).toBeInTheDocument();
  });
});
