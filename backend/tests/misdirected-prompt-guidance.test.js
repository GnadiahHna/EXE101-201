const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { CORE_FINAL_ANSWER_FEW_SHOTS } = require('../src/services/aiReceptionist/orchestrator.service');

describe('Misdirected / connection-test short message guidance (se-unc-018)', () => {
  it('includes an unclear/clarify_scope few-shot for misdirected short messages in CORE_FINAL_ANSWER_FEW_SHOTS', () => {
    const misdirectedShot = (CORE_FINAL_ANSWER_FEW_SHOTS || []).find(
      (item) =>
        item?.step1_call?.name === 'final_answer' &&
        item?.step1_call?.args?.scope === 'unclear' &&
        item?.step1_call?.args?.intent === 'clarify_scope' &&
        item?.step1_call?.args?.offTopicPartPresent === false,
    );

    assert.ok(
      misdirectedShot,
      'Expected CORE_FINAL_ANSWER_FEW_SHOTS to include an unclear/clarify_scope few-shot for misdirected short messages',
    );
  });

  it('includes self-written misdirected/connection-test regression variants in scope-regression.json', () => {
    const regPath = path.resolve(__dirname, 'scope-regression.json');
    const items = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    assert.ok(Array.isArray(items) && items.length >= 36);

    const added = items.filter((c) => ['reg-34', 'reg-35', 'reg-36'].includes(c.id));
    assert.equal(added.length, 3);
    for (const item of added) {
      assert.equal(item.expectedScope, 'UNCLEAR');
      assert.ok(Array.isArray(item.acceptedIntents) && item.acceptedIntents.includes('clarify_scope'));
      assert.equal(item.allowGreetingOrHumanIfNoClaims, true);
    }
  });
});
