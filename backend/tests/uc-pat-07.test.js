const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { requireInPerson } = require('../src/services/appointmentMode');

describe('UC-PAT-07 retired — chỉ khám tại phòng khám', () => {
  it('hỗ trợ lịch tại phòng khám và dữ liệu cũ thiếu type', () => {
    assert.doesNotThrow(() => requireInPerson(undefined, null, '', 'OFFLINE', 'ONSITE'));
  });

  it('không đổi ngầm lịch từ xa thành lịch tại quầy', () => {
    for (const mode of ['ONLINE', ' online ', 'VIDEO', ['OFFLINE', 'ONLINE']]) {
      assert.throws(() => requireInPerson('OFFLINE', mode), { code: 'IN_PERSON_ONLY' });
    }
  });

  it('Trợ lý AI chỉ nhận yêu cầu đặt lịch trực tiếp', async () => {
    const { createAppointmentTool } = await import('../src/services/ai/tools/patient.tools.mjs');
    const { schema } = createAppointmentTool;
    const input = { specialtyId: 1, shiftId: 2, profileIds: [3] };
    assert.equal(schema.safeParse(input).success, true);
    assert.equal(schema.safeParse({ ...input, appointmentType: 'OFFLINE' }).success, true);
    assert.equal(schema.safeParse({ ...input, appointmentType: 'ONLINE' }).success, false);
  });
});
