// team.js: one teamId, parent = Orchestrator, per-member model, name collisions, unknown preset.
const assert = require('node:assert/strict');
const { createTeam, handleHttp, _setStandaloneCheck } = require('../team');
_setStandaloneCheck(true); // don't depend on the installed OpenCode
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
assert.deepEqual(oc.members.map(m => m.name), ['Orchestrator', 'Builder', 'Reviewer', 'Tester', 'Vision', 'Codex']);
assert.deepEqual([calls[0].presetId, calls[0].args[1]], ['claude-code', 'opus']);
// Codex backup: own model, high reasoning, auto-reviewed approvals so clideck ask never waits on a prompt
assert.deepEqual([calls[5].presetId, calls[5].details.role, calls[5].args], ['codex', 'Backup', ['-m', 'gpt-6-luna', '-c', 'model_reasoning_effort=high', '--approve-for-me', '-c', "projects.'/tmp'.trust_level=trusted"]]);
assert.match(assignmentText('id6', { details: calls[5].details }), /Role guidance: Backup on this team/);
assert.match(assignmentText('id1', { details: calls[0].details }), /Backup member \(Codex\)/);
calls.splice(5);
assert.ok(calls.slice(1).every(c => c.presetId === 'opencode' && c.args.includes('--auto') && /team-opencode\.json$/.test(c.env.OPENCODE_CONFIG)));
assert.deepEqual(calls.slice(1).map(c => c.args[c.args.indexOf('-m') + 1]), ['opencode-go/kimi-k3.1-pro', 'opencode-go/gpt-6-luna', 'opencode-go/glm-5.3-flash', 'opencode-go/gemini-4-argon']);
for (const [i, re] of [[2, /Role guidance: Reviewer/], [3, /Role guidance: Tester/], [4, /Role guidance: Vision checker/]]) assert.match(assignmentText(`id${i}`, { details: calls[i].details }), re);
// OpenCode without --standalone (1.x): the flag is dropped so members start, the rest is kept.
calls.length = 0;
_setStandaloneCheck(false);
createTeam({ preset: 'opencode', projectId: 'p5', cwd: '/tmp' }, api, {});
assert.ok(calls.slice(1, 5).every(c => !c.args.includes('--standalone') && c.args.includes('--auto') && c.args.includes('-m')));
_setStandaloneCheck(true);
// team add: Codex joins an already-open team under its Orchestrator; duplicate role and no team are refused.
{
  const { addMember } = require('../team');
  const old = new Map([['lead', { name: 'Orchestrator', projectId: 'p9', cwd: '/pos', details: { teamId: 'opencode-69b3', role: 'Orchestrator', parentSessionId: null } }],
    ['b', { name: 'Builder', projectId: 'p9', details: { teamId: 'opencode-69b3', role: 'Dev', parentSessionId: 'lead' } }]]);
  const made = [];
  const api2 = { getSessions: () => old, createProgrammatic: o => { made.push(o); old.set('cx', { name: o.name, projectId: o.projectId, details: o.details }); return { id: 'cx' }; } };
  const added = addMember({ member: 'Codex', projectId: 'p9' }, api2, {});
  assert.deepEqual([added.teamId, added.members[0].role, made[0].presetId, made[0].cwd, made[0].details.parentSessionId], ['opencode-69b3', 'Backup', 'codex', '/pos', 'lead']);
  assert.ok(made[0].args.includes("projects.'/pos'.trust_level=trusted"));
  // The user's Codex command already bypasses approvals: --approve-for-me would make Codex exit at once.
  old.delete('cx');
  addMember({ member: 'Codex', projectId: 'p9' }, api2, { commands: [{ presetId: 'codex', command: 'codex --dangerously-bypass-approvals-and-sandbox' }] });
  assert.ok(made[0].args.includes('--approve-for-me') && !made[1].args.includes('--approve-for-me'));
  assert.throws(() => addMember({ member: 'codex', projectId: 'p9' }, api2, {}), /already has a Backup/);
  assert.throws(() => addMember({ member: 'codex', projectId: 'nope' }, api2, {}), /No open team Orchestrator/);
  assert.throws(() => addMember({ member: 'ghost', projectId: 'p9' }, api2, {}), /Unknown member/);
  // API member: the Agent SDK runner on the user's API key, with the member note and model flags.
  made.length = 0;
  const viaApi = addMember({ member: 'api', projectId: 'p9' }, api2, {});
  assert.deepEqual([viaApi.members[0].role, made[0].presetId, made[0].details.parentSessionId], ['API', 'claude-api', 'lead']);
  assert.deepEqual(made[0].args.slice(0, 3), ['--model', 'claude-sonnet-5-5', '--append-system-prompt']);
  // The guide goes after the api-agent subcommand and merges into the member note's flag.
  const { withCliDeckGuide } = require('../agent-session-guide');
  const parts = withCliDeckGuide(['clideck', 'api-agent', ...made[0].args], 'claude-api', 'ASSIGN');
  assert.deepEqual(parts.slice(0, 4), ['clideck', 'api-agent', '--model', 'claude-sonnet-5-5']);
  assert.equal(parts.filter(p => p === '--append-system-prompt').length, 1);
  assert.ok(parts[parts.length - 1].includes('CliDeck session guide') && parts[parts.length - 1].endsWith('ASSIGN'));
  assert.ok(withCliDeckGuide(['clideck', 'api-agent'], 'claude-api').slice(0, 3).join(' ') === 'clideck api-agent --append-system-prompt');
  // --model picks the API member's model (short name or full id); other members refuse it, bad names are refused.
  for (const [want, id] of [['opus', 'claude-opus-5-5'], ['Haiku', 'claude-haiku-5-5'], ['claude-fable-5-2', 'claude-fable-5-2']]) {
    old.delete('cx'); made.length = 0;
    const r = addMember({ member: 'api', projectId: 'p9', model: want }, api2, {});
    assert.deepEqual([r.members[0].model, made[0].args.slice(0, 2)], [id, ['--model', id]]);
  }
  old.delete('cx');
  assert.throws(() => addMember({ member: 'api', projectId: 'p9', model: 'gpt-6' }, api2, {}), /Unknown model/);
  assert.throws(() => addMember({ member: 'codex', projectId: 'p9', model: 'opus' }, api2, {}), /only for the api member/);
  made.length = 0; addMember({ member: 'api', projectId: 'p9' }, api2, {}); // the default stays Sonnet after a --model add
  assert.equal(made[0].args[1], 'claude-sonnet-5-5');
}
calls.length = 0; // lowcost: Sonnet lead, two OpenCode builders on different cheap models
const lc = createTeam({ preset: 'lowcost', projectId: 'p4', cwd: '/tmp' }, api, {});
assert.deepEqual(lc.members.map(m => `${m.name}/${m.model}`), ['Orchestrator/sonnet', 'Dev/deepseek-v4.1-flash', 'Dev 2/glm-5.3-flash', 'Dev 3/haiku']);
assert.deepEqual(calls.slice(1, 3).map(c => JSON.parse(require('fs').readFileSync(c.env.OPENCODE_CONFIG, 'utf8')).model), ['opencode-go/deepseek-v4.1-flash', 'opencode-go/glm-5.3-flash']);
assert.deepEqual([calls[3].presetId, calls[3].args.slice(0, 2)], ['claude-code', ['--model', 'haiku']]);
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
