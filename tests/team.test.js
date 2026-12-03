// team.js: one teamId, parent = Orchestrator, per-member model, name collisions, unknown preset.
const assert = require('node:assert/strict');
const { createTeam, handleHttp } = require('../team');
const { assignmentText } = require('../agent-session-guide');

const sessions = new Map([['x', { name: 'Dev', projectId: 'p1' }]]);
const calls = [];
const api = { getSessions: () => sessions, createProgrammatic: o => { calls.push(o); const id = `id${calls.length}`; sessions.set(id, { name: o.name, projectId: o.projectId }); return { id }; } };

const r = createTeam({ preset: 'coding', projectId: 'p1', cwd: '/tmp' }, api, {});
assert.equal(r.members.length, 4);
const claudeCalls = calls.filter(c => c.presetId === 'claude-code');
assert.ok(calls.every(c => c.details.teamId === r.teamId && c.cwd === '/tmp'));
assert.ok(claudeCalls.every(c => c.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW === '200000'));
// Helper: an OpenCode session with no Claude flags, briefed as a helper
assert.deepEqual([calls[3].presetId, calls[3].args, calls[3].details.role], ['opencode', ['--standalone', '--auto'], 'Helper']);
assert.match(calls[3].env.OPENCODE_CONFIG, /team-opencode\.json$/);
assert.equal(JSON.parse(require('fs').readFileSync(calls[3].env.OPENCODE_CONFIG, 'utf8')).mcp['aws-mcp'].enabled, false);
assert.match(assignmentText('id4', { details: calls[3].details }), /Role guidance: Helper on this team/);
assert.equal(calls[0].details.parentSessionId, null);
assert.ok(calls.slice(1).every(c => c.details.parentSessionId === 'id1'));
assert.deepEqual(claudeCalls.map(c => c.args[1]), ['opus', 'sonnet', 'sonnet']);
assert.equal(r.members[1].name, `Dev ${r.teamId.slice(-4)}`); // "Dev" already taken in p1
assert.equal(r.members[2].name, 'Dev 2');
assert.throws(() => createTeam({ preset: 'nope' }, api, {}), /Unknown team preset/);
assert.match(assignmentText('id1', { details: calls[0].details }), /Role guidance: You lead this team/);
assert.match(assignmentText('id2', { details: calls[1].details }), /Role guidance: Builder on this team/);
// Specialist presets: persona appended to the system prompt, frontmatter stripped; Orchestrator has none.
calls.length = 0;
const hw = createTeam({ preset: 'hardware', projectId: 'p2', cwd: '/tmp' }, api, {});
assert.deepEqual(hw.members.map(m => `${m.name}/${m.model}`), ['Orchestrator/opus', 'Volt/fable', 'Forge/sonnet']);
assert.ok(!calls[0].args.includes('--append-system-prompt'));
const sp = calls[1].args[calls[1].args.indexOf('--append-system-prompt') + 1];
assert.match(sp, /member of a CliDeck team/);
assert.ok(!sp.includes('\n---\n') && !sp.startsWith('---'));
calls.length = 0;
assert.equal(createTeam({ preset: 'marketing', projectId: 'p3', cwd: '/tmp' }, api, {}).members.length, 7);
const video = calls.at(-1).args; // Video: Opus, note in the system prompt without a persona
assert.equal(video[video.indexOf('--model') + 1], 'opus');
assert.match(video[video.indexOf('--append-system-prompt') + 1], /member of a CliDeck team[\s\S]*hyperframes/);
// OpenCode team: Opus Orchestrator, every member OpenCode on its own model; check roles briefed.
calls.length = 0;
const oc = createTeam({ preset: 'opencode', projectId: 'p4', cwd: '/tmp' }, api, {});
assert.deepEqual(oc.members.map(m => m.name), ['Orchestrator', 'Builder', 'Reviewer', 'Tester', 'Vision']);
assert.deepEqual([calls[0].presetId, calls[0].args[1]], ['claude-code', 'opus']);
assert.ok(calls.slice(1).every(c => c.presetId === 'opencode' && c.args.includes('--auto') && /team-opencode\.json$/.test(c.env.OPENCODE_CONFIG)));
assert.deepEqual(calls.slice(1).map(c => c.args[c.args.indexOf('-m') + 1]), ['opencode-go/kimi-k3.1-pro', 'opencode-go/gpt-6-luna', 'opencode-go/glm-5.3-flash', 'opencode-go/gemini-4-argon']);
for (const [i, re] of [[2, /Role guidance: Reviewer/], [3, /Role guidance: Tester/], [4, /Role guidance: Vision checker/]]) assert.match(assignmentText(`id${i}`, { details: calls[i].details }), re);
// HTTP: --project opens in that project's folder without a caller session; errors are clean JSON.
(async () => {
  const call = async body => {
    const req = { socket: { remoteAddress: '127.0.0.1' }, async *[Symbol.asyncIterator]() { yield JSON.stringify(body); } };
    const out = {}; const res = { writeHead: st => { out.status = st; }, end: b => { out.body = JSON.parse(b); } };
    await handleHttp(req, res, api, () => ({ projects: [{ id: 'pid9', name: 'IoT Relay', path: '/tmp/iot' }] }));
    return out;
  };
  calls.length = 0;
  const ok = await call({ preset: 'hardware', project: 'iot relay' });
  assert.equal(ok.status, 200);
  assert.ok(calls.every(c => c.projectId === 'pid9' && c.cwd === '/tmp/iot'));
  assert.equal((await call({ preset: 'coding', project: 'nope' })).status, 404);
  assert.equal((await call({ preset: 'coding' })).status, 404); // no caller, no project
  console.log('team tests passed');
})().catch(e => { console.error(e); process.exit(1); });
