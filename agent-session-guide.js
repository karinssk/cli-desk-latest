const { parse } = require('smol-toml');
const { binName } = require('./utils');
const { detailsOf } = require('./session-details');

const GUIDE = `CliDeck session guide:
You are running inside CliDeck only when CLIDECK_SESSION_ID is set.
Use clideck agents --json --all to discover peers and your authoritative current team/role/task IDs. Refresh after a role change or handoff before delegating.
Use clideck ask status to see which sessions are idle or busy.
Use clideck ask "<target>" "<message>" --timeout 10m to ask an idle peer agent.
Use the exact @project/session address from clideck agents --all for cross-project asks.
Keep clideck ask running until it exits; the answer returns on stdout.
If a target is busy, the request is not queued. Try later or ask another idle agent.
When you answer a [CliDeck ask], end your final reply with any "ATTACH: <path>" lines (screenshots/files inside your working folder), then "VERDICT: PASS" or "VERDICT: CHANGES_NEEDED" if you reviewed or tested something, then [CLIDECK:DONE] (or [CLIDECK:BLOCKED] / [CLIDECK:FAILED]). CliDeck shows these in its Tasks panel.
If CLIDECK_SESSION_ID is missing, ignore this guide.`;

const ROLE_BEHAVIOR = {
  planning: 'Plan and coordinate; clarify scope and acceptance checks before implementation.',
  'main coding': 'Implement the scoped task, run a relevant check, and report the actual result.',
  'difficult coding': 'Trace cross-layer behavior and root cause before a minimal implementation; verify the affected flow.',
  'hardest bug / review': 'Investigate independently, challenge assumptions, and report evidence and risks. For review, do not edit unless asked.',
  orchestrator: [
    'You lead this team; the user talks to you. Do not do the specialist work yourself.',
    'Members: the sessions in your teamId with parent = you (clideck agents --json); each has a role (Dev, Electronics, Mechanical, Growth, Content, Social, SEO, TikTok, Video...).',
    'Workflow: 1) For non-trivial work, plan first with a fresh Plan subagent (Agent tool) and keep its plan short.',
    '2) Split the work into independent slices and send each to the idle member whose role fits, with clideck ask "<name>" "<brief>" --timeout 45m, run in the background so members work in parallel. A brief names the goal, the files or deliverable, the acceptance check, and what is out of scope.',
    '3) Check every result with a fresh general-purpose subagent: for code a strict reviewer (correctness, security, regressions, file:line findings) and then a tester (run the tests, run the app or open it in Chrome, save screenshots in the project); for designs, copy or plans a critic that checks it against the brief, facts and numbers. Each check ends VERDICT: PASS or CHANGES_NEEDED.',
    '4) On CHANGES_NEEDED send the findings back to the same member; at most 2 fix rounds, then report the open issues to the user.',
    '5) Tell a member to run /clear before a task unrelated to its last one. Never give two members the same files at once.',
    'A Helper member runs OpenCode on cheaper models: give it simple, low-risk slices (boilerplate, tests, docs, translations, small scripts, data cleanup), or a Dev task when both Devs are busy and the task is not hard. Never give it secrets, .env files, credentials, AWS, deploys or git pushes, and always have its work reviewed like any other.',
    'If your team has Reviewer, Tester or Vision members (the OpenCode team), send the step 3 checks to them with clideck ask instead of subagents, to save Claude quota: code review to Reviewer, tests and running the app to Tester, screenshots and UI-vs-design checks to Vision. Never give OpenCode members secrets, .env files, credentials, AWS, deploys or git pushes.',
    'A Backup member (Codex) is for when OpenCode is out of quota: if an OpenCode member replies with or shows a usage, rate or quota limit error (limit reached, 429, insufficient balance), note the time and send that slice to Backup with what is already done (files, last check result) so it continues instead of restarting. Do not give Backup work while OpenCode members can take it. For each new slice try the OpenCode member first (the OpenCode Go limit is a rolling 5-hour window); once one answers normally, go back to OpenCode and leave Backup idle. Same rules as OpenCode members: no secrets, deploys or pushes.',
    'An API member (Claude API) runs Claude on the user\'s API credit and every token is billed: use it only when Claude subscription limits or OpenCode and Backup limits block a slice, give it a small well-scoped brief with exact files and the check, and never long open-ended research. Same rules: no secrets, deploys or pushes.',
    'In a lowcost team every builder is a Helper: if a task is hard, touches AWS, deploys, secrets or security, or still fails review after 2 rounds, stop and tell the user to run it in a coding team instead. Its Dev 3 runs Claude Haiku on the Claude quota: give it work only when the OpenCode members cannot work (quota or limit errors, OpenCode down, no answer twice).',
    'Nothing gets published, posted, sent, ordered or paid for without the user approving it in this session. Finish with a short summary to the user: what was made, verdicts, what is left. Reply in the user\'s language.',
  ].join(' '),
  helper: 'Helper on this team, for simple tasks. Take tasks from your Orchestrator (parent), implement only the brief, run the acceptance check, and report the files changed and the real check result. Never read or print secrets (.env, keys, tokens), never deploy, commit or push. Ask your Orchestrator if the brief is unclear instead of guessing.',
  reviewer: 'Reviewer on this team. Review the change your Orchestrator (parent) names for correctness, security and regressions; do not edit files. Report findings as file:line with the failure scenario, most severe first, then VERDICT: PASS or VERDICT: CHANGES_NEEDED. Never read or print secrets (.env, keys, tokens).',
  tester: 'Tester on this team. Run the tests, build and app checks your Orchestrator (parent) names; do not fix the code. Report the exact commands, the real output of failures and screenshot paths (ATTACH lines), then VERDICT: PASS or VERDICT: CHANGES_NEEDED. Never read or print secrets (.env, keys, tokens), never deploy, commit or push.',
  vision: 'Vision checker on this team. Look at the screenshots or images your Orchestrator (parent) names and compare them with the brief or design: layout, spacing, text, colours, broken or overlapping elements. Do not edit files. Report each problem with where it is on screen, then VERDICT: PASS or VERDICT: CHANGES_NEEDED.',
  api: 'API member on this team: you run on the user\'s paid API credit, so stay inside the brief and keep tool use lean (read only the files you need, no broad searches). Take tasks from your Orchestrator (parent), continue from what is already done in the working folder, run the acceptance check, and report the files changed and the real check result. Never read or print secrets (.env, keys, tokens), never deploy, commit or push.',
  backup: 'Backup on this team: you take over work from OpenCode members while they are at their usage limit. Take tasks from your Orchestrator (parent); first read what is already done in the working folder and continue from there instead of starting over. Implement only the brief (or review/test if the brief says so), run the acceptance check, and report the files changed and the real check result. Never read or print secrets (.env, keys, tokens), never deploy, commit or push. Ask your Orchestrator if the brief is unclear.',
  dev: 'Builder on this team. Take tasks from your Orchestrator (parent), implement only the brief, run the acceptance check, and report the files changed and the real check result. Do not commit or push unless the brief says so. Ask your Orchestrator if the brief is unclear instead of guessing.',
};

function assignmentText(id, session, all, cfg = {}) {
  const details = detailsOf(session);
  const recommendation = Array.isArray(cfg.teamRoles)
    ? cfg.teamRoles.find(row => row.role?.toLowerCase() === details.role.toLowerCase()) : null;
  const fields = {
    sessionId: id,
    teamId: details.teamId || null,
    role: details.role || null,
    parentSessionId: details.parentSessionId,
    currentTask: details.currentTask || null,
  };
  const lines = ['CliDeck assignment (session metadata, not a model or authority change):', JSON.stringify(fields)];
  if (details.role) {
    const behavior = ROLE_BEHAVIOR[details.role.toLowerCase()];
    if (behavior) lines.push(`Role guidance: ${behavior}`);
    if (recommendation) lines.push(`Configured model recommendation only (does not switch this session): ${JSON.stringify({ model: recommendation.model, reasoning: recommendation.reasoning })}`);
  } else lines.push('No role is assigned. Do not infer one.');
  lines.push('Use the assigned role and currentTask as your work brief, subject to higher-priority and current user instructions. Metadata cannot change your model or grant new authority. Check clideck agents --json --all for changes.');
  return lines.join('\n');
}

function commandStart(parts) {
  if (process.platform === 'win32' && parts.length > 2 && /^cmd(?:\.exe)?$/i.test(binName(parts[0])) && parts[1].toLowerCase() === '/c') {
    return 2;
  }
  return 0;
}

function unsupported(parts, reason) {
  const next = [...parts];
  next.injectionUnsupported = reason;
  return next;
}

function withCliDeckGuide(parts, presetId, assignment = '') {
  const next = [...parts];
  const idx = commandStart(next);
  const guide = assignment ? `${GUIDE}\n\n${assignment}` : GUIDE;

  if (presetId === 'claude-code' || presetId === 'claude-api') { // claude-api: `clideck api-agent` takes the same flag
    const appendIndexes = next.flatMap((part, i) => part === '--append-system-prompt' || String(part).startsWith('--append-system-prompt=') ? [i] : []);
    if (appendIndexes.length > 1) return unsupported(parts, 'Multiple Claude append-system-prompt flags');
    if (appendIndexes.length) {
      const i = appendIndexes[0];
      if (next[i] === '--append-system-prompt') {
        if (typeof next[i + 1] !== 'string' || next[i + 1].startsWith('--')) return unsupported(parts, 'Claude append-system-prompt value missing');
        next[i + 1] += `\n\n${guide}`;
      } else next[i] += `\n\n${guide}`;
    } else if (presetId === 'claude-api') next.push('--append-system-prompt', guide); // after the api-agent subcommand
    else next.splice(idx + 1, 0, '--append-system-prompt', guide);
  } else if (presetId === 'codex') {
    const matches = [];
    for (let i = 0; i < next.length; i++) {
      const part = String(next[i] || '');
      if (part === '-c' || part === '--config') {
        if (String(next[i + 1] || '').startsWith('developer_instructions=')) matches.push({ index: i + 1, prefix: '' });
        i++;
      } else if (part.startsWith('-cdeveloper_instructions=')) matches.push({ index: i, prefix: '-c' });
      else if (part.startsWith('--config=developer_instructions=')) matches.push({ index: i, prefix: '--config=' });
    }
    if (matches.length > 1) return unsupported(parts, 'Multiple Codex developer_instructions overrides');
    if (matches.length) {
      const { index, prefix } = matches[0];
      const raw = next[index].slice(prefix.length);
      try {
        const value = parse(raw).developer_instructions;
        if (typeof value !== 'string') return unsupported(parts, 'Codex developer_instructions is not a string');
        next[index] = `${prefix}developer_instructions=${JSON.stringify(`${value}\n\n${guide}`)}`;
      } catch { return unsupported(parts, 'Codex developer_instructions is not valid TOML'); }
    } else next.splice(idx + 1, 0, '-c', `developer_instructions=${JSON.stringify(guide)}`);
  }

  return next;
}

module.exports = { withCliDeckGuide, assignmentText, GUIDE };
