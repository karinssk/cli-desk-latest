// `clideck team create <preset>`: opens a full agent team (one teamId, roles, parent = Orchestrator) in one call.
// Long-running specialists get their own CliDeck sessions; short jobs (planning, review, test) run as the
// Orchestrator's Claude Code subagents, which start fresh and return only a summary (cheaper).
const crypto = require('crypto');
const { sendJson, isLoopback } = require('./http-util');
const { detailsOf } = require('./session-details');

const fs = require('fs');
const { join } = require('path');

// OpenCode member: model and "no AWS MCP" come from its own config file (OpenCode has no --model flag).
const openCode = (model, file) => ({ presetId: 'opencode', model, args: ['--standalone', '--auto'], env: { OPENCODE_CONFIG: join(__dirname, file) } });
// Members with a persona get it as an appended system prompt (personas copied from the AI Agency bot).
const PRESETS = {
  coding: [
    { name: 'Orchestrator', role: 'Orchestrator', model: 'opus' },
    { name: 'Dev', role: 'Dev', model: 'sonnet' },
    { name: 'Dev 2', role: 'Dev', model: 'sonnet' },
    // Cheaper models for easy tasks and overflow. --standalone: its own server, so team-opencode.json (model, no AWS MCP)
    // applies to this session only; --auto: no permission prompts blocking clideck ask.
    { name: 'Helper', role: 'Helper', ...openCode('deepseek-v4.1-flash', 'team-opencode.json') },
  ],
  // Cheap coding: Sonnet leads, OpenCode Go flash models write the code (OpenCode plan, not Claude quota).
  lowcost: [
    { name: 'Orchestrator', role: 'Orchestrator', model: 'sonnet' },
    { name: 'Dev', role: 'Helper', ...openCode('deepseek-v4.1-flash', 'team-opencode.json') },
    { name: 'Dev 2', role: 'Helper', ...openCode('glm-5.3-flash', 'team-opencode-glm.json') },
    { name: 'Dev 3', role: 'Dev', model: 'haiku' }, // fallback only: uses the Claude quota
  ],
  hardware: [
    { name: 'Orchestrator', role: 'Orchestrator', model: 'opus' },
    { name: 'Volt', role: 'Electronics', model: 'fable', effort: 'high', persona: 'engineering-electronics-pcb-engineer',
      note: 'Before delivering a schematic or PCB meant for fabrication: run KiCad ERC/DRC, then have a fresh reviewer subagent (model fable) check it, and fix what it finds (at most 2 rounds). Check every part number and pinout against its datasheet.' },
    { name: 'Forge', role: 'Mechanical', model: 'sonnet', persona: 'engineering-mechanical-3d-designer' },
  ],
  marketing: [
    { name: 'Orchestrator', role: 'Orchestrator', model: 'opus' },
    { name: 'Growth', role: 'Growth', model: 'sonnet', persona: 'marketing-growth-hacker' },
    { name: 'Content', role: 'Content', model: 'sonnet', persona: 'marketing-content-creator' },
    { name: 'Social', role: 'Social', model: 'sonnet', persona: 'marketing-social-media-strategist' },
    { name: 'SEO', role: 'SEO', model: 'sonnet', persona: 'marketing-seo-specialist' },
    { name: 'TikTok', role: 'TikTok', model: 'sonnet', persona: 'marketing-tiktok-strategist' },
    { name: 'Video', role: 'Video', model: 'opus',
      note: 'You are the video editor. Build and edit videos with the hyperframes skills (hyperframes, hyperframes-cli, hyperframes-registry) and get music, voiceover, images, captions and colour grades with media-use (palmier-color-grading and ugc-editing for UGC). Take the script and format from Content/TikTok/Social via the Orchestrator. Illustrate what the script talks about (a line about a door gets door images or clips): get each asset with media-use resolve first; if it has nothing good, search with Chrome (claude-in-chrome; the user allowed searching and downloading) on free-license sites such as Pexels, Unsplash, Pixabay and Wikimedia Commons, download into assets/, and log the source URL and licence of every file in assets/CREDITS.md. Never use watermarked, stock-preview or unlicensed images from general web search. Before delivering, look at sample frames of the render yourself and fix timing, cuts, captions and audio levels; deliver the rendered file with an ATTACH line.' },
  ],
  // Claude Opus leads; every member is OpenCode on its own model (-m), so only the Orchestrator uses Claude quota.
  // The Reviewer is a different model family from the Builder so it does not share the Builder's blind spots.
  opencode: [
    { name: 'Orchestrator', role: 'Orchestrator', model: 'opus' },
    opencodeMember('Builder', 'Dev', 'kimi-k3.1-pro'),
    opencodeMember('Reviewer', 'Reviewer', 'gpt-6-luna'),
    opencodeMember('Tester', 'Tester', 'glm-5.3-flash'),
    opencodeMember('Vision', 'Vision', 'gemini-4-argon'),
    // Backup on the ChatGPT plan's quota: takes over an OpenCode member's slice while OpenCode Go is at its usage limit.
    // --approve-for-me: approvals go to Codex's auto-review in the workspace-write sandbox, so clideck ask is not blocked.
    { name: 'Codex', role: 'Backup', presetId: 'codex', model: 'gpt-6-luna', args: ['-m', 'gpt-6-luna', '-c', 'model_reasoning_effort=high', '--approve-for-me'] },
  ],
};
function opencodeMember(name, role, model) {
  return { name, role, presetId: 'opencode', model, args: ['--standalone', '--auto', '-m', `opencode-go/${model}`], env: { OPENCODE_CONFIG: join(__dirname, 'team-opencode.json') } };
}
// Older OpenCode builds (1.x) have no --standalone and print help and exit when given it, so a member never
// starts. Drop the flag when the installed OpenCode does not list it; rechecked every 10 minutes after upgrades.
let standaloneCheck = { at: 0, ok: true };
function opencodeHasStandalone() {
  if (Date.now() - standaloneCheck.at < 600000) return standaloneCheck.ok;
  const r = require('child_process').spawnSync('opencode --help', { shell: true, encoding: 'utf8', timeout: 15000, windowsHide: true });
  const help = `${r.stdout || ''}${r.stderr || ''}`;
  standaloneCheck = { at: Date.now(), ok: !/--model/.test(help) || /--standalone/.test(help) }; // unreadable help: keep the flag
  return standaloneCheck.ok;
}
const opencodeArgs = args => (args || []).filter(a => a !== '--standalone' || opencodeHasStandalone());
// Codex asks "trust this folder?" on its first run in a folder; a clideck ask typed into that prompt answers it and
// Codex quits. The user opened the team in this folder, so trust it for this session only (not written to config.toml).
const codexTrust = cwd => cwd ? ['-c', `projects.'${String(cwd).replace(/'/g, '')}'.trust_level=trusted`] : [];
const MEMBER_NOTE ='You are a member of a CliDeck team. Take tasks from your Orchestrator (your parent session), do only the brief, save deliverables as files in the working folder, and report what you made with ATTACH lines. Ask the Orchestrator if the brief is unclear. Never publish, post, send messages or spend money unless the brief says the user approved it.';
const persona = name => fs.readFileSync(join(__dirname, 'team-personas', `${name}.md`), 'utf8').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '').trim();

// Compact at 200K instead of growing to 1M: every tool turn re-reads the whole context.
const TEAM_ENV = { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' };

// Members you add to an open team with `clideck team add <name>` that are in no preset. API runs Claude through the
// Agent SDK on the user's Claude Console API key (~/.clideck/anthropic-api-key), so it spends API credit, not
// subscription quota.
const ADDONS = [
  { name: 'API', role: 'API', presetId: 'claude-api', model: 'claude-sonnet-5-5', args: ['--model', 'claude-sonnet-5-5', '--append-system-prompt', MEMBER_NOTE] },
];
// Models the API member can run: short names for the CLI and panel, or any full claude-* model id.
const API_MODELS = { sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', haiku: 'claude-haiku-5-5', fable: 'claude-fable-5-2' };
function apiModel(model) {
  const want = String(model || '').trim().toLowerCase();
  if (API_MODELS[want]) return API_MODELS[want];
  if (/^claude-[a-z0-9.-]+$/.test(want)) return want;
  throw Object.assign(new Error(`Unknown model "${model}". Use ${Object.keys(API_MODELS).join(', ')} or a full claude-* model id.`), { status: 400 });
}

// Claude members get model, effort and persona flags; other CLIs (OpenCode, Codex) keep their own args and get the
// role brief as their assignment.
// Codex refuses --approve-for-me next to --dangerously-bypass-approvals-and-sandbox (or --yolo) and exits at once:
// drop it when the user's Codex command in CliDeck already bypasses approvals.
const codexBypasses = cfg => (cfg?.commands || []).some(c => c.presetId === 'codex' && /--dangerously-bypass-approvals-and-sandbox|--yolo\b/.test(c.command || ''));
function launchOf(m, cwd, cfg) {
  if (!m.presetId) return { args: ['--model', m.model, ...(m.effort ? ['--effort', m.effort] : []), ...(m.persona || m.note ? ['--append-system-prompt', [MEMBER_NOTE, m.note, m.persona && persona(m.persona)].filter(Boolean).join('\n\n')] : [])], env: TEAM_ENV };
  return { args: m.presetId === 'codex' ? [...m.args.filter(a => a !== '--approve-for-me' || !codexBypasses(cfg)), ...codexTrust(cwd)] : opencodeArgs(m.args), env: m.env };
}

function createTeam({ preset = 'coding', projectId = null, cwd } = {}, sessionsApi, cfg) {
  const members = PRESETS[preset];
  if (!members) throw Object.assign(new Error(`Unknown team preset "${preset}". Presets: ${Object.keys(PRESETS).join(', ')}`), { status: 400 });
  const teamId = `${preset}-${crypto.randomBytes(2).toString('hex')}`;
  const taken = new Set([...sessionsApi.getSessions().values()].filter(s => (s.projectId || null) === projectId).map(s => String(s.name).toLowerCase()));
  const created = [];
  let parent = null;
  for (const m of members) {
    const name = taken.has(m.name.toLowerCase()) ? `${m.name} ${teamId.slice(-4)}` : m.name;
    const r = sessionsApi.createProgrammatic({ presetId: m.presetId || 'claude-code', name, projectId, cwd, ...launchOf(m, cwd, cfg),
      details: { teamId, role: m.role, parentSessionId: parent, currentTask: '' } }, cfg);
    if (r.error) throw Object.assign(new Error(`${name}: ${r.error}${created.length ? ` (already opened: ${created.map(c => c.name).join(', ')})` : ''}`), { status: 409 });
    created.push({ id: r.id, name, role: m.role, model: m.model });
    parent ||= r.id;
  }
  return { teamId, members: created };
}

// `clideck team add <member>`: adds one preset member (e.g. the Codex backup) under the Orchestrator of a team that
// is already open, so teams created before the member existed can use it without being rebuilt.
function addMember({ member, teamId, projectId = null, cwd, model } = {}, sessionsApi, cfg) {
  const pool = [...Object.values(PRESETS).flat(), ...ADDONS].filter(x => x.role !== 'Orchestrator');
  let m = pool.find(x => x.name.toLowerCase() === String(member || '').toLowerCase());
  if (!m) throw Object.assign(new Error(`Unknown member "${member}". Members: ${[...new Set(pool.map(x => x.name.toLowerCase()))].join(', ')}`), { status: 400 });
  if (model) { // only the API member picks its model when added; the others keep their preset's model
    if (m.presetId !== 'claude-api') throw Object.assign(new Error(`--model is only for the api member (${m.name} uses ${m.model})`), { status: 400 });
    const id = apiModel(model);
    m = { ...m, model: id, args: m.args.map((a, i, all) => all[i - 1] === '--model' ? id : a) };
  }
  const here = [...sessionsApi.getSessions().entries()].filter(([, s]) => (s.projectId || null) === projectId);
  const leads = here.filter(([, s]) => { const d = detailsOf(s); return d.role === 'Orchestrator' && !d.parentSessionId && d.teamId && (!teamId || d.teamId === teamId); });
  if (!leads.length) throw Object.assign(new Error('No open team Orchestrator in this project. Resume the Orchestrator first, or pass --team <teamId>.'), { status: 404 });
  if (leads.length > 1) throw Object.assign(new Error(`More than one team is open here (${leads.map(([, s]) => detailsOf(s).teamId).join(', ')}). Pass --team <teamId>.`), { status: 409 });
  const [leadId, lead] = leads[0];
  const team = detailsOf(lead).teamId;
  if (here.some(([, s]) => detailsOf(s).teamId === team && detailsOf(s).role === m.role)) throw Object.assign(new Error(`Team ${team} already has a ${m.role} member`), { status: 409 });
  const taken = new Set(here.map(([, s]) => String(s.name).toLowerCase()));
  const name = taken.has(m.name.toLowerCase()) ? `${m.name} ${team.slice(-4)}` : m.name;
  const dir = lead.cwd || cwd;
  const r = sessionsApi.createProgrammatic({ presetId: m.presetId || 'claude-code', name, projectId, cwd: dir, ...launchOf(m, dir, cfg),
    details: { teamId: team, role: m.role, parentSessionId: leadId, currentTask: '' } }, cfg);
  if (r.error) throw Object.assign(new Error(`${name}: ${r.error}`), { status: 409 });
  return { teamId: team, members: [{ id: r.id, name, role: m.role, model: m.model }] };
}

async function handleHttp(req, res, sessionsApi, getConfig) {
  try {
    if (!isLoopback(req)) throw Object.assign(new Error('Local requests only'), { status: 403 });
    let body = ''; for await (const c of req) { body += c; if (body.length > 1e4) throw Object.assign(new Error('Request too large'), { status: 413 }); }
    const p = body ? JSON.parse(body) : {};
    const cfg = getConfig();
    let where;
    if (p.project) { // --project <name-or-id>: open in that CliDeck project's folder, from anywhere
      const project = require('./session-ask').resolveProject(Array.isArray(cfg.projects) ? cfg.projects : [], p.project);
      if (!project.path) throw Object.assign(new Error(`Project "${project.name}" has no folder`), { status: 400 });
      where = { projectId: project.id, cwd: project.path };
    } else {
      const caller = sessionsApi.getSessions().get(String(p.callerSessionId || ''));
      if (!caller) throw Object.assign(new Error('Caller session is not active. Run inside a CliDeck session or pass --project <name>.'), { status: 404 });
      where = { projectId: caller.projectId || null, cwd: caller.cwd };
    }
    sendJson(res, 200, p.member
      ? addMember({ member: p.member, teamId: p.team, model: p.model, ...where }, sessionsApi, cfg)
      : createTeam({ preset: p.preset || 'coding', ...where }, sessionsApi, cfg));
  } catch (e) { sendJson(res, e.status || 500, { error: e.message }); }
}

module.exports = { PRESETS, API_MODELS, createTeam, addMember, handleHttp, _setStandaloneCheck: ok => { standaloneCheck = { at: Date.now(), ok }; } };
