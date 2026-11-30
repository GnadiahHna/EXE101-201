/**
 * Live Gemini Evaluation Runner for AI Receptionist & Triage (`npm run eval:chat`).
 * Requires real GEMINI_API_KEY and running MongoDB. Not intended to run in CI.
 */
const fs = require('fs');
const path = require('path');
const { connectDB, disconnectDB } = require('../src/config/db');
const { configService } = require('../src/config/config.service');
const chatbotService = require('../src/services/chatbot.service');
const { seedDemoKnowledge } = require('../src/seed/seedKnowledge');

async function runEval() {
  if (!configService.geminiApiKey) {
    console.error('❌ Thiếu GEMINI_API_KEY trong biến môi trường để chạy live eval (`npm run eval:chat`).');
    process.exit(1);
  }

  process.env.FEATURE_AI_RECEPTIONIST = 'true';
  await connectDB();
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
  console.log(`\n=== EVAL SUMMARY (live=${configService.aiProcessingEnabled}): ${passed}/${cases.length} passed, ${failed} failed ===`);
  await disconnectDB();
  process.exit(failed > 0 ? 1 : 0);
}

runEval().catch(async (err) => {
  console.error('Eval runner error:', err);
  await disconnectDB().catch(() => {});
  process.exit(1);
});
