import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  EMPTY_APPOINTMENT_FILTERS,
  type AppointmentFilterOptions,
} from '../../utils/appointmentFilters';
import AppointmentFilters from './AppointmentFilters';

const baseOptions: AppointmentFilterOptions = {
  statuses: [
    { value: 'PENDING_CONFIRM', label: 'Chờ xác nhận', count: 1 },
    { value: 'CONFIRMED', label: 'Đã xác nhận', count: 2 },
  ],
  dates: [{ value: '2026-12-18', label: 'Thứ Sáu, 18/12/2026', count: 3 }],
  doctors: [
    { value: '1', label: 'BS. A', count: 2 },
    { value: '2', label: 'BS. B', count: 1 },
  ],
  specialties: [],
};

describe('AppointmentFilters component', () => {
  it('hides the bar when totalCount < 2 or no select has at least 2 options', () => {
    const { container, rerender } = render(
      <AppointmentFilters
        options={baseOptions}
        value={EMPTY_APPOINTMENT_FILTERS}
        totalCount={1}
        filteredCount={1}
        onChange={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();

    rerender(
      <AppointmentFilters
        options={{
          statuses: [{ value: 'CONFIRMED', label: 'Đã xác nhận', count: 2 }],
          dates: [],
          doctors: [],
          specialties: [],
        }}
        value={EMPTY_APPOINTMENT_FILTERS}
        totalCount={2}
        filteredCount={2}
        onChange={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders only selects with >= 2 options, triggers onChange and onReset, and shows summary count', () => {
    const onChange = vi.fn();
    const onReset = vi.fn();

    render(
      <AppointmentFilters
        options={baseOptions}
        value={{ ...EMPTY_APPOINTMENT_FILTERS, status: 'CONFIRMED' }}
        totalCount={3}
        filteredCount={2}
        onChange={onChange}
        onReset={onReset}
      />,
    );

    expect(screen.getByLabelText('Trạng thái')).toBeInTheDocument();
    expect(screen.getByLabelText('Bác sĩ')).toBeInTheDocument();
    expect(screen.queryByLabelText('Ngày khám')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Chuyên khoa')).not.toBeInTheDocument();
    expect(screen.getByText('Hiển thị 2 / 3 lịch hẹn')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Bác sĩ'), { target: { value: '1' } });
    expect(onChange).toHaveBeenCalledWith({
      ...EMPTY_APPOINTMENT_FILTERS,
      status: 'CONFIRMED',
      doctor: '1',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
