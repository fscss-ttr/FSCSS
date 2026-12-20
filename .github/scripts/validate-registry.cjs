'use strict';
/* validate-registry.cjs
   Checks the libraries a pull request ADDS to assets/scripts/libs.json.

   Security model, because this runs for pull requests from forks:
   - The workflow uses pull_request_target and checks out only the base branch. Nothing from the PR is
     executed. The proposed libs.json is read as data through the GitHub API.
   - Third-party repositories are only read as data too: package.json, module files, and the xfcmd
     script, which the xfcmd CLI parses and runs in --dry-run mode in an empty temp folder.
   - The xfcmd child process gets a minimal environment. GITHUB_TOKEN is never passed to it.
   - Only github.com/owner/repo URLs are accepted. */
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REGISTRY_PATH = 'assets/scripts/libs.json';
const MARKER = '<!-- fscss-registry-validator -->';
const L = { maxAdded: 5, moduleWarn: 300000, moduleFail: 1500000, outChars: 2500, staleDays: 730, maxComment: 60000 };
const RISKY_DIRS = ['.github/', '.git/', '.vscode/', '.idea/', '.husky/', 'node_modules/'];
const RISKY_NAMES = new Set(['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', '.npmrc', '.gitignore', '.gitattributes', 'makefile', 'dockerfile']);
const RISKY_EXT = /\.(sh|bash|zsh|bat|cmd|ps1|vbs|exe|dll|so|dylib|jar|py|rb|pl|php|msi|apk|scr|com)$/i;
const BENIGN_WARNING = /no FSCSS compiler found|nothing to compile/i;

/* ---------- pure helpers (exported for tests) ---------- */
function normalizeGithubUrl(entry) {
  if (typeof entry !== 'string' || !entry.trim()) return { error: 'Expected a non-empty URL string.' };
  let url; try { url = new URL(entry.trim()); } catch { return { error: 'Invalid URL: ' + entry }; }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.search || url.hash || url.port) return { error: 'Only clean https://github.com/owner/repository URLs are allowed: ' + entry };
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 2) return { error: 'Expected https://github.com/owner/repository, with nothing after the repository name: ' + entry };
  const owner = parts[0], repo = parts[1].replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === '.' || repo === '..') return { error: 'Invalid GitHub owner or repository name: ' + entry };
  return { url: `https://github.com/${owner}/${repo}`, owner, repo };
}
function riskOfPath(p) {
  const lower = String(p).toLowerCase().replace(/\\/g, '/'), name = lower.split('/').pop();
  if (lower.split('/').includes('..') || lower.startsWith('/') || /^[a-z]:/.test(lower)) return { level: 'fail', why: 'leaves the workspace' };
  const dir = RISKY_DIRS.find(d => lower.startsWith(d));
  if (dir) return { level: 'fail', why: 'writes into ' + dir + ', which tools run automatically' };
  if (RISKY_NAMES.has(name) || name.startsWith('.env')) return { level: 'fail', why: 'overwrites a project configuration file' };
  if (RISKY_EXT.test(name)) return { level: 'fail', why: 'creates an executable or script file' };
  if (/\.(js|mjs|cjs|ts)$/.test(name)) return { level: 'warn', why: 'creates a JavaScript file' };
  if (!lower.includes('/')) return { level: 'warn', why: 'creates a file in the workspace root' };
  return null;
}
function parseCli(out) {
  const lines = String(out).split('\n');
  const grab = re => lines.map(l => re.exec(l)).filter(Boolean).map(m => m[1].trim());
  return {
    created: grab(/^\[dry-run\] Would create (.+)$/),
    fails: grab(/^\s*\[fail\]\s+(.*)$/),
    warns: [...grab(/^\s*\[warn\]\s+(.*)$/), ...grab(/^warning:\s+(.*)$/).filter(w => !BENIGN_WARNING.test(w))],
    errors: grab(/^error:\s+(.*)$/)
  };
}
const idsOf = (repo, name) => [...new Set([String(repo).toLowerCase().replace(/\.fscss$/, ''), name ? String(name).toLowerCase().replace(/\.fscss$/, '') : null].filter(Boolean))];
const clip = (s, n = L.outChars) => { s = String(s).trim(); return s.length > n ? s.slice(0, n) + '\n... (output cut)' : s; };
const days = iso => (Date.now() - Date.parse(iso)) / 864e5;

/* ---------- network ---------- */
async function fetchText(url, max = 2000000) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) return { ok: false, status: r.status };
    const t = await r.text(); return { ok: true, status: 200, text: t.slice(0, max), bytes: Buffer.byteLength(t) };
  } catch (e) { return { ok: false, status: 0, error: e.message }; }
}
async function fetchPackage(owner, repo) {
  for (const br of ['main', 'master']) {
    const base = `https://raw.githubusercontent.com/${owner}/${repo}/${br}/`, r = await fetchText(base + 'package.json', 200000);
    if (r.ok) { try { return { pkg: JSON.parse(r.text), base, branch: br }; } catch { return { error: 'package.json on ' + br + ' is not valid JSON' }; } }
    if (r.status !== 404) return { error: 'could not read package.json (' + (r.status || r.error) + ')' };
  }
  return { error: 'no package.json on main or master' };
}
function runCli(bin, args, { cwd, timeoutMs }) {
  return new Promise(resolve => {
    const env = { PATH: process.env.PATH || '', HOME: cwd, TMPDIR: cwd, LANG: 'C.UTF-8', CI: 'true', NO_COLOR: '1' };   // no GITHUB_TOKEN, no secrets
    let out = '', err = '', done = false; const finish = r => { if (!done) { done = true; resolve(r); } };
    let child;
    try { child = cp.spawn(process.execPath, [bin, ...args], { cwd, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, killSignal: 'SIGKILL' }); }
    catch (e) { return finish({ code: -1, out, err: String(e), spawnError: true }); }
    const add = (cur, d) => (cur.length > 400000 ? cur : cur + d);
    child.stdout.on('data', d => { out = add(out, d); }); child.stderr.on('data', d => { err = add(err, d); });
    child.on('error', e => finish({ code: -1, out, err: err + String(e), spawnError: true }));
    child.on('close', (code, signal) => finish({ code, signal, out, err }));
  });
}

/* ---------- main ---------- */
module.exports = async function run({ github, context, core }) {
  const { owner, repo } = context.repo, pr = context.payload.pull_request;
  const bin = process.env.XFCMD_BIN, timeoutMs = Number(process.env.XFCMD_TIMEOUT_MS) || 120000;
  const failures = [], warnings = [], passed = [], entries = [];
  const readRegistry = async (ref, tryHead) => {
    const targets = [[owner, repo]]; if (tryHead && pr.head.repo && pr.head.repo.full_name !== owner + '/' + repo) targets.push(pr.head.repo.full_name.split('/'));
    for (const [o, r] of targets) {
      try {
        const res = await github.rest.repos.getContent({ owner: o, repo: r, path: REGISTRY_PATH, ref });
        if (Array.isArray(res.data) || !res.data.content) throw new Error(REGISTRY_PATH + ' is not a file');
        return { text: Buffer.from(res.data.content, 'base64').toString('utf8') };
      } catch (e) { if (e.status !== 404) return { error: e.message }; }
    }
    return { missing: true };
  };
  const parseRemotes = text => { const j = JSON.parse(text); if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('registry root must be a JSON object'); if (!Array.isArray(j.remotes)) throw new Error('registry must contain a "remotes" array'); return j.remotes; };

  /* what else does this PR change */
  try {
    const files = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: pr.number, per_page: 100 });
    const other = files.map(f => f.filename).filter(f => f !== REGISTRY_PATH);
    if (other.length) warnings.push('This PR also changes other files: ' + other.slice(0, 8).join(', ') + (other.length > 8 ? ' and ' + (other.length - 8) + ' more' : '') + '. Registry submissions should only edit ' + REGISTRY_PATH + '.');
  } catch (e) { core.warning('Could not list PR files: ' + e.message); }

  /* proposed and current registry */
  let headRemotes = null, baseRemotes = [];
  const head = await readRegistry(pr.head.sha, true);
  if (head.text == null) failures.push(head.missing ? REGISTRY_PATH + ' was removed or not found in this PR.' : 'Could not read the proposed registry: ' + head.error);
  else { try { headRemotes = parseRemotes(head.text); passed.push('Registry JSON is valid.'); } catch (e) { failures.push('Invalid registry file: ' + e.message); } }
  const base = await readRegistry(pr.base.sha, false);
  if (base.text != null) { try { baseRemotes = parseRemotes(base.text); } catch { warnings.push('The current registry on the base branch could not be parsed, so every entry is treated as new.'); } }

  /* normalize every entry, find what was added and removed */
  const norm = r => { const n = normalizeGithubUrl(r); return n.error ? null : n.url.toLowerCase(); };
  const baseSet = new Set(baseRemotes.map(norm).filter(Boolean)), baseRaw = new Set(baseRemotes.map(String)), headNorm = [], seen = new Set(), added = [];
  for (const [i, entry] of (headRemotes || []).entries()) {
    const n = normalizeGithubUrl(entry);
    if (n.error) { (baseRaw.has(String(entry)) ? warnings : failures).push(`remotes[${i}]: ${n.error}` + (baseRaw.has(String(entry)) ? ' (already invalid before this PR)' : '')); continue; }
    const key = n.url.toLowerCase();
    if (seen.has(key)) { warnings.push(`remotes[${i}]: duplicate entry ${n.url}`); continue; }
    seen.add(key); headNorm.push(n);
    if (!baseSet.has(key)) added.push(n);
  }
  const removed = baseRemotes.map(r => normalizeGithubUrl(r)).filter(n => !n.error && !seen.has(n.url.toLowerCase()));
  if (removed.length) warnings.push('Removed from the registry: ' + removed.map(r => r.url).join(', ') + '. A maintainer should confirm each removal.');
  if (headRemotes && !added.length && !failures.length) passed.push('No libraries were added, nothing more to check.');
  if (added.length > L.maxAdded) warnings.push(`${added.length} libraries were added in one PR. Only the first ${L.maxAdded} are checked in depth.`);

  /* ids already taken by existing libraries, so a new one cannot shadow them in /lib?id= */
  const taken = new Map();
  const existing = headNorm.filter(n => !added.some(a => a.url === n.url));
  await Promise.all(existing.map(async n => { const p = await fetchPackage(n.owner, n.repo); for (const id of idsOf(n.repo, p.pkg && p.pkg.name)) if (!taken.has(id)) taken.set(id, n.url); }));

  const tmp = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'xfcmd-check-'));
  const checkedHere = new Set();

  for (const n of added.slice(0, L.maxAdded)) {
    const e = { url: n.url, passed: [], warnings: [], failures: [], output: '' };
    entries.push(e);
    const ok = m => e.passed.push(m), warn = m => e.warnings.push(m), fail = m => e.failures.push(m);

    /* repository facts from the GitHub API */
    try {
      const r = (await github.rest.repos.get({ owner: n.owner, repo: n.repo })).data;
      if (r.private) fail('The repository is private.'); else ok('Repository is public.');
      if (r.disabled) fail('The repository is disabled.');
      if (r.archived) warn('The repository is archived, so it will not receive fixes.');
      if (!r.license) warn('The repository has no license. Users cannot tell whether they may use it.');
      if (r.pushed_at && days(r.pushed_at) > L.staleDays) warn('No pushes for over two years (last: ' + r.pushed_at.slice(0, 10) + ').');
      if (pr.user && pr.user.login.toLowerCase() !== n.owner.toLowerCase()) warn(`Submitted by @${pr.user.login}, but the repository belongs to ${n.owner}. A maintainer should confirm the owner agrees.`);
    } catch (err) {
      if (err.status === 404) fail('Repository not found, or it is private.');
      else warn('Could not verify repository details (' + (err.status || err.message) + ').');
    }
    if (!/\.fscss$/i.test(n.repo)) warn('Repository name does not end in .fscss, which every current registry entry does.');

    /* package.json and collisions */
    const p = await fetchPackage(n.owner, n.repo);
    if (p.error) { fail('package.json: ' + p.error + '.'); continue; }
    const ids = idsOf(n.repo, p.pkg.name);
    const clash = ids.map(id => [id, taken.get(id)]).find(([, u]) => u);
    if (clash) fail(`The id "${clash[0]}" is already used by ${clash[1]}. Both would open the same page at /lib?id=${clash[0]}.`);
    else if (ids.some(id => checkedHere.has(id))) fail('Another library added in this PR uses the same id.');
    else ok('Library id ' + ids.map(i => '"' + i + '"').join(' and ') + ' is unique.');
    ids.forEach(id => checkedHere.add(id));

    /* module source: size and remote imports */
    const f = p.pkg.file || {}, mods = [...new Set([...(Array.isArray(f.modules) ? f.modules : []), ...(f.remote ? [f.remote] : [])].map(String))].slice(0, 10);
    for (const m of mods) {
      if (/^[a-z]+:|\.\.|^\//i.test(m)) { fail(`Module path "${m}" must be a relative path inside the repository.`); continue; }
      const r = await fetchText(p.base + encodeURI(m.replace(/^\.\//, '')), L.moduleFail + 1);
      if (!r.ok) continue;                               // xfcmd reports the missing file below
      if (r.bytes > L.moduleFail) fail(`Module ${m} is ${(r.bytes / 1024).toFixed(0)} KB, over the ${(L.moduleFail / 1024).toFixed(0)} KB limit.`);
      else if (r.bytes > L.moduleWarn) warn(`Module ${m} is ${(r.bytes / 1024).toFixed(0)} KB. Large modules slow every import.`);
      const remote = [...new Set([
        ...r.text.matchAll(/@import\s*\(\s*(?:exec)?\s*\([^)]*\)\s*from\s*["'`]?(https?:\/\/[^\s"'`)]+)/gi),      // @import((*) from https://...)
        ...r.text.matchAll(/@import\s*\(\s*exec\s*\(\s*["'`]?(https?:\/\/[^\s"'`)]+)/gi),                            // @import(exec("https://..."))
        ...r.text.matchAll(/@import\s+(?:url\(\s*)?["'`]?(https?:\/\/[^\s"'`)]+)/gi)                                  // @import "https://..."
      ].map(x => x[1]))];
      if (remote.length) warn(`Module ${m} imports from remote URLs: ${remote.slice(0, 3).join(', ')}. Reviewers should read those sources too.`);
    }

    /* xfcmd: package checks, plus the enable script in dry-run mode */
    if (!bin) { warn('xfcmd is not available, so package checks and the enable script were skipped.'); continue; }
    const work = fs.mkdtempSync(path.join(tmp, 'w-'));
    const res = await runCli(bin, ['libck', n.url, '--dry-run', '--yes', '--cwd', work], { cwd: work, timeoutMs });
    const text = [res.out, res.err].filter(Boolean).join('\n');
    e.output = clip(text);
    if (res.spawnError) { fail('Could not run xfcmd: ' + clip(res.err, 300)); continue; }
    if (res.signal) { fail(`xfcmd did not finish within ${Math.round(timeoutMs / 1000)} seconds and was stopped.`); continue; }
    const c = parseCli(text);
    c.fails.forEach(x => fail('xfcmd check: ' + x)); c.warns.forEach(x => warn('xfcmd: ' + x));
    if (res.code !== 0 && !c.fails.length) fail(`xfcmd exited with code ${res.code}` + (c.errors.length ? ': ' + c.errors.join('; ') : '.'));
    if (res.code === 0) ok('xfcmd check and the enable script dry run completed without errors.');
    if (c.created.length > 20) warn(`The enable script creates ${c.created.length} files.`);
    for (const file of c.created) { const risk = riskOfPath(file); if (risk) (risk.level === 'fail' ? fail : warn)(`The enable script creates "${file}", which ${risk.why}.`); }
  }

  /* report */
  for (const e of entries) { e.failures.forEach(x => failures.push(`${e.url}: ${x}`)); e.warnings.forEach(x => warnings.push(`${e.url}: ${x}`)); }
  const status = failures.length ? '❌ Validation failed' : warnings.length ? '⚠️ Passed with warnings' : '✅ All checks passed';
  const list = (icon, items) => items.length ? items.map(i => `- ${icon} ${i}`).join('\n') : null;
  const parts = [MARKER, '## FSCSS registry validation', `**${status}**`, '', `Commit \`${pr.head.sha.slice(0, 7)}\` · ${added.length} added · ${removed.length} removed · ${headNorm.length - added.length} unchanged`, ''];
  if (!headRemotes) parts.push(list('❌', failures), '');
  for (const e of entries) {
    parts.push(`### ${e.url}`, list('✅', e.passed), list('⚠️', e.warnings), list('❌', e.failures));
    if (e.output) parts.push('', '<details><summary>xfcmd output</summary>', '', '```text', e.output.replace(/```/g, "'''"), '```', '', '</details>');
    parts.push('');
  }
  const general = [...passed.map(x => '✅ ' + x), ...failures.filter(x => !entries.some(e => x.startsWith(e.url + ':')) && headRemotes).map(x => '❌ ' + x), ...warnings.filter(x => !entries.some(e => x.startsWith(e.url + ':'))).map(x => '⚠️ ' + x)];
  if (general.length && headRemotes) parts.push('### General', general.map(x => '- ' + x).join('\n'), '');
  parts.push('---', '_Automated check of the libraries added in this PR. Nothing from the PR was executed. A maintainer still reviews every submission._');
  let body = parts.filter(x => x != null).join('\n').replace(/\n{3,}/g, '\n\n');
  if (body.length > L.maxComment) body = body.slice(0, L.maxComment - 100) + '\n\n... (report cut, see the job summary)';

  /* comment: update ours if it exists. Forks or restricted tokens may refuse, which must not hide the result */
  try {
    const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: pr.number, per_page: 100 });
    const mine = comments.find(c => c.user && c.user.type === 'Bot' && c.body && c.body.includes(MARKER));
    if (mine) await github.rest.issues.updateComment({ owner, repo, comment_id: mine.id, body });
    else await github.rest.issues.createComment({ owner, repo, issue_number: pr.number, body });
  } catch (e) { core.warning('Could not publish the PR comment: ' + e.message); }
  await core.summary.addHeading('FSCSS registry validation').addRaw(body.replace(MARKER, '')).write();

  if (failures.length) core.setFailed(`${failures.length} registry validation failure${failures.length === 1 ? '' : 's'} found.`);
  else core.info('Registry validation completed successfully.');
  return { failures, warnings, passed, entries, added: added.map(a => a.url), removed: removed.map(r => r.url), body };
};
Object.assign(module.exports, { normalizeGithubUrl, riskOfPath, parseCli, idsOf, MARKER });
