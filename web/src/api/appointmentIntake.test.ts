import { beforeEach, describe, expect, it, vi } from 'vitest';

const postMock = vi.fn();
const putMock = vi.fn();
const getMock = vi.fn();

vi.mock('./http', () => ({
  http: {
    post: (...args: unknown[]) => postMock(...args),
    put: (...args: unknown[]) => putMock(...args),
    get: (...args: unknown[]) => getMock(...args),
  },
}));

import { normalizePatientInfo } from './patient';
import { formatIntakeSummaryNarrative, normalizeAppointment } from './appointment';
import { createPrescriptions, updatePrescriptions } from './prescription';
import { extractAppointmentAllergies } from '../utils/appointmentAllergies';

describe('Issue #56 normalizers, allergy extraction, and prescription API envelope', () => {
  beforeEach(() => {
    postMock.mockReset();
    putMock.mockReset();
    getMock.mockReset();
  });

  it('preserves intake and intakeSummaryDoc in normalizePatientInfo and normalizeAppointment', () => {
    const patient = normalizePatientInfo({
      id: 12,
      fullName: 'Bé Minh',
      relationship: 'Con',
      intake: {
        symptoms: 'Ho, sốt nhẹ',
        duration: '2 ngày',
        allergies: ['Penicillin', 'penicillin', 'Hải sản'],
        medicalHistory: 'Hen phế quản; Viêm mũi dị ứng',
        weightKg: 24,
        heightCm: 120,
      },
    });

    expect(patient.intake).toEqual({
      symptoms: 'Ho, sốt nhẹ',
      duration: '2 ngày',
      currentMedications: null,
      allergies: ['Penicillin', 'Hải sản'],
      medicalHistory: ['Hen phế quản', 'Viêm mũi dị ứng'],
      weightKg: 24,
      heightCm: 120,
      notes: null,
      submittedAt: null,
    });

    const appt = normalizeAppointment({
      id: 99,
      appointmentNo: 'OFF99001',
      status: 'IN_PROGRESS',
      appointmentDate: '2027-01-05',
      appointmentTime: '09:00:00',
      intake: {
        symptoms: 'Ho, sốt nhẹ',
        allergies: ['Penicillin'],
      },
      intakeSummary: 'Tóm tắt ngắn',
      intakeSummaryDoc: {
        source: 'rule',
        bullets: ['Dị ứng: Penicillin', 'Triệu chứng: Ho'],
        narrative: 'Bệnh nhân dị ứng Penicillin',
      },
      patients: [
        { id: 11, fullName: 'Nguyễn Văn A', relationship: 'Bản thân', intake: { symptoms: 'Đau đầu' } },
        { id: 12, fullName: 'Bé Minh', relationship: 'Con', intake: { allergies: ['Penicillin'] } },
      ],
    });

    expect(appt.intake?.allergies).toEqual(['Penicillin']);
    expect(appt.intakeSummary).toBe('Tóm tắt ngắn');
    expect(appt.intakeSummaryDoc?.bullets).toEqual(['Dị ứng: Penicillin', 'Triệu chứng: Ho']);
    expect(appt.patients?.[1].intake?.allergies).toEqual(['Penicillin']);
  });

  it('preserves object intakeSummaryDoc.narrative and stale flag and formats safely to string', () => {
    const appt = normalizeAppointment({
      id: 101,
      status: 'CHECKED_IN',
      intakeSummaryDoc: {
        source: 'ai',
        stale: true,
        narrative: {
          chiefComplaint: 'Ho khan kéo dài',
          onsetAndDuration: '5 ngày',
          progression: 'Tăng dần về đêm',
          associatedSymptoms: ['Sốt nhẹ', 'Đau họng'],
          redFlagsMentioned: [],
        },
        bullets: ['Dị ứng: Chưa ghi nhận'],
      },
    });

    expect(appt.intakeSummaryDoc?.stale).toBe(true);
    expect(appt.intakeSummaryDoc?.narrative).toEqual({
      chiefComplaint: 'Ho khan kéo dài',
      onsetAndDuration: '5 ngày',
      progression: 'Tăng dần về đêm',
      associatedSymptoms: ['Sốt nhẹ', 'Đau họng'],
      redFlagsMentioned: [],
      suggestedQuestions: [],
      missingInfo: [],
    });

    const formatted = formatIntakeSummaryNarrative(appt.intakeSummaryDoc?.narrative);
    expect(formatted).toContain('Ho khan kéo dài');
    expect(formatted).toContain('5 ngày');
    expect(formatted).toContain('Sốt nhẹ, Đau họng');
  });

  it('extracts per-patient and unattributed allergies cleanly for multi-patient appointments', () => {
    const appt = normalizeAppointment({
      id: 100,
      status: 'IN_PROGRESS',
      intake: { allergies: ['Penicillin', 'Sulfa'] },
      patients: [
        { id: 1, fullName: 'Mẹ Lan', relationship: 'Bản thân', intake: { symptoms: 'Đau lưng' } },
        { id: 2, fullName: 'Bé An', relationship: 'Con', intake: { allergies: ['Penicillin'] } },
      ],
    });

    const summary = extractAppointmentAllergies(appt);
    expect(summary.hasAnyAllergy).toBe(true);
    expect(summary.perPatient[0].allergies).toEqual([]);
    expect(summary.perPatient[1].allergies).toEqual(['Penicillin']);
    expect(summary.unattributedAllergies).toEqual(['Sulfa']);
    expect(summary.allAllergies).toEqual(['Penicillin', 'Sulfa']);
  });

  it('parses backend error envelope { error: { code, message, details } } and forwards overrideReason', async () => {
    postMock.mockRejectedValueOnce({
      response: {
        data: {
          success: false,
          error: {
            code: 'ALLERGY_WARNING',
            message: 'CẢNH BÁO DỊ ỨNG THUỐC: Penicillin',
            details: [
              {
                medicineName: 'Amoxicillin 500mg',
                matchedAllergy: 'penicillin',
                allergyGroup: 'Penicillin',
                patientIndex: 1,
                patientId: 12,
                patientName: 'Bé Minh',
                message: '[Bé Minh] Thuốc Amoxicillin 500mg có nguy cơ dị ứng Penicillin.',
              },
            ],
          },
        },
      },
    });

    const warningRes = await createPrescriptions(99, [
      { medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày', instructions: null },
    ]);

    expect(warningRes.ok).toBe(false);
    expect(warningRes.isAllergyWarning).toBe(true);
    expect(warningRes.errorCode).toBe('ALLERGY_WARNING');
    expect(warningRes.allergyDetails).toHaveLength(1);
    expect(warningRes.allergyDetails?.[0].patientName).toBe('Bé Minh');

    putMock.mockResolvedValueOnce({
      data: {
        success: true,
        data: [
          {
            id: 501,
            medicineName: 'Amoxicillin 500mg',
            dosage: '500 mg',
            duration: '5 ngày',
            allergyWarningAcknowledged: true,
            allergyOverrideReason: 'Đã test dung nạp trước đó tại bệnh viện',
          },
        ],
      },
    });

    const updateRes = await updatePrescriptions(
      99,
      [{ medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày', instructions: null }],
      true,
      'Đã test dung nạp trước đó tại bệnh viện'
    );

    expect(updateRes.ok).toBe(true);
    expect(putMock).toHaveBeenCalledWith('/prescriptions/update/99', {
      prescriptions: [
        { medicineName: 'Amoxicillin 500mg', dosage: '500 mg', duration: '5 ngày', instructions: null },
      ],
      overrideAllergyConfirmation: true,
      overrideReason: 'Đã test dung nạp trước đó tại bệnh viện',
    });
    expect(updateRes.data?.[0].allergyOverrideReason).toBe('Đã test dung nạp trước đó tại bệnh viện');
  });
});
