/**
 * Dev/Demo CLI helper to reset today's `AiUsage` counters (`npm run ai-usage:reset-today`).
 *
 * Safety guards:
 *  - Refuses to run when `NODE_ENV === 'production'` (throws / exits non-zero).
 *  - Lists every matching record (key, purpose, namespace, count, budgetRejectedCount, googleQuotaDailyCount, totalTokens) BEFORE deletion.
 *  - Requires explicit confirmation (`--yes` / `-y`, or typing `yes`/`y` on interactive TTY).
 */
const readline = require('readline');
const { configService } = require('../src/config/config.service');
const { clock } = require('../src/services/clock.service');
const { toClinicDateString } = require('../src/utils/timezone');

function promptInteractiveConfirm(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(question, (answer) => {
      rl.close();
      const norm = String(answer || '').trim().toLowerCase();
      resolve(norm === 'yes' || norm === 'y');
    });
  });
}

function buildTodayAiUsageFilter(todayStr, { includeEval = false } = {}) {
  if (includeEval) {
    return { date: todayStr };
  }
  return {
    date: todayStr,
    $and: [
      { $or: [{ namespace: 'app' }, { namespace: { $exists: false } }] },
      { purpose: { $not: /^eval:/ } },
      { key: { $not: /^eval:/ } },
    ],
  };
}

function formatAiUsageRow(doc) {
  const ns = doc.namespace || 'app';
  const budgetRej = Number(doc.budgetRejectedCount || 0);
  const googleDaily = Number(doc.googleQuotaDailyCount || 0);
  const googleRpm = Number(doc.googleQuotaRpmCount || 0);
  return (
    `  - key="${doc.key}" | namespace=${ns} | purpose=${doc.purpose} | date=${doc.date} | ` +
    `count=${Number(doc.count || 0)} | budgetRejected=${budgetRej} | googleDaily429=${googleDaily} | ` +
    `googleRpm429=${googleRpm} | tokens=${Number(doc.totalTokens || 0)}`
  );
}

async function resetTodayAiUsage({
  AiUsageModel = null,
  timeZone = configService.clinicTimeZone || 'Asia/Ho_Chi_Minh',
  now = null,
  yes = false,
  includeEval = false,
  isProduction = configService.isProduction || process.env.NODE_ENV === 'production',
  confirmFn = null,
  isTTY = Boolean(process.stdin && process.stdin.isTTY),
  out = console,
} = {}) {
  if (isProduction) {
    const msg =
      '❌ Từ chối chạy ai-usage:reset-today trong môi trường production (NODE_ENV=production). Lệnh này chỉ dành cho dev/demo.';
    out.error(msg);
    const err = new Error('AI_USAGE_RESET_FORBIDDEN_IN_PRODUCTION');
    err.code = 'AI_USAGE_RESET_FORBIDDEN_IN_PRODUCTION';
    throw err;
  }

  const Model = AiUsageModel || require('../src/models').AiUsage;
  const todayStr = toClinicDateString(now || clock.now(), timeZone);
  const filter = buildTodayAiUsageFilter(todayStr, { includeEval });

  const docs = await Model.find(filter).sort({ key: 1 }).lean();

  out.log(
    `\n📋 Kiểm tra bộ đếm AiUsage hôm nay (${todayStr}, TZ=${timeZone}, scope=${includeEval ? 'ALL (app+eval)' : 'app'}): tìm thấy ${docs.length} bản ghi.`,
  );
  for (const doc of docs) {
    out.log(formatAiUsageRow(doc));
  }

  if (docs.length === 0) {
    out.log('ℹ️ Không có bản ghi AiUsage nào cần xóa cho hôm nay.');
    return {
      ok: true,
      date: todayStr,
      timeZone,
      includeEval,
      matchedCount: 0,
      deletedCount: 0,
      cancelled: false,
      requiresConfirmation: false,
      docs: [],
    };
  }

  let confirmed = Boolean(yes);
  if (!confirmed) {
    if (typeof confirmFn === 'function') {
      confirmed = Boolean(await confirmFn(docs, todayStr));
    } else if (isTTY) {
      confirmed = await promptInteractiveConfirm(
        `\n⚠️ Bạn có chắc muốn XÓA ${docs.length} bản ghi AiUsage ở trên không? Nhập "yes" (hoặc "y") để xác nhận: `,
      );
    } else {
      out.log(
        '\n⚠️ Chưa có xác nhận xóa (non-TTY). Không xóa bản ghi nào. Chạy lại với `--yes` để thực thi: `npm run ai-usage:reset-today -- --yes`.',
      );
      return {
        ok: false,
        date: todayStr,
        timeZone,
        includeEval,
        matchedCount: docs.length,
        deletedCount: 0,
        cancelled: true,
        requiresConfirmation: true,
        docs,
      };
    }
  }

  if (!confirmed) {
    out.log('🚫 Đã hủy thao tác reset AiUsage. Không có bản ghi nào bị xóa.');
    return {
      ok: true,
      date: todayStr,
      timeZone,
      includeEval,
      matchedCount: docs.length,
      deletedCount: 0,
      cancelled: true,
      requiresConfirmation: false,
      docs,
    };
  }

  const delRes = await Model.deleteMany(filter);
  const deletedCount = Number(delRes?.deletedCount || 0);
  out.log(`✅ Đã xóa ${deletedCount} bản ghi AiUsage của ngày ${todayStr}.`);

  return {
    ok: true,
    date: todayStr,
    timeZone,
    includeEval,
    matchedCount: docs.length,
    deletedCount,
    cancelled: false,
    requiresConfirmation: false,
    docs,
  };
}

async function runCli(argv = process.argv.slice(2)) {
  const args = new Set(argv);
  const yes = args.has('--yes') || args.has('-y');
  const includeEval = args.has('--include-eval');

  if (configService.isProduction || process.env.NODE_ENV === 'production') {
    console.error(
      '❌ Từ chối chạy ai-usage:reset-today trong môi trường production (NODE_ENV=production). Lệnh này chỉ dành cho dev/demo.',
    );
    return 1;
  }

  const { connectDB, disconnectDB } = require('../src/config/db');
  await connectDB();
  try {
    const result = await resetTodayAiUsage({ yes, includeEval });
    return result.ok ? 0 : 1;
  } finally {
    await disconnectDB().catch(() => {});
  }
}

if (require.main === module) {
  runCli()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('❌ Lỗi khi reset AiUsage hôm nay:', err.message || err);
      process.exit(1);
    });
}

module.exports = {
  resetTodayAiUsage,
  buildTodayAiUsageFilter,
  formatAiUsageRow,
  runCli,
};
