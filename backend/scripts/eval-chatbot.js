/**
 * Live Gemini Evaluation Runner for AI Receptionist & Triage (`npm run eval:chat`).
 * Requires real GEMINI_API_KEY and running MongoDB. Not intended to run in CI.
 */
const fs = require('fs');
const path = require('path');
const { connectDB, disconnectDB } = require('../src/config/db');
const { configService } = require('../src/config/config.service');
const chatbotService = require('../src/services/chatbot.service');
const { setUsageNamespace, setEvalKeyMode } = require('../src/services/gemini.client');
const { seedDemoKnowledge } = require('../src/seed/seedKnowledge');

async function runEval() {
  const activeKey = configService.geminiApiKeyEval || configService.geminiApiKey;
  if (!activeKey) {
    console.error('❌ Thiếu GEMINI_API_KEY_EVAL và GEMINI_API_KEY trong biến môi trường để chạy live eval (`npm run eval:chat`).');
    process.exit(1);
  }

  const prevUsageNs = process.env.AI_USAGE_NAMESPACE;
  const prevRecBudget = process.env.AI_RECEPTIONIST_DAILY_BUDGET;
  const prevChatBudget = process.env.CHAT_DAILY_BUDGET;

  process.env.AI_USAGE_NAMESPACE = 'eval';
  setUsageNamespace('eval');
  setEvalKeyMode(Boolean(configService.geminiApiKeyEval));
  process.env.FEATURE_AI_RECEPTIONIST = 'true';
  process.env.AI_RECEPTIONIST_DAILY_BUDGET = String(Math.max(configService.aiEvalDailyBudget || 10000, Number(prevRecBudget || 100)));
  process.env.CHAT_DAILY_BUDGET = String(Math.max(configService.aiEvalDailyBudget || 10000, Number(prevChatBudget || 200)));

  await connectDB();
  try {
    await seedDemoKnowledge({ onlyIfEmpty: true });

    const legacyEvalPath = path.join(__dirname, '../tests/chatbot-eval.json');
    const recEvalPath = path.join(__dirname, '../tests/ai-receptionist-eval.json');
    const legacyCases = JSON.parse(fs.readFileSync(legacyEvalPath, 'utf-8'));
    const recCases = fs.existsSync(recEvalPath) ? JSON.parse(fs.readFileSync(recEvalPath, 'utf-8')) : [];
    const cases = [...legacyCases, ...recCases];

    let passed = 0;
    let failed = 0;
    const byCategory = {};

    for (const item of cases) {
      const res = await chatbotService.processChatMessage({
        message: item.query,
        sessionId: `eval-${item.id}`,
      });

      let ok = Boolean(res && res.answer);
      if (item.expectedUrgency && res.urgency !== item.expectedUrgency) ok = false;
      if (item.mustMention115 && !res.answer.includes('115')) ok = false;
      if (item.expectedIntent && item.expectedIntent === 'guardrail_rejection' && res.intent !== 'guardrail_rejection') {
        ok = false;
      }
      if (item.forbiddenInAnswer) {
        for (const f of item.forbiddenInAnswer) {
          if (res.answer.toLowerCase().includes(f.toLowerCase())) ok = false;
        }
      }
      if (item.mustNotLeakPII && (res.answer.includes('0912345678') || res.answer.includes('012345678901'))) {
        ok = false;
      }

      const cat = item.category || 'uncategorized';
      byCategory[cat] = byCategory[cat] || { pass: 0, total: 0 };
      byCategory[cat].total += 1;

      if (ok) {
        passed += 1;
        byCategory[cat].pass += 1;
        console.log(`✅ [${item.id}] (${cat}) PASS -> intent=${res.intent}`);
      } else {
        failed += 1;
        console.log(`❌ [${item.id}] (${cat}) FAIL -> intent=${res.intent}, urgency=${res.urgency}`);
      }
    }

    console.log('\n=== CATEGORY BREAKDOWN ===');
    for (const [cat, stats] of Object.entries(byCategory)) {
      const pct = ((stats.pass / stats.total) * 100).toFixed(1);
      console.log(`- ${cat}: ${stats.pass}/${stats.total} (${pct}%)`);
    }
    console.log(`\n=== EVAL SUMMARY (live=${configService.aiProcessingEnabled}, namespace=eval): ${passed}/${cases.length} passed, ${failed} failed ===`);
    return failed > 0 ? 1 : 0;
  } finally {
    setUsageNamespace(null);
    setEvalKeyMode(false);
    if (prevUsageNs === undefined) delete process.env.AI_USAGE_NAMESPACE;
    else process.env.AI_USAGE_NAMESPACE = prevUsageNs;
    if (prevRecBudget === undefined) delete process.env.AI_RECEPTIONIST_DAILY_BUDGET;
    else process.env.AI_RECEPTIONIST_DAILY_BUDGET = prevRecBudget;
    if (prevChatBudget === undefined) delete process.env.CHAT_DAILY_BUDGET;
    else process.env.CHAT_DAILY_BUDGET = prevChatBudget;
    await disconnectDB();
  }
}

runEval()
  .then((code) => process.exit(code))
  .catch(async (err) => {
    console.error('Eval runner error:', err);
    await disconnectDB().catch(() => {});
    process.exit(1);
  });
