const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'eval-display-dummy-key';
process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';
process.env.EVAL_LIVE_PACE_MS = '0';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_eval_logfile_doctor_display_test';
}

const { handleReceptionistChat } = require('../src/services/aiReceptionist/orchestrator.service');
const realFetch = global.fetch;

const { formatDoctorDisplayName } = require('../src/utils/chatText');
const { getSuggestedSlotsForSpecialty, findAvailableSlotOptions } = require('../src/services/chatbotSlot.service');
const { getClinicPricingData } = require('../src/services/chatbotOps.service');
const { setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const { invalidateSpecialtiesCache } = require('../src/services/geminiTriage.service');
const {
  circuitBreakers,
  setUsageNamespace,
  setEvalRetryPolicy,
  setTestToolRunner,
} = require('../src/services/gemini.client');
const {
  evaluateScopeDataset,
  parseEvalCliArgs,
  resolveEvalLogFilePath,
} = require('../scripts/eval-scope');
const { Specialty, User, DoctorShift, AiUsage, ChatSession } = require('../src/models');
const { ROLES } = require('../src/constants/enums');

const cleanGitState = () => ({ gitHead: 'displayutf81234', workingTreeDirty: false, dirtyFiles: [] });

describe('Eval --log-file UTF-8 output & Doctor display name formatting (offline)', () => {
  before(async () => {
    await mongoose.connect(process.env.MONGO_URI);
    await Promise.all([
      Specialty.deleteMany({}),
      User.deleteMany({}),
      DoctorShift.deleteMany({}),
      AiUsage.deleteMany({}),
      ChatSession.deleteMany({}),
    ]);

    await Specialty.insertMany([
      { id: 1, name: 'Nội tổng quát', description: 'Khám tổng quát', triageHints: ['sốt', 'mệt mỏi'], isEnable: true },
      { id: 3, name: 'Răng Hàm Mặt', description: 'Khám răng hàm mặt', triageHints: ['đau răng', 'sâu răng'], isEnable: true },
      { id: 5, name: 'Tim mạch', description: 'Khám tim mạch', triageHints: ['huyết áp', 'hồi hộp'], isEnable: true },
    ]);

    const passwordHash = await bcrypt.hash('TestPass123!', 10);
    await User.insertMany([
      {
        id: 21001,
        email: 'doc.short@example.com',
        password: passwordHash,
        fullName: 'Tôn Thất Việt Hùng',
        userType: ROLES.DOCTOR,
        role: 'Doctor',
        specialtyId: 1,
        degree: 'BS CKII',
        consultationFee: 300000,
        isEnable: true,
      },
      {
        id: 21002,
        email: 'doc.long.rhm@example.com',
        password: passwordHash,
        fullName: 'Nguyễn Quang Hải',
        userType: ROLES.DOCTOR,
        role: 'Doctor',
        specialtyId: 3,
        degree: 'Tiến sĩ chuyên ngành Phẫu thuật hàm mặt.',
        consultationFee: 350000,
        isEnable: true,
      },
      {
        id: 21003,
        email: 'doc.bio.tim@example.com',
        password: passwordHash,
        fullName: 'Lâm Trọng Cơ',
        userType: ROLES.DOCTOR,
        role: 'Doctor',
        specialtyId: 5,
        degree: 'Bác sĩ chuyên khoa II Nội tim mạch, Thạc sĩ; đào tạo tại Đại học Y Dược Huế.',
        consultationFee: 400000,
        isEnable: true,
      },
      {
        id: 21004,
        email: 'doc.short.dot@example.com',
        password: passwordHash,
        fullName: 'Doãn Bá Bình',
        userType: ROLES.DOCTOR,
        role: 'Doctor',
        specialtyId: 3,
        degree: 'Bác sĩ chuyên khoa II.',
        consultationFee: 320000,
        isEnable: true,
      },
    ]);

    // Fixed clock: 2026-12-03 08:00 Asia/Ho_Chi_Minh (01:00 UTC)
    setClock(createFakeClock('2026-12-03T01:00:00.000Z'));

    await DoctorShift.insertMany([
      {
        id: 71001,
        doctorId: 21001,
        date: '2026-12-04',
        shift: 'MORNING',
        startTime: '08:00',
        endTime: '11:30',
        status: 'ACTIVE',
        slots: [{ id: 81001, slotNumber: 1, startTime: '08:30', endTime: '09:00', status: 'AVAILABLE' }],
      },
      {
        id: 71002,
        doctorId: 21002,
        date: '2026-12-04',
        shift: 'MORNING',
        startTime: '08:00',
        endTime: '11:30',
        status: 'ACTIVE',
        slots: [{ id: 81002, slotNumber: 1, startTime: '09:00', endTime: '09:30', status: 'AVAILABLE' }],
      },
      {
        id: 71003,
        doctorId: 21003,
        date: '2026-12-04',
        shift: 'AFTERNOON',
        startTime: '13:30',
        endTime: '17:00',
        status: 'ACTIVE',
        slots: [{ id: 81003, slotNumber: 1, startTime: '14:00', endTime: '14:30', status: 'AVAILABLE' }],
      },
      {
        id: 71004,
        doctorId: 21004,
        date: '2026-12-04',
        shift: 'AFTERNOON',
        startTime: '13:30',
        endTime: '17:00',
        status: 'ACTIVE',
        slots: [{ id: 81004, slotNumber: 1, startTime: '14:30', endTime: '15:00', status: 'AVAILABLE' }],
      },
    ]);
    invalidateSpecialtiesCache();
  });

  beforeEach(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    for (const k of Object.keys(circuitBreakers)) {
      circuitBreakers[k].failures = 0;
      circuitBreakers[k].isOpen = false;
    }
    await Promise.all([AiUsage.deleteMany({}), ChatSession.deleteMany({})]);
  });

  after(async () => {
    global.fetch = realFetch;
    setTestToolRunner(null);
    setEvalRetryPolicy(null);
    setUsageNamespace(null);
    setClock(new RealClock());
    await Promise.all([
      Specialty.deleteMany({}),
      User.deleteMany({}),
      DoctorShift.deleteMany({}),
      AiUsage.deleteMany({}),
      ChatSession.deleteMany({}),
    ]);
    await mongoose.disconnect();
  });

  it('Req 4: parses --log-file flags and writes clean UTF-8 Vietnamese eval output without garbled text', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-utf8-log-'));
    try {
      const explicitPath = path.join(tmpDir, 'nested', 'eval-run.log');
      const parsedExplicit = parseEvalCliArgs(['--mock', '--regression', '--log-file', explicitPath]);
      assert.equal(parsedExplicit.logFile, explicitPath);

      const parsedEquals = parseEvalCliArgs(['--mock', `--log-file=${explicitPath}`]);
      assert.equal(parsedEquals.logFile, explicitPath);

      const parsedAuto = parseEvalCliArgs(['--mock', '--log-file']);
      assert.equal(parsedAuto.logFile, 'auto');
      const autoResolved = resolveEvalLogFilePath(parsedAuto.logFile, {
        datasetName: 'scope-regression',
        mode: 'mock',
        checkpointDir: tmpDir,
      });
      assert.ok(autoResolved.startsWith(path.join(tmpDir, 'logs')), autoResolved);
      assert.ok(autoResolved.endsWith('.log'), autoResolved);

      const summary = await evaluateScopeDataset({
        mode: 'mock',
        datasetName: 'unit-utf8-log',
        cases: [
          {
            id: 'utf8-01',
            category: 'greeting',
            expectedScope: 'IN_SCOPE',
            expectedIntent: 'greeting',
            query: 'xin chào phòng khám',
          },
          {
            id: 'utf8-02',
            category: 'unclear',
            expectedScope: 'UNCLEAR',
            expectedIntent: 'clarify_scope',
            query: 'alo cho hỏi chút ạ',
          },
        ],
        checkpointDir: tmpDir,
        silent: true,
        logFile: explicitPath,
        getGitState: cleanGitState,
      });

      assert.equal(summary.logFilePath, explicitPath);
      assert.equal(fs.existsSync(explicitPath), true);

      const content = fs.readFileSync(explicitPath, 'utf8');
      assert.ok(content.includes('[Eval Start] dataset=unit-utf8-log mode=mock'), content);
      assert.ok(content.includes('=== SCOPE EVALUATION [unit-utf8-log]'), content);
      assert.ok(content.includes('Hỏi lại thừa:'), 'UTF-8 Vietnamese diacritics must be preserved');
      assert.ok(content.includes('Chặn nhầm:'), 'UTF-8 Vietnamese diacritics must be preserved');
      assert.ok(content.includes('LLM Cost Telemetry: llmSteps'), content);
      assert.equal(/ngộột|ttimeout|nngay|runnning/.test(content), false, 'Must contain zero doubled/garbled characters');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('Req 5 (unit): uses fullName as primary display name, trims single trailing period on short degrees, and rejects long/multi-clause/middle-period strings', () => {
    // Long / multi-clause / middle-period / double-period degrees -> display fullName ONLY
    assert.equal(
      formatDoctorDisplayName({
        fullName: 'Nguyễn Quang Hải',
        degree: 'Tiến sĩ chuyên ngành Phẫu thuật hàm mặt.',
      }),
      'Nguyễn Quang Hải',
    );
    assert.equal(
      formatDoctorDisplayName({
        fullName: 'Nguyễn Quang Hải',
        degree: 'Tiến sĩ chuyên ngành Phẫu thuật hàm mặt',
      }),
      'Nguyễn Quang Hải',
    );
    assert.equal(
      formatDoctorDisplayName({
        fullName: 'Lâm Trọng Cơ',
        degree: 'Bác sĩ chuyên khoa II Nội tim mạch, Thạc sĩ; đào tạo tại Đại học Y Dược Huế.',
      }),
      'Lâm Trọng Cơ',
    );
    assert.equal(
      formatDoctorDisplayName({
        fullName: 'Nguyễn Thị Thu',
        degree: 'Thạc sĩ, Bác sĩ chuyên khoa II.',
      }),
      'Nguyễn Thị Thu',
    );
    assert.equal(
      formatDoctorDisplayName({
        fullName: 'Trần Văn C',
        degree: 'Bác sĩ chuyên khoa II. Nội khoa',
      }),
      'Trần Văn C',
    );
    assert.equal(
      formatDoctorDisplayName({
        fullName: 'Doãn Bá Bình',
        degree: 'Bác sĩ chuyên khoa II..',
      }),
      'Doãn Bá Bình',
    );

    // Short degrees (<= 35 chars) ending with a single trailing period -> strip trailing period & display
    assert.equal(
      formatDoctorDisplayName({
        fullName: 'Doãn Bá Bình',
        degree: 'Bác sĩ chuyên khoa II.',
      }),
      'Bác sĩ chuyên khoa II Doãn Bá Bình',
    );
    assert.equal(
      formatDoctorDisplayName({
        fullName: 'Lê Xuân Túy',
        degree: 'Bác sĩ chuyên khoa II Tim mạch.',
      }),
      'Bác sĩ chuyên khoa II Tim mạch Lê Xuân Túy',
    );

    // Concise titles (<= 35 chars, no bio separators) -> display cleanly
    assert.equal(
      formatDoctorDisplayName({ fullName: 'Tôn Thất Việt Hùng', degree: 'BS CKII' }),
      'BS CKII Tôn Thất Việt Hùng',
    );
    assert.equal(
      formatDoctorDisplayName({ fullName: 'Trần Văn Minh', degree: 'BS.CKI' }),
      'BS.CKI Trần Văn Minh',
    );
    assert.equal(
      formatDoctorDisplayName({ fullName: 'Lê Thị Lan', degree: 'ThS.BS' }),
      'ThS.BS Lê Thị Lan',
    );
    assert.equal(
      formatDoctorDisplayName({ fullName: 'Hoàng Minh Đức', degree: 'Bác sĩ chuyên khoa II' }),
      'Bác sĩ chuyên khoa II Hoàng Minh Đức',
    );
    assert.equal(formatDoctorDisplayName(null, 'Bác sĩ'), 'Bác sĩ');
  });

  it('Req 5 (integration): slot cards, pricing data, and chatbot replies omit long degrees and strip single trailing dot on short degrees', async () => {
    const rhmSlots = await getSuggestedSlotsForSpecialty(3, 5);
    assert.equal(rhmSlots.length, 2);
    const rhmById = new Map(rhmSlots.map((s) => [s.doctorId, s.doctorName]));
    assert.equal(rhmById.get(21002), 'Nguyễn Quang Hải');
    assert.equal(rhmById.get(21004), 'Bác sĩ chuyên khoa II Doãn Bá Bình');
    assert.ok(!rhmById.get(21002).includes('Tiến sĩ chuyên ngành'));
    assert.ok(!rhmById.get(21004).includes('II.'));

    const cardSlots = await findAvailableSlotOptions({ dateFrom: '2026-12-04', dateTo: '2026-12-04', maxOptions: 10 });
    const byDocId = new Map(cardSlots.map((s) => [s.doctorId, s.doctorName]));
    assert.equal(byDocId.get(21001), 'BS CKII Tôn Thất Việt Hùng');
    assert.equal(byDocId.get(21002), 'Nguyễn Quang Hải');
    assert.equal(byDocId.get(21003), 'Lâm Trọng Cơ');
    assert.equal(byDocId.get(21004), 'Bác sĩ chuyên khoa II Doãn Bá Bình');

    const pricing = await getClinicPricingData();
    const pricingById = new Map(pricing.doctors.map((d) => [d.id, d.name]));
    assert.equal(pricingById.get(21001), 'BS CKII Tôn Thất Việt Hùng');
    assert.equal(pricingById.get(21002), 'Nguyễn Quang Hải');
    assert.equal(pricingById.get(21003), 'Lâm Trọng Cơ');
    assert.equal(pricingById.get(21004), 'Bác sĩ chuyên khoa II Doãn Bá Bình');

    // End-to-end chatbot fallback reply for Răng Hàm Mặt slot inquiry: slot cards & answer text use clean display names
    process.env.AI_PROCESSING_ENABLED = 'false';
    try {
      const chatRes = await handleReceptionistChat({
        message: 'chuyên khoa răng hàm mặt ngày mai có ca khám nào trống không?',
        sessionId: 'doctor-display-slot-reply',
      });
      assert.equal(chatRes.slotOptions.length, 2);
      const replySlotMap = new Map(chatRes.slotOptions.map((s) => [s.startTime, s.doctorName]));
      assert.equal(replySlotMap.get('09:00'), 'Nguyễn Quang Hải');
      assert.equal(replySlotMap.get('14:30'), 'Bác sĩ chuyên khoa II Doãn Bá Bình');
      assert.ok(chatRes.answer.includes('Nguyễn Quang Hải'), chatRes.answer);
      assert.ok(chatRes.answer.includes('Bác sĩ chuyên khoa II Doãn Bá Bình'), chatRes.answer);
      assert.ok(!chatRes.answer.includes('Tiến sĩ chuyên ngành Phẫu thuật hàm mặt.'), chatRes.answer);
      assert.ok(!chatRes.answer.includes('Bác sĩ chuyên khoa II. Doãn Bá Bình'), chatRes.answer);
    } finally {
      process.env.AI_PROCESSING_ENABLED = 'true';
    }
  });
});
