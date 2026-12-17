'use strict';
// AI Crawler Readiness Check - zero dependencies.
const https = require('https');
const http = require('http');
const fs = require('fs');

const inp = (n, d) => (process.env['INPUT_' + n.toUpperCase()] || d || '').trim();
const list = s => s.split(/[\n,]+/).map(x => x.trim()).filter(Boolean);
const urls = inp('urls').split(/[\n,\s]+/).filter(Boolean).map(u => /^https?:\/\//i.test(u) ? u : 'https://' + u);
const bots = list(inp('bots', 'GPTBot,OAI-SearchBot,ChatGPT-User,ClaudeBot,Claude-User,Claude-SearchBot,PerplexityBot,Google-Extended,Applebot-Extended,CCBot'));
const ignore = new Set(list(inp('ignore-bots')).map(x => x.toLowerCase()));
const expectBlock = inp('expect', 'allow').toLowerCase() === 'block';
const requireLlms = inp('require-llms-txt', 'false') === 'true';
const maxLinks = Math.max(0, Number(inp('check-llms-links', '20')) || 0);
const failOnWarn = inp('fail-on-warning', 'false') === 'true';

const esc = s => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const annot = (lvl, msg) => console.log(`::${lvl}::${esc(msg)}`);
const UA = 'ai-crawler-check-action/1.0 (+https://github.com/wiks-sq/ai-crawler-check-action)';

function get(u, hops = 0) {
  return new Promise(resolve => {
    let url;
    try { url = new URL(u); } catch (e) { return resolve({ error: 'bad URL' }); }
    const lib = url.protocol === 'https:' ? https : http;
    const r = lib.request(url, { method: 'GET', timeout: 15000, headers: { 'user-agent': UA, accept: '*/*' } }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 5) {
        res.resume();
        return resolve(get(new URL(res.headers.location, u).toString(), hops + 1));
      }
      const chunks = []; let n = 0;
      res.on('data', c => { n += c.length; if (n < 2e6) chunks.push(c); });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), url: u }));
      res.on('error', e => resolve({ error: e.message }));
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', e => resolve({ error: e.message }));
    r.end();
  });
}

// robots.txt parsing (RFC 9309 style: most specific user-agent group, longest matching rule wins, Allow wins ties)
function parseRobots(text) {
  const groups = []; let cur = null, lastWasUA = false;
  for (let line of text.split(/\r?\n/)) {
    line = line.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const k = m[1].toLowerCase(), v = m[2].trim();
    if (k === 'user-agent') {
      if (!cur || !lastWasUA) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(v.toLowerCase()); lastWasUA = true;
    } else {
      lastWasUA = false;
      if (cur && (k === 'allow' || k === 'disallow')) cur.rules.push({ allow: k === 'allow', path: v });
    }
  }
  return groups;
}
function ruleMatch(path, pat) {
  if (!pat) return -1;
  const re = new RegExp('^' + pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
  return re.test(path) ? pat.replace(/\*/g, '').length : -1;
}
function allowed(groups, bot, path) {
  const b = bot.toLowerCase();
  let g = groups.filter(x => x.agents.some(a => a !== '*' && b.includes(a)));
  let how = 'named group';
  if (!g.length) { g = groups.filter(x => x.agents.includes('*')); how = '* group'; }
  if (!g.length) return { ok: true, how: 'no matching group' };
  let best = -1, ok = true;
  for (const grp of g) for (const r of grp.rules) {
    const l = ruleMatch(path, r.path);
    if (l > best || (l === best && r.allow)) { best = l; ok = r.allow; }
  }
  return { ok, how };
}

const looksHtml = b => /^\s*<(!doctype|html|head|body)/i.test(b);

async function checkSite(base) {
  const origin = new URL(base).origin;
  const res = [];
  const add = (level, name, msg) => res.push({ level, name, msg });

  // robots.txt
  const rb = await get(origin + '/robots.txt');
  let groups = [];
  if (rb.error) add('warning', 'robots.txt', 'Could not fetch /robots.txt: ' + rb.error);
  else if (rb.status >= 500) add('error', 'robots.txt', `/robots.txt returns HTTP ${rb.status}; crawlers may treat the whole site as disallowed.`);
  else if (rb.status !== 200 || looksHtml(rb.body)) add('notice', 'robots.txt', `No usable /robots.txt (HTTP ${rb.status}). All crawlers are allowed by default.`);
  else groups = parseRobots(rb.body);
  if (!rb.error && rb.status === 200 && !looksHtml(rb.body)) {
    const blocked = [], open = [];
    for (const bot of bots) {
      if (ignore.has(bot.toLowerCase())) continue;
      (allowed(groups, bot, '/').ok ? open : blocked).push(bot);
    }
    if (!expectBlock) {
      if (blocked.length) add('error', 'AI crawler access', 'robots.txt blocks the homepage for: ' + blocked.join(', ') + '. Remove the rule, or list them in ignore-bots if intentional.');
      else add('pass', 'AI crawler access', 'robots.txt allows all tested AI bots (' + open.length + ').');
    } else {
      if (open.length) add('error', 'AI crawler access', 'Expected blocked but robots.txt allows: ' + open.join(', ') + '.');
      else add('pass', 'AI crawler access', 'robots.txt blocks all tested AI bots.');
    }
    if (!/^\s*sitemap\s*:/im.test(rb.body)) add('warning', 'Sitemap', 'robots.txt has no Sitemap: line.');
    const star = allowed(groups, 'SomeOtherBot', '/');
    if (groups.length && !star.ok) add('warning', 'robots.txt', 'User-agent: * disallows the homepage, so search crawlers are blocked too.');
  }

  // llms.txt
  const ll = await get(origin + '/llms.txt');
  if (ll.error) add(requireLlms ? 'error' : 'warning', 'llms.txt', 'Could not fetch /llms.txt: ' + ll.error);
  else if (ll.status === 404 || ll.status === 410 || (ll.status === 200 && looksHtml(ll.body))) {
    add(requireLlms ? 'error' : 'notice', 'llms.txt', ll.status === 200 ? '/llms.txt returns an HTML page (likely a soft 404), not a text file.' : '/llms.txt not found (optional proposal).');
  } else if (ll.status !== 200) add('error', 'llms.txt', `/llms.txt returns HTTP ${ll.status}.`);
  else {
    const body = ll.body.replace(/^﻿/, '');
    const ct = String(ll.headers['content-type'] || '');
    const probs = [];
    if (!/^#\s+\S/.test(body.trimStart())) probs.push('first line must be a "# Title" H1');
    if (!body.trim()) probs.push('file is empty');
    if (ct && !/text\/(plain|markdown)/i.test(ct)) probs.push('content-type is ' + ct + ' (expected text/plain or text/markdown)');
    const links = [...body.matchAll(/\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g)].map(m => m[2]);
    if (probs.length) add('error', 'llms.txt', 'Invalid llms.txt: ' + probs.join('; ') + '.');
    else if (!links.length) add('warning', 'llms.txt', 'Valid H1 but no markdown links to pages; a "- [Title](url): note" list is the usual body.');
    else add('pass', 'llms.txt', `Valid structure (${links.length} link${links.length === 1 ? '' : 's'}).`);
    if (maxLinks && links.length) {
      const uniq = [...new Set(links.map(l => { try { return new URL(l, origin + '/llms.txt').toString(); } catch (e) { return null; } }))].filter(l => l && /^https?:/.test(l)).slice(0, maxLinks);
      const bad = [];
      for (const l of uniq) { const r = await get(l); if (r.error || r.status >= 400) bad.push(`${l} (${r.error || r.status})`); }
      if (bad.length) add('error', 'llms.txt links', 'Broken links in llms.txt: ' + bad.join(', '));
      else if (uniq.length) add('pass', 'llms.txt links', uniq.length + ' links checked, all reachable.');
    }
  }

  // homepage: X-Robots-Tag + meta robots
  const hp = await get(origin + '/');
  if (hp.error || !hp.status) add('warning', 'Homepage', 'Could not fetch homepage: ' + (hp.error || 'no response'));
  else {
    const found = [];
    const xr = hp.headers['x-robots-tag'];
    if (xr) found.push({ src: 'X-Robots-Tag header', val: String(xr) });
    for (const m of hp.body.matchAll(/<meta\s+[^>]*>/gi)) {
      const tag = m[0];
      const n = (tag.match(/name\s*=\s*["']([^"']+)["']/i) || [])[1];
      const c = (tag.match(/content\s*=\s*["']([^"']*)["']/i) || [])[1];
      if (n && c !== undefined && (/^robots$/i.test(n) || bots.some(b => b.toLowerCase() === n.toLowerCase()))) found.push({ src: `<meta name="${n}">`, val: c });
    }
    const hard = [], soft = [];
    for (const f of found) {
      const v = f.val.toLowerCase();
      if (/\b(noindex|none)\b/.test(v)) hard.push(`${f.src}: ${f.val}`);
      else if (/\b(noai|noimageai|nosnippet|noarchive)\b/.test(v)) soft.push(`${f.src}: ${f.val}`);
    }
    if (hard.length && !expectBlock) add('error', 'Meta robots', 'Homepage is excluded from indexing: ' + hard.join('; '));
    if (soft.length && !expectBlock) add('warning', 'Meta robots', 'Homepage opts out of AI use or snippets: ' + soft.join('; '));
    if (!hard.length && !soft.length) add('pass', 'Meta robots', 'No noindex/noai/nosnippet directives on the homepage.');
  }
  return res;
}

(async () => {
  if (!urls.length) { annot('error', 'Input "urls" is empty'); process.exit(1); }
  const report = []; let errors = 0, warns = 0;
  let md = '## AI crawler readiness\n\n| Site | Check | Result | Details |\n|---|---|---|---|\n';
  for (const u of urls) {
    const host = new URL(u).host;
    const rs = await checkSite(u);
    report.push({ site: host, results: rs });
    for (const r of rs) {
      const icon = { pass: '✅', notice: 'ℹ️', warning: '⚠️', error: '❌' }[r.level];
      md += `| ${host} | ${r.name} | ${icon} | ${r.msg.replace(/\|/g, '\\|')} |\n`;
      if (r.level === 'error') { errors++; annot('error', `${host}: ${r.name}: ${r.msg}`); }
      else if (r.level === 'warning') { warns++; annot('warning', `${host}: ${r.name}: ${r.msg}`); }
      else if (r.level === 'notice') annot('notice', `${host}: ${r.name}: ${r.msg}`);
      else console.log(`PASS ${host}: ${r.name}: ${r.msg}`);
    }
  }
  const json = JSON.stringify(report);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `result<<EOF_RESULT\n${json}\nEOF_RESULT\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(`\n${errors} error(s), ${warns} warning(s) across ${urls.length} site(s).`);
  process.exit(errors || (failOnWarn && warns) ? 1 : 0);
})();
