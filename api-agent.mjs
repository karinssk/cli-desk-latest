// `clideck api-agent`: a CliDeck team member that runs on a Claude API key through the Claude Agent SDK.
// Max/Team plan API credits cover the Agent SDK but not the Claude Code CLI, so this member spends API credit
// instead of subscription quota. It reads prompts typed (or pasted by `clideck ask`) into its terminal, runs them
// in one long-lived SDK session, and tells CliDeck when a turn starts and ends (with the final answer) through the
// same telemetry events as clideck-agent.
import { query } from '@anthropic-ai/claude-agent-sdk';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KEY_FILE = path.join(os.homedir(), '.clideck', 'anthropic-api-key');
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
let model = opt('--model') || 'claude-sonnet-5-5';
// `/model <name>` switches the model for the next turns (same short names as `clideck team add api --model`).
const MODELS = { sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', haiku: 'claude-haiku-5-5', fable: 'claude-fable-5-2' };
const append = opt('--append-system-prompt');
const resume = opt('--resume');

const dim = s => `\x1b[2m${s}\x1b[0m`, red = s => `\x1b[31m${s}\x1b[0m`, bold = s => `\x1b[1m${s}\x1b[0m`;
const out = s => process.stdout.write(s);

function readKey() {
  if (process.env.CLIDECK_ANTHROPIC_API_KEY) return process.env.CLIDECK_ANTHROPIC_API_KEY.trim();
  try { return fs.readFileSync(KEY_FILE, 'utf8').trim(); } catch { return ''; }
}
let key = readKey();
if (!key) { // wait for the user to save the key instead of exiting, so the member starts on its own
  out(red(`No API key yet. Save your Claude Console API key in ${KEY_FILE}; this member starts as soon as it is there.\n`));
  while (!(key = readKey())) await new Promise(r => setTimeout(r, 3000));
  out(dim('API key found.\n'));
}

// --- CliDeck status: clideck-agent telemetry events (working / idle + final answer) ---
const port = process.env.CLIDECK_PORT, sessionId = process.env.CLIDECK_SESSION_ID;
function report(event, attrs = {}) {
  if (!port || !sessionId) return;
  const kv = (k, v) => ({ key: k, value: { stringValue: String(v) } });
  const body = { resourceLogs: [{
    resource: { attributes: [kv('service.name', 'clideck-agent'), kv('clideck.session_id', sessionId)] },
    scopeLogs: [{ logRecords: [{ timeUnixNano: String(Date.now() * 1e6), attributes: [kv('event.name', event), kv('model', model), ...Object.entries(attrs).map(([k, v]) => kv(k, v))] }] }],
  }] };
  fetch(`http://127.0.0.1:${port}/v1/logs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}

// --- prompts: an async queue the SDK reads in streaming-input mode ---
const queue = [], waiters = [];
function push(text) {
  const msg = { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
  const w = waiters.shift();
  if (w) w({ value: msg, done: false }); else queue.push(msg);
}
const prompts = { [Symbol.asyncIterator]: () => ({ next: () => queue.length ? Promise.resolve({ value: queue.shift(), done: false }) : new Promise(r => waiters.push(r)) }) };

// The SDK replaces the child's environment: keep ours, use the API key, and drop any subscription login or
// Claude Code variables inherited from the host so the key is what pays.
const env = { ...process.env, ANTHROPIC_API_KEY: key };
for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k === 'CLAUDE_CODE_OAUTH_TOKEN' || k === 'ANTHROPIC_AUTH_TOKEN' || k === 'CLIDECK_ANTHROPIC_API_KEY') delete env[k];

const q = query({ prompt: prompts, options: {
  model, cwd: process.cwd(), env,
  // Same as the user's other team sessions, which run with permissions bypassed; nobody is here to approve prompts.
  permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true,
  systemPrompt: { type: 'preset', preset: 'claude_code', ...(append && { append }) },
  settingSources: ['project'], // project CLAUDE.md, not the user's hooks (those report as Claude Code sessions)
  ...(resume && { resume }),
} });

let busy = false, lastText = '', spent = 0;
const indent = s => s.replace(/\n/g, '\n  ');
function toolLine(b) {
  const i = b.input || {};
  const what = i.command || i.file_path || i.path || i.pattern || i.url || i.description || '';
  return `${b.name}${what ? `(${String(what).split('\n')[0].slice(0, 100)})` : ''}`;
}

(async () => {
  try {
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init') {
        out(dim(`Claude API member · ${m.model || model} · session ${m.session_id}\n`));
        out(dim(`Session: ${m.session_id}\n`));
      } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
        for (const b of m.message?.content || []) {
          if (b.type === 'text' && b.text.trim()) { lastText = b.text.trim(); out(`\n• ${indent(lastText)}\n`); }
          else if (b.type === 'tool_use') out(dim(`• ${toolLine(b)}\n`));
        }
        if (m.error) out(red(`  API error: ${m.error}\n`));
      } else if (m.type === 'result') {
        busy = false;
        spent += m.total_cost_usd || 0;
        const answer = m.subtype === 'success' && !m.is_error ? (m.result || lastText) : `[CLIDECK:FAILED] ${m.result || m.subtype}`;
        if (m.is_error || m.subtype !== 'success') out(red(`\n  ${answer}\n`));
        out(dim(`  done · $${(m.total_cost_usd || 0).toFixed(4)} this turn · $${spent.toFixed(4)} this session\n`));
        report('clideck.agent_idle', { 'clideck.answer': String(answer).slice(0, 200000) });
        lastText = '';
        prompt();
      }
    }
  } catch (e) {
    out(red(`\nAgent SDK stopped: ${e.message}\n`));
    report('clideck.agent_idle', { 'clideck.answer': `[CLIDECK:FAILED] ${e.message}` });
    setTimeout(() => process.exit(1), 30000);
  }
})();

// --- terminal input: raw mode, bracketed paste keeps newlines, Enter submits, Esc / Ctrl+C interrupt ---
let buf = '', inPaste = false, enterTimer = null, afterCR = false;
out('\x1b[?2004h'); // ask the terminal for bracketed paste, so pasted newlines are not Enter
process.on('exit', () => out('\x1b[?2004l'));
const prompt = () => out(`\n${bold('›')} `);
async function switchModel(name) {
  const done = msg => { out(msg); report('clideck.agent_idle', { 'clideck.answer': msg.replace(/\x1b\[[0-9;]*m/g, '').trim() }); prompt(); };
  if (!name) return done(dim(`  Model: ${model}. Switch with /model ${Object.keys(MODELS).join(' | ')} or a full claude-* id.\n`));
  const want = MODELS[name.toLowerCase()] || (/^claude-[a-z0-9.-]+$/i.test(name) ? name.toLowerCase() : null);
  if (!want) return done(red(`  Unknown model "${name}". Use ${Object.keys(MODELS).join(', ')} or a full claude-* id.\n`));
  try { await q.setModel(want); model = want; done(dim(`  Model switched to ${model} for the next turns.\n`)); }
  catch (e) { done(red(`  Could not switch model: ${e.message}\n`)); }
}

function submit() {
  const text = buf.replace(/^\s+|\s+$/g, '');
  buf = '';
  if (!text) { if (!busy) prompt(); return; }
  const lines = text.split('\n');
  out(`\r\x1b[K› ${lines[0].slice(0, 200)}${lines.length > 1 ? dim(` (+${lines.length - 1} lines)`) : ''}\n`);
  // `/model` typed here, or sent by an Orchestrator with clideck ask (strip the ask header and report-format note).
  const body = text.replace(/^\[CliDeck ask from [^\]\n]*\]\s*/, '').replace(/\s*\(Report format:[\s\S]*\)\s*$/, '').trim();
  const cmd = body.match(/^\/model(?:\s+(\S+))?$/i);
  if (cmd && !busy) { switchModel(cmd[1]); return; }
  busy = true;
  report('clideck.turn_start');
  push(text);
}
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', data => {
  let s = data;
  while (s.length) {
    if (s.startsWith('\x1b[200~')) { inPaste = true; s = s.slice(6); continue; }
    if (s.startsWith('\x1b[201~')) { inPaste = false; s = s.slice(6); out(dim(`[pasted ${buf.length} chars]`)); continue; }
    const ch = s[0]; s = s.slice(1);
    if (inPaste) { buf += ch === '\r' ? '\n' : ch; continue; }
    // A pending Enter followed by more input within 80 ms was part of a paste whose markers got lost: keep it a newline.
    if (enterTimer) {
      if (ch === '\n' && afterCR) { afterCR = false; continue; } // CRLF is one Enter; keep it pending
      clearTimeout(enterTimer); enterTimer = null; buf += '\n';
    }
    afterCR = ch === '\r';
    if (ch === '\r' || ch === '\n') { enterTimer = setTimeout(() => { enterTimer = null; submit(); }, 80); continue; }
    else if (ch === '\x03') { if (busy) q.interrupt().catch(() => {}); else process.exit(0); }
    else if (ch === '\x1b') { if (busy) q.interrupt().catch(() => {}); s = s.replace(/^\[[0-9;]*[A-Za-z~]/, ''); }
    else if (ch === '\x7f' || ch === '\b') { if (buf) { buf = buf.slice(0, -1); out('\b \b'); } }
    else if (ch >= ' ') { buf += ch; out(ch); }
  }
});

out(bold(`Claude API member (${model})`) + dim(` · pays from your Claude Console API credit · Esc to interrupt\n`));
report('clideck.agent_idle'); // show Idle (not Unknown) before the first turn
prompt();
