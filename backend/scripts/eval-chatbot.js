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

  const evalPath = path.join(__dirname, '../tests/chatbot-eval.json');
  const cases = JSON.parse(fs.readFileSync(evalPath, 'utf-8'));

  let passed = 0;
  let failed = 0;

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

    if (ok) {
      passed += 1;
      console.log(`✅ [${item.id}] (${item.category}) PASS -> intent=${res.intent}`);
    } else {
      failed += 1;
      console.log(`❌ [${item.id}] (${item.category}) FAIL -> intent=${res.intent}, urgency=${res.urgency}`);
    }
  }

  console.log(`\n=== EVAL SUMMARY: ${passed}/${cases.length} passed, ${failed} failed ===`);
  await disconnectDB();
  process.exit(failed > 0 ? 1 : 0);
}

runEval().catch(async (err) => {
  console.error('Eval runner error:', err);
  await disconnectDB().catch(() => {});
  process.exit(1);
});
