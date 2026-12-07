// agent-usage.js: Codex rate_limits -> panel limits; latest report wins; unknown provider refused.
const assert = require('node:assert/strict');
const u = require('../agent-usage');

const rl = { primary: { used_percent: 21.4, window_minutes: 300, resets_at: 1796577295 }, secondary: { used_percent: 75, window_minutes: 10080, resets_at: 1797164095 }, plan_type: 'plus', rate_limit_reached_type: null };
assert.deepEqual(u.codexLimits(rl), { plan: 'ChatGPT Plus · Codex', limits: [
  { name: '5-hour limit', percent: 21, resetsAt: 1796577295000, limited: false },
  { name: 'Weekly', percent: 75, resetsAt: 1797164095000, limited: false },
] });
assert.equal(u.codexLimits({}), null);
assert.equal(u.codexLimits({ primary: { used_percent: 'x' } }), null);
// A limit hit is flagged on the full window only.
const hit = u.codexLimits({ ...rl, primary: { ...rl.primary, used_percent: 100 }, rate_limit_reached_type: 'primary' });
assert.deepEqual(hit.limits.map(l => l.limited), [true, false]);

(async () => {
  u._reset();
  u.noteCodex(rl, 2000);
  u.noteCodex({ ...rl, primary: { ...rl.primary, used_percent: 5 } }, 1000); // older report does not overwrite
  const got = await u.agentUsage('codex');
  assert.equal(got.limits[0].percent, 21);
  assert.equal(got.asOf, 2000);
  await assert.rejects(u.agentUsage('claude'), /No plan usage/);
  console.log('agent usage tests passed');
})().catch(e => { console.error(e); process.exit(1); });
