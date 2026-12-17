const http = require('http');
const { PRESETS } = require('./team');

const usage = () => [
  'Usage:',
  '  clideck team create [preset] [--project <name-or-id>]',
  '  clideck team add <member> [--project <name-or-id>] [--team <teamId>] [--model <model>]   e.g. add codex, add api --model opus',
  '',
  'Opens a full agent team in the caller session\'s project and folder,',
  'or with --project in that CliDeck project\'s folder (works from any terminal).',
  `Presets: ${Object.entries(PRESETS).map(([k, m]) => `${k} (${m.map(x => `${x.name}/${x.model}`).join(', ')})`).join('; ')}`,
  'Give the Orchestrator your task; it plans, sends slices to the team members, and reviews and tests with subagents.',
  'team add puts one more member (e.g. the Codex backup) under the Orchestrator of a team that is already open.',
  'api is a Claude member billed to your API credit; --model picks sonnet (default), opus, haiku, fable or a full claude-* id.',
  'Inside the api member, type /model <name> to switch model for the next turns.',
].join('\n');

function post(path, body) {
  const port = process.env.CLIDECK_PORT || process.env.PORT || '4000';
  const url = new URL(path, process.env.CLIDECK_URL || `http://127.0.0.1:${port}`);
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
      let data = ''; res.setEncoding('utf8');
      res.on('data', c => { data += c; });
      res.on('end', () => {
        let j = {}; try { j = JSON.parse(data); } catch {}
        res.statusCode >= 400 ? reject(new Error(j.error || `Failed (${res.statusCode})`)) : resolve(j);
      });
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

async function run(args) {
  try {
    if (!['create', 'add'].includes(args[0]) || args.includes('-h') || args.includes('--help')) { console.log(usage()); return; }
    const rest = args.slice(1);
    const flag = f => { const i = rest.indexOf(f); if (i < 0) return undefined; const v = rest.splice(i, 2)[1]; if (!v) throw new Error(`${f} needs a value`); return v; };
    const project = flag('--project'), team = flag('--team'), model = flag('--model');
    const callerSessionId = process.env.CLIDECK_SESSION_ID;
    if (!callerSessionId && !project) throw new Error('Run this inside a CliDeck session, or pass --project <name>.');
    if (args[0] === 'add') {
      if (!rest[0]) throw new Error('Name the member to add, e.g. clideck team add codex');
      const r = await post('/api/team/create', { callerSessionId, member: rest[0], project, team, model });
      for (const m of r.members) console.log(`Added ${m.name} (${m.role}, ${m.model}) to team ${r.teamId} id=${m.id}`);
      return;
    }
    const r = await post('/api/team/create', { callerSessionId, preset: rest[0] || 'coding', project });
    console.log(`Team ${r.teamId} opened:`);
    for (const m of r.members) console.log(`  ${m.name} (${m.role}, ${m.model}) id=${m.id}`);
    console.log(`Next: give your task to "${r.members[0].name}".`);
  } catch (e) { process.stderr.write(`${e.message}\n`); process.exitCode = 1; }
}

module.exports = { run };
