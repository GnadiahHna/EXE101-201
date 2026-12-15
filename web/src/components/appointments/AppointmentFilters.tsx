import { Button, Form } from "react-bootstrap";
import {
  hasActiveAppointmentFilters,
  type AppointmentFilterOptions,
  type AppointmentFilterValues,
  type FilterOption,
} from "../../utils/appointmentFilters";
import "./AppointmentFilters.css";

interface AppointmentFiltersProps {
  options: AppointmentFilterOptions;
  value: AppointmentFilterValues;
  totalCount: number;
  filteredCount: number;
  onChange: (next: AppointmentFilterValues) => void;
  onReset: () => void;
}

interface FilterSelectConfig {
  id: string;
  key: keyof AppointmentFilterValues;
  label: string;
  items: readonly FilterOption[];
}

export default function AppointmentFilters({
  options,
  value,
  totalCount,
  filteredCount,
  onChange,
  onReset,
}: AppointmentFiltersProps) {
  const configs: FilterSelectConfig[] = [
    { id: "appointment-filter-status", key: "status", label: "Trạng thái", items: options.statuses },
    { id: "appointment-filter-date", key: "date", label: "Ngày khám", items: options.dates },
    { id: "appointment-filter-doctor", key: "doctor", label: "Bác sĩ", items: options.doctors },
    { id: "appointment-filter-specialty", key: "specialty", label: "Chuyên khoa", items: options.specialties },
  ];

  const visibleFields = configs.filter((field) => field.items.length >= 2);
  if (totalCount < 2 || visibleFields.length === 0) {
    return null;
  }

  const hasActiveFilters = hasActiveAppointmentFilters(value);

  return (
    <section className="appointment-filters" aria-label="Bộ lọc lịch hẹn">
      <div className="appointment-filters__controls">
        {visibleFields.map((field) => (
          <div key={field.key} className="appointment-filters__field">
            <Form.Label htmlFor={field.id} className="appointment-filters__label">
              {field.label}
            </Form.Label>
            <Form.Select
              id={field.id}
              size="sm"
              className="appointment-filters__select"
              aria-label={field.label}
              value={value[field.key]}
              onChange={(e) =>
                onChange({
                  ...value,
                  [field.key]: e.target.value,
                })
              }
            >
              <option value="">Tất cả</option>
              {field.items.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label} ({opt.count})
                </option>
              ))}
            </Form.Select>
          </div>
        ))}
      </div>

      <div className="appointment-filters__footer">
        <span className="appointment-filters__summary" aria-live="polite">
          Hiển thị {filteredCount} / {totalCount} lịch hẹn
        </span>
        {hasActiveFilters && (
          <Button type="button" variant="outline-secondary" size="sm" onClick={onReset}>
            Xóa bộ lọc
          </Button>
        )}
      </div>
    </section>
  );
}
