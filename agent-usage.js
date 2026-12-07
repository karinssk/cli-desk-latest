// Plan limits for non-Claude agents, shown in the session panel's "Plan usage" like Claude's /usage.
// Codex: the rate_limits that Codex writes into its rollout files (5-hour and weekly, account-wide).
// OpenCode Go: GET https://opencode.ai/inference/go/v1/usage with the Go key OpenCode itself stores.
// Only percentages and reset times leave this module; keys are never logged or sent to the browser.
const fs = require('fs');
const os = require('os');
const { join } = require('path');

const pct = v => typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : null;
const windowName = minutes => minutes === 300 ? '5-hour limit' : minutes === 10080 ? 'Weekly' : minutes ? `${Math.round(minutes / 60)}-hour limit` : 'Limit';

// Codex rate_limits payload -> limits. resets_at is in epoch seconds.
function codexLimits(rl) {
  if (!rl || typeof rl !== 'object') return null;
  const limits = [];
  for (const key of ['primary', 'secondary']) {
    const w = rl[key], percent = pct(w?.used_percent);
    if (percent === null) continue;
    limits.push({ name: windowName(w.window_minutes), percent, resetsAt: Number.isFinite(w.resets_at) ? w.resets_at * 1000 : null, limited: rl.rate_limit_reached_type ? percent >= 100 : false });
  }
  if (!limits.length) return null;
  const plan = typeof rl.plan_type === 'string' && /^[\w-]{1,20}$/.test(rl.plan_type) ? rl.plan_type : '';
  return { plan: `ChatGPT${plan ? ` ${plan[0].toUpperCase()}${plan.slice(1)}` : ''} · Codex`, limits };
}

let codexLatest = null; // { at, data } from the newest token_count any Codex session wrote
function noteCodex(rl, at = Date.now()) {
  const data = codexLimits(rl);
  if (data && (!codexLatest || at >= codexLatest.at)) codexLatest = { at, data };
}

// Before any Codex session in CliDeck has reported, read the newest rollout file's last rate_limits.
function codexFromDisk(home = process.env.CODEX_HOME || join(os.homedir(), '.codex')) {
  try {
    const base = join(home, 'sessions');
    const newest = (dir, re) => fs.readdirSync(dir).filter(n => re.test(n)).sort().pop();
    const y = newest(base, /^\d{4}$/), m = y && newest(join(base, y), /^\d{2}$/), d = m && newest(join(base, y, m), /^\d{2}$/);
    if (!d) return null;
    const dir = join(base, y, m, d);
    const files = fs.readdirSync(dir).filter(n => n.endsWith('.jsonl')).map(n => ({ n, t: fs.statSync(join(dir, n)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { n, t } of files.slice(0, 5)) {
      const file = join(dir, n), size = fs.statSync(file).size, len = Math.min(size, 262144);
      const buf = Buffer.alloc(len), fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
      const line = buf.toString('utf8').split('\n').reverse().find(l => l.includes('"rate_limits"') && l.length < 65536);
      if (!line) continue;
      try { const data = codexLimits(JSON.parse(line).payload?.rate_limits); if (data) return { at: t, data }; } catch {}
    }
  } catch {}
  return null;
}

function codexUsage() {
  const latest = codexLatest || (codexLatest = codexFromDisk());
  if (!latest) return Promise.reject(new Error('No Codex usage yet: it appears after Codex answers once'));
  return Promise.resolve({ ...latest.data, asOf: latest.at });
}

function opencodeKey() {
  const home = process.env.XDG_DATA_HOME || join(os.homedir(), '.local', 'share');
  try {
    const auth = JSON.parse(fs.readFileSync(join(home, 'opencode', 'auth.json'), 'utf8'));
    return auth['opencode-go']?.key || auth.opencode?.key || null;
  } catch { return null; }
}

let ocCache = null;
function opencodeUsage(maxAgeMs = 60000) {
  if (ocCache && Date.now() - ocCache.at < maxAgeMs) return ocCache.p;
  const key = opencodeKey();
  const p = !key ? Promise.reject(new Error('No OpenCode Go key (run opencode auth login)'))
    : fetch('https://opencode.ai/inference/go/v1/usage', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000) })
      .then(async r => {
        if (r.status === 401) throw new Error('OpenCode Go key rejected');
        if (r.status === 403) throw new Error('No active OpenCode Go subscription');
        if (!r.ok) throw new Error(`OpenCode usage HTTP ${r.status}`);
        const u = (await r.json())?.usage || {};
        const limits = [['rolling', '5-hour limit'], ['weekly', 'Weekly'], ['monthly', 'Monthly']].flatMap(([k, name]) => {
          const percent = pct(u[k]?.percent);
          const t = Date.parse(u[k]?.resetsAt);
          return percent === null ? [] : [{ name, percent, resetsAt: Number.isFinite(t) ? t : null, limited: u[k].status === 'rate-limited' }];
        });
        if (!limits.length) throw new Error('OpenCode returned no usage');
        return { plan: 'OpenCode Go', limits, asOf: Date.now() };
      });
  ocCache = { at: Date.now(), p };
  p.catch(() => { ocCache = null; });
  return p;
}

const agentUsage = provider => provider === 'codex' ? codexUsage() : provider === 'opencode' ? opencodeUsage()
  : Promise.reject(new Error(`No plan usage for ${provider}`));

module.exports = { agentUsage, noteCodex, codexLimits, _reset: () => { codexLatest = null; ocCache = null; } };
