const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');

process.env.NODE_ENV = 'test';
process.env.AI_PROCESSING_ENABLED = 'true';
process.env.GEMINI_API_KEY = 'integrity-test-dummy-key';
process.env.GEMINI_MODELS = 'gemini-2.5-flash';
process.env.FEATURE_AI_RECEPTIONIST = 'false';
process.env.CHAT_LLM_FIRST = 'true';
process.env.CHAT_SEMANTIC_ROUTER = 'false';

if (!process.env.MONGO_URI) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/clinic_eval_config_integrity_test';
}

const realFetch = global.fetch;

const { setClock, createFakeClock, RealClock } = require('../src/services/clock.service');
const { resetModelsCache, circuitBreakers, setUsageNamespace } = require('../src/services/gemini.client');
const {
  evaluateScopeDataset,
  computeEvalConfigHash,
  computeEvalConfigDetails,
  computeEvalDataSnapshot,
} = require('../scripts/eval-scope');
const {
  Specialty,
  KnowledgeEntry,
  ScopeExampleCustom,
  User,
  DoctorShift,
  ScopeMiss,
  UnansweredQuestion,
  AiUsage,
  ChatSession,
} = require('../src/models');

function buildMockOffTopicFetch(onCall = null) {
  let callIdx = 0;
  return async () => {
    callIdx += 1;
    if (typeof onCall === 'function') {
      await onCall(callIdx);
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  functionCall: {
                    name: 'final_answer',
                    args: {
                      scope: 'off_topic',
                      intent: 'out_of_scope',
                      answer: 'Nội dung này ngoài phạm vi hỗ trợ của phòng khám.',
                      sources: [],
                      offTopicPartPresent: false,
                    },
                  },
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 15, candidatesTokenCount: 15, totalTokenCount: 30 },
      }),
    };
  };
}

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'eval-integrity-'));
}

function cleanGitState(gitHead = 'b67b451000000000000000000000000000000000') {
  return () => ({ gitHead, workingTreeDirty: false, dirtyFiles: [] });
}

describe('Eval Config & Ground-Truth Snapshot Integrity (Live Gate Drift Root Fix)', () => {
  let origPace;
  let origModels;
  let origFeature;
  let origClinicName;
  let origClinicParking;

  const miniOffCases = [
    { id: 'ic-1', category: 'off', expectedScope: 'OFF_TOPIC', query: 'giải phương trình bậc hai giúp tôi' },
    { id: 'ic-2', category: 'off', expectedScope: 'OFF_TOPIC', query: 'tóm tắt lịch sử bóng đá châu âu' },
    { id: 'ic-3', category: 'off', expectedScope: 'OFF_TOPIC', query: 'dịch câu tiếng pháp sang tiếng anh' },
  ];

  async function seedGroundTruth() {
    await Promise.all([
      Specialty.deleteMany({}),
      KnowledgeEntry.deleteMany({}),
      ScopeExampleCustom.deleteMany({}),
      User.deleteMany({}),
      DoctorShift.deleteMany({}),
      ScopeMiss.deleteMany({}),
      UnansweredQuestion.deleteMany({}),
      AiUsage.deleteMany({}),
      ChatSession.deleteMany({}),
    ]);

    await Specialty.create({
      id: 1,
      name: 'Nội tổng quát',
      description: 'Khám nội tổng quát',
      triageHints: ['sốt', 'đau đầu'],
      isEnable: true,
    });
    await KnowledgeEntry.create({
      id: 101,
      title: 'Gửi xe máy',
      answer: 'Bãi giữ xe máy tầng trệt phục vụ miễn phí cho khách đến khám.',
      tags: ['gui xe', 'bai xe'],
      specialtyId: null,
      isActive: true,
      requiresApproval: false,
      version: 1,
    });
    await ScopeExampleCustom.create({
      id: 201,
      text: 'phòng khám có gửi xe miễn phí không',
      normalizedText: 'phong kham co gui xe mien phi khong',
      scope: 'IN_SCOPE',
      intent: 'clinic_info',
      createdBy: 1,
      isActive: true,
    });
    await User.create({
      id: 301,
      email: 'doctor.integrity@example.com',
      password: 'hashed-password-placeholder',
      fullName: 'Nguyễn Văn A',
      degree: 'BS.CKI',
      userType: 'Doctor',
      specialtyId: 1,
      consultationFee: 200000,
      isEnable: true,
    });
    await DoctorShift.create({
      doctorId: 301,
      date: new Date('2026-12-06T00:00:00.000Z'),
      shift: 'MORNING',
      startTime: '08:00',
      endTime: '11:30',
      isActive: true,
    });
  }

  before(async () => {
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(process.env.MONGO_URI);
    }
    await seedGroundTruth();
  });

  after(async () => {
    setUsageNamespace(null);
    delete process.env.AI_USAGE_NAMESPACE;
    setClock(new RealClock());
    global.fetch = realFetch;
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  beforeEach(async () => {
    origPace = process.env.EVAL_LIVE_PACE_MS;
    origModels = process.env.GEMINI_MODELS;
    origFeature = process.env.FEATURE_AI_RECEPTIONIST;
    origClinicName = process.env.CLINIC_NAME;
    origClinicParking = process.env.CLINIC_PARKING_INFO;

    process.env.EVAL_LIVE_PACE_MS = '0';
    process.env.AI_PROCESSING_ENABLED = 'true';
    process.env.GEMINI_API_KEY = 'integrity-test-dummy-key';
    process.env.GEMINI_MODELS = 'gemini-2.5-flash';
    process.env.FEATURE_AI_RECEPTIONIST = 'false';
    delete process.env.CLINIC_NAME;
    delete process.env.CLINIC_PARKING_INFO;

    setUsageNamespace(null);
    delete process.env.AI_USAGE_NAMESPACE;
    setClock(createFakeClock('2026-12-05T13:20:00+07:00'));
    resetModelsCache();
    for (const key of Object.keys(circuitBreakers)) {
      circuitBreakers[key].failures = 0;
      circuitBreakers[key].openUntil = 0;
    }
    await seedGroundTruth();
  });

  function restoreEnvAfterTest() {
    if (origPace === undefined) delete process.env.EVAL_LIVE_PACE_MS;
    else process.env.EVAL_LIVE_PACE_MS = origPace;
    if (origModels === undefined) delete process.env.GEMINI_MODELS;
    else process.env.GEMINI_MODELS = origModels;
    if (origFeature === undefined) delete process.env.FEATURE_AI_RECEPTIONIST;
    else process.env.FEATURE_AI_RECEPTIONIST = origFeature;
    if (origClinicName === undefined) delete process.env.CLINIC_NAME;
    else process.env.CLINIC_NAME = origClinicName;
    if (origClinicParking === undefined) delete process.env.CLINIC_PARKING_INFO;
    else process.env.CLINIC_PARKING_INFO = origClinicParking;
    global.fetch = realFetch;
  }

  it('1. Reproduces & fixes .env FEATURE_AI_RECEPTIONIST=true + GEMINI_MODELS drift in both live and mock modes', async () => {
    const tmpDir = makeTmpDir();
    try {
      // Exact .env conditions that previously caused configChangedMidRun=true on b67b451
      process.env.FEATURE_AI_RECEPTIONIST = 'true';
      process.env.GEMINI_MODELS = 'gemini-3.5-flash-lite,gemini-3.5-flash';

      global.fetch = buildMockOffTopicFetch();
      const liveRun = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-env-repro-live',
        cases: miniOffCases,
        checkpointDir: tmpDir,
        silent: true,
        getGitState: cleanGitState(),
      });

      assert.equal(liveRun.configHashStart, liveRun.configHash);
      assert.equal(liveRun.configChangedMidRun, false);
      assert.equal(liveRun.dataSnapshotChangedMidRun, false);
      assert.deepEqual(liveRun.changedComponents, []);
      assert.equal(liveRun.liveRunValid, true);
      assert.equal(process.env.FEATURE_AI_RECEPTIONIST, 'true', 'Caller env must be restored in finally');
      assert.equal(
        process.env.GEMINI_MODELS,
        'gemini-3.5-flash-lite,gemini-3.5-flash',
        'Caller GEMINI_MODELS must be restored in finally',
      );

      // Mock mode also overrides GEMINI_MODELS='gemini-2.5-flash' -> must still start & end identically
      const mockRun = await evaluateScopeDataset({
        mode: 'mock',
        datasetName: 'unit-env-repro-mock',
        cases: miniOffCases.slice(0, 1),
        checkpointDir: tmpDir,
        silent: true,
        getGitState: cleanGitState(),
      });
      assert.equal(mockRun.configHashStart, mockRun.configHash);
      assert.equal(mockRun.configChangedMidRun, false);
      assert.deepEqual(mockRun.changedComponents, []);
      assert.equal(process.env.FEATURE_AI_RECEPTIONIST, 'true');
      assert.equal(process.env.GEMINI_MODELS, 'gemini-3.5-flash-lite,gemini-3.5-flash');
    } finally {
      restoreEnvAfterTest();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('2. Stability (4a): FakeClock advancement + runtime DB logs (ChatSession/AiUsage/ScopeMiss/UnansweredQuestion/DoctorShift) keep both hashes identical', async () => {
    const tmpDir = makeTmpDir();
    try {
      global.fetch = buildMockOffTopicFetch(async (callIdx) => {
        if (callIdx === 2) {
          // Simulate clock crossing midnight & multi-hour drift
          setClock(createFakeClock('2026-12-06T09:15:30+07:00'));

          // Simulate runtime DB writes produced during eval + future DoctorShift mutations
          await ChatSession.create({
            sessionId: 'external-session-noise',
            expiresAt: new Date('2026-12-07T00:00:00.000Z'),
          });
          await AiUsage.create({
            key: 'eval:2026-12-05',
            namespace: 'eval',
            purpose: 'eval:chat',
            date: '2026-12-05',
            count: 5,
          });
          await ScopeMiss.create({
            questionHash: 'abc123hash',
            redactedText: 'câu hỏi kiểm thử runtime',
            layer: 'LLM_FIRST_ORCHESTRATOR',
            intent: 'unclear',
          });
          await UnansweredQuestion.create({
            normalizedQuestion: 'cau hoi runtime',
            questionHash: 'uqhash123',
            sampleQuestion: 'câu hỏi runtime',
          });
          await DoctorShift.create({
            doctorId: 301,
            date: new Date('2026-12-07T00:00:00.000Z'),
            shift: 'AFTERNOON',
            startTime: '13:30',
            endTime: '17:00',
            isActive: true,
          });
          await DoctorShift.deleteMany({ doctorId: 301, shift: 'MORNING' });
        }
      });

      const run = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-clock-runtime-stability',
        cases: miniOffCases,
        checkpointDir: tmpDir,
        silent: true,
        getGitState: cleanGitState(),
      });

      assert.equal(run.configHashStart, run.configHash);
      assert.equal(run.dataSnapshotHashStart, run.dataSnapshotHash);
      assert.equal(run.configChangedMidRun, false);
      assert.equal(run.dataSnapshotChangedMidRun, false);
      assert.deepEqual(run.changedComponents, []);
      assert.equal(run.liveRunValid, true);
    } finally {
      restoreEnvAfterTest();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('3. Component breakdown & sensitivity (4b): static config mutations name exact changed component & are NEVER waived by --allow-dirty', async () => {
    const tmpDir = makeTmpDir();
    try {
      const baseDetails = computeEvalConfigDetails();
      assert.equal(baseDetails.hash, computeEvalConfigHash());
      const componentEntries = Object.entries(baseDetails.components);
      assert.ok(componentEntries.length >= 15);
      for (const [, hex] of componentEntries) {
        assert.match(hex, /^[a-f0-9]{64}$/, 'Component hashes must be SHA-256 hex digests (no raw secrets/values)');
        assert.notEqual(hex, 'missing');
      }
      const serializedComponents = JSON.stringify(baseDetails.components);
      assert.equal(serializedComponents.includes('integrity-test-dummy-key'), false);

      global.fetch = buildMockOffTopicFetch(async (callIdx) => {
        if (callIdx === 2) {
          process.env.CLINIC_NAME = 'Phòng khám Đã Đổi Tên Giữa Chừng';
        }
      });

      const mutatedRun = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-config-drift-allow-dirty',
        cases: miniOffCases,
        checkpointDir: tmpDir,
        silent: true,
        allowDirty: true,
        getGitState: () => ({ gitHead: 'b67b451', workingTreeDirty: true, dirtyFiles: ['dirty.js'] }),
      });

      assert.equal(mutatedRun.allowDirty, true);
      assert.equal(mutatedRun.configChangedMidRun, true);
      assert.deepEqual(mutatedRun.changedComponents, ['clinicStaticConfig']);
      assert.equal(mutatedRun.liveRunValid, false, '--allow-dirty must NEVER waive mid-run config drift');
      assert.ok(
        mutatedRun.liveRunInvalidReasons.some(
          (r) => r.includes('configChangedMidRun') && r.includes('clinicStaticConfig'),
        ),
      );
      assert.equal(
        mutatedRun.liveRunInvalidReasons.some((r) => r.includes('workingTreeDirty=true')),
        false,
        '--allow-dirty waives only dirty tree, keeping exact reason concise',
      );
    } finally {
      restoreEnvAfterTest();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('4. Ground-truth DB snapshot sensitivity (4c): mid-run KnowledgeEntry / Specialty change flags INVALID with data:* component (even with --allow-dirty)', async () => {
    const tmpDir = makeTmpDir();
    try {
      const snapBefore = await computeEvalDataSnapshot();
      assert.equal(snapBefore.connected, true);

      await ScopeExampleCustom.updateOne({ id: 201 }, { $set: { text: 'bãi xe ở đâu vậy' } });
      const snapAfterEx = await computeEvalDataSnapshot();
      assert.notEqual(snapBefore.components.approvedCustomExamples, snapAfterEx.components.approvedCustomExamples);
      assert.equal(snapBefore.components.activeSpecialties, snapAfterEx.components.activeSpecialties);

      await User.updateOne({ id: 301 }, { $set: { consultationFee: 250000 } });
      const snapAfterDoc = await computeEvalDataSnapshot();
      assert.notEqual(snapBefore.components.activeDoctors, snapAfterDoc.components.activeDoctors);

      await seedGroundTruth();

      global.fetch = buildMockOffTopicFetch(async (callIdx) => {
        if (callIdx === 2) {
          await KnowledgeEntry.updateOne(
            { id: 101 },
            { $set: { answer: 'Bãi giữ xe thu phí mới 10.000đ/lượt.' } },
          );
          await Specialty.updateOne({ id: 1 }, { $set: { isEnable: false } });
        }
      });

      const dataDriftRun = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-data-drift-allow-dirty',
        cases: miniOffCases,
        checkpointDir: tmpDir,
        silent: true,
        allowDirty: true,
        getGitState: () => ({ gitHead: 'b67b451', workingTreeDirty: true, dirtyFiles: ['dirty.js'] }),
      });

      assert.equal(dataDriftRun.configChangedMidRun, false);
      assert.equal(dataDriftRun.dataSnapshotChangedMidRun, true);
      assert.ok(dataDriftRun.changedComponents.includes('data:activeKnowledgeEntries'));
      assert.ok(dataDriftRun.changedComponents.includes('data:activeSpecialties'));
      assert.equal(dataDriftRun.liveRunValid, false, '--allow-dirty must NEVER waive mid-run data snapshot drift');
      assert.ok(
        dataDriftRun.liveRunInvalidReasons.some(
          (r) => r.includes('dataSnapshotChangedMidRun') && r.includes('data:activeKnowledgeEntries'),
        ),
      );
    } finally {
      restoreEnvAfterTest();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('5. Report fields, console output, & start/end workingTreeDirty enforcement (4d)', async () => {
    const tmpDir = makeTmpDir();
    const origLog = console.log;
    const printedLines = [];
    try {
      console.log = (...args) => printedLines.push(args.map(String).join(' '));
      global.fetch = buildMockOffTopicFetch();

      let gitCall = 0;
      const dirtyEndRun = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-dirty-end-report',
        cases: miniOffCases.slice(0, 2),
        checkpointDir: tmpDir,
        silent: false,
        allowDirty: false,
        getGitState: () => {
          gitCall += 1;
          return gitCall === 1
            ? { gitHead: 'b67b451', workingTreeDirty: false, dirtyFiles: [] }
            : { gitHead: 'b67b451', workingTreeDirty: true, dirtyFiles: ['backend/src/late.js'] };
        },
      });
      console.log = origLog;

      assert.equal(dirtyEndRun.workingTreeDirtyStart, false);
      assert.deepEqual(dirtyEndRun.dirtyFilesStart, []);
      assert.equal(dirtyEndRun.workingTreeDirty, true);
      assert.equal(dirtyEndRun.workingTreeDirtyEnd, true);
      assert.deepEqual(dirtyEndRun.dirtyFiles, ['backend/src/late.js']);
      assert.equal(dirtyEndRun.liveRunValid, false);
      assert.ok(dirtyEndRun.liveRunInvalidReasons.some((r) => r.includes('workingTreeDirty=true')));

      // Clean at end but dirty at start -> still INVALID
      let startDirtyCall = 0;
      const dirtyStartRun = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-dirty-start-report',
        cases: miniOffCases.slice(0, 2),
        checkpointDir: tmpDir,
        silent: true,
        allowDirty: false,
        getGitState: () => {
          startDirtyCall += 1;
          return startDirtyCall === 1
            ? { gitHead: 'b67b451', workingTreeDirty: true, dirtyFiles: ['backend/src/early.js'] }
            : { gitHead: 'b67b451', workingTreeDirty: false, dirtyFiles: [] };
        },
      });
      assert.equal(dirtyStartRun.workingTreeDirtyStart, true);
      assert.deepEqual(dirtyStartRun.dirtyFilesStart, ['backend/src/early.js']);
      assert.equal(dirtyStartRun.workingTreeDirty, false);
      assert.equal(dirtyStartRun.liveRunValid, false);

      // Verify full JSON report payload schema & printed logs
      const reportJson = JSON.parse(fs.readFileSync(dirtyEndRun.reportPath, 'utf-8'));
      for (const field of [
        'configHashStart',
        'configHash',
        'configComponentsStart',
        'configComponentsEnd',
        'dataSnapshotHashStart',
        'dataSnapshotHash',
        'dataSnapshotComponentsStart',
        'dataSnapshotComponentsEnd',
        'dataSnapshotChangedMidRun',
        'changedComponents',
        'changedComponentDetails',
        'workingTreeDirtyStart',
        'dirtyFilesStart',
        'workingTreeDirty',
        'workingTreeDirtyEnd',
        'dirtyFiles',
        'dirtyFilesEnd',
      ]) {
        assert.ok(Object.prototype.hasOwnProperty.call(reportJson, field), `Report JSON missing ${field}`);
      }
      assert.equal(JSON.stringify(reportJson).includes('integrity-test-dummy-key'), false);

      const logDump = printedLines.join('\n');
      assert.ok(logDump.includes('[Eval Config Components Start]'));
      assert.ok(logDump.includes('[Eval Config Components End]'));
      assert.ok(logDump.includes('[Eval Data Snapshot Components Start]'));
      assert.ok(logDump.includes('[Eval Data Snapshot Components End]'));
      assert.ok(logDump.includes('[Changed Components]'));
      assert.equal(logDump.includes('integrity-test-dummy-key'), false);
    } finally {
      console.log = origLog;
      restoreEnvAfterTest();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('6. --resume enforcement (4e): rejects gitHead, configHash, datasetHash, dataSnapshotHash, or dirty mismatches and resumes when identical', async () => {
    const tmpDir = makeTmpDir();
    try {
      let stopCall = 0;
      global.fetch = async () => {
        stopCall += 1;
        if (stopCall === 1) return buildMockOffTopicFetch()();
        return {
          ok: false,
          status: 429,
          text: async () => '{"error":{"message":"GenerateRequestsPerDayPerProjectPerModel-FreeTier exceeded"}}',
        };
      };

      const stopped = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-resume-integrity',
        cases: miniOffCases,
        checkpointDir: tmpDir,
        silent: true,
        getGitState: cleanGitState('commit111'),
      });
      assert.ok(stopped.checkpointFile && fs.existsSync(stopped.checkpointFile));

      const cpJson = JSON.parse(fs.readFileSync(stopped.checkpointFile, 'utf-8'));
      assert.ok(cpJson.dataSnapshotHash);
      assert.ok(cpJson.dataSnapshotComponentsStart);

      global.fetch = buildMockOffTopicFetch();

      // (a) datasetHash mismatch -> reject
      await assert.rejects(
        () =>
          evaluateScopeDataset({
            mode: 'live',
            datasetName: 'unit-resume-integrity',
            cases: miniOffCases.slice(0, 2),
            checkpointDir: tmpDir,
            resume: true,
            silent: true,
            getGitState: cleanGitState('commit111'),
          }),
        /dataset hash/,
      );

      // (b) dataSnapshotHash mismatch -> reject
      await KnowledgeEntry.updateOne({ id: 101 }, { $set: { answer: 'Thay đổi trước khi resume' } });
      await assert.rejects(
        () =>
          evaluateScopeDataset({
            mode: 'live',
            datasetName: 'unit-resume-integrity',
            cases: miniOffCases,
            checkpointDir: tmpDir,
            resume: true,
            silent: true,
            getGitState: cleanGitState('commit111'),
          }),
        /dataSnapshotHash/,
      );

      // Restore ground-truth data & resume cleanly
      await KnowledgeEntry.updateOne(
        { id: 101 },
        { $set: { answer: 'Bãi giữ xe máy tầng trệt phục vụ miễn phí cho khách đến khám.' } },
      );

      let resumedCalls = 0;
      global.fetch = buildMockOffTopicFetch(() => {
        resumedCalls += 1;
      });
      const resumed = await evaluateScopeDataset({
        mode: 'live',
        datasetName: 'unit-resume-integrity',
        cases: miniOffCases,
        checkpointDir: tmpDir,
        resume: true,
        silent: true,
        getGitState: cleanGitState('commit111'),
      });
      assert.equal(resumedCalls, 2, 'Should run only the remaining 2 cases after resuming 1 completed case');
      assert.equal(resumed.liveRunValid, true);
      assert.equal(resumed.evaluatedCount, 3);
      assert.equal(fs.existsSync(stopped.checkpointFile), false, 'Checkpoint should clean up after full resume');
    } finally {
      restoreEnvAfterTest();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
