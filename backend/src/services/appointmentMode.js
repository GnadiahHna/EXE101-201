const ApiError = require('../utils/ApiError');

// Older clients and pending AI confirmations can still specify a visit type.
// Never turn an unsupported request into an in-person booking without consent.
function requireInPerson(...values) {
  for (const value of values) {
    if (value == null || value === '') continue;
    if (typeof value !== 'string' || !['OFFLINE', 'ONSITE'].includes(value.trim().toUpperCase())) {
      throw new ApiError(
        409,
        'Nano Clinic chỉ nhận lịch khám tại phòng khám. Vui lòng chọn một lịch khám trực tiếp mới.',
        'IN_PERSON_ONLY',
      );
    }
  }
}

module.exports = { requireInPerson };
