import { describe, expect, it } from 'vitest';
import {
  EMPTY_APPOINTMENT_FILTERS,
  applyAppointmentFilters,
  buildFilterOptions,
  formatAppointmentDateOptionLabel,
  parseAppointmentDate,
  sanitizeAppointmentFilters,
  type FilterableAppointment,
} from './appointmentFilters';

describe('appointmentFilters utils', () => {
  it('parses YYYY-MM-DD strictly without timezone drift and formats Vietnamese weekday labels', () => {
    const parsed = parseAppointmentDate('2026-12-18');
    expect(parsed).toEqual({
      year: 2026,
      month: 12,
      day: 18,
      dayOfWeek: 5,
      canonical: '2026-12-18',
    });
    expect(formatAppointmentDateOptionLabel('2026-12-18')).toBe('Thứ Sáu, 18/12/2026');
    expect(parseAppointmentDate('2026-02-30')).toBeNull();
    expect(parseAppointmentDate('18/12/2026')).toBeNull();
    expect(parseAppointmentDate('')).toBeNull();
  });

  it('builds sorted options with counts strictly from loaded appointments and skips missing fields', () => {
    const appointments: FilterableAppointment[] = [
      {
        status: 'CONFIRMED',
        appointmentDate: '2026-12-20',
        doctorId: 2,
        doctorName: 'BS. Nguyễn B',
        specialtyId: 10,
        specialtyName: 'Tim mạch',
      },
      {
        status: 'PENDING_CONFIRM',
        appointmentDate: '2026-12-18',
        doctorId: 1,
        doctorName: 'BS. Trần A',
        specialtyId: 11,
        specialtyName: 'Da liễu',
      },
      {
        status: 'CONFIRMED',
        appointmentDate: '2026-12-18',
        doctorId: 1,
        doctorName: 'BS. Trần A',
        specialtyId: undefined,
        specialtyName: 'Da liễu',
      },
      {
        status: null,
        appointmentDate: 'invalid',
        doctorId: null,
        doctorName: '   ',
        specialtyName: '',
      },
    ];

    const options = buildFilterOptions(appointments);
    expect(options.statuses.map((o) => [o.value, o.label, o.count])).toEqual([
      ['PENDING_CONFIRM', 'Chờ xác nhận', 1],
      ['CONFIRMED', 'Đã xác nhận', 2],
    ]);
    expect(options.dates.map((o) => [o.value, o.count])).toEqual([
      ['2026-12-18', 2],
      ['2026-12-20', 1],
    ]);
    expect(options.doctors.map((o) => [o.value, o.count])).toEqual([
      ['2', 1],
      ['1', 2],
    ]);
    expect(options.specialties.map((o) => [o.value, o.count])).toEqual([
      ['11', 1],
      ['Da liễu', 1],
      ['10', 1],
    ]);
  });

  it('applies AND filtering across status, date, doctor, and specialty and sanitizes stale filters', () => {
    const appointments: FilterableAppointment[] = [
      {
        status: 'CONFIRMED',
        appointmentDate: '2026-12-18',
        doctorId: 1,
        doctorName: 'BS. A',
        specialtyId: 10,
        specialtyName: 'Nội tổng quát',
      },
      {
        status: 'PENDING_CONFIRM',
        appointmentDate: '2026-12-19',
        doctorId: 2,
        doctorName: 'BS. B',
        specialtyId: 20,
        specialtyName: 'Tim mạch',
      },
    ];

    expect(applyAppointmentFilters(appointments, EMPTY_APPOINTMENT_FILTERS)).toHaveLength(2);
    expect(
      applyAppointmentFilters(appointments, {
        status: 'CONFIRMED',
        date: '2026-12-18',
        doctor: '1',
        specialty: '10',
      }),
    ).toHaveLength(1);
    expect(
      applyAppointmentFilters(appointments, {
        status: 'CONFIRMED',
        date: '2026-12-19',
        doctor: '',
        specialty: '',
      }),
    ).toHaveLength(0);

    const options = buildFilterOptions([appointments[0]!]);
    expect(
      sanitizeAppointmentFilters(
        { status: 'CONFIRMED', date: '2026-12-18', doctor: '1', specialty: '10' },
        options,
      ),
    ).toEqual(EMPTY_APPOINTMENT_FILTERS);
  });
});
