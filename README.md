# AI Crawler Readiness Check (GitHub Action)

Fail or warn your CI when a site **blocks AI crawlers by accident**, ships a **broken `llms.txt`**, or hides pages with `noindex`/`noai` directives. Zero dependencies, Node 20, one HTTP GET per file.

Other Marketplace actions *generate* `llms.txt`. This one **guards** the result: a deploy that adds `Disallow: /` for everything, drops `llms.txt` links that now 404, or ships an HTML soft-404 as `llms.txt` turns the build red.

## What it checks

| Check | Level |
|---|---|
| `robots.txt` blocks the homepage for GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-User, Claude-SearchBot, PerplexityBot, Google-Extended, Applebot-Extended, CCBot (RFC 9309 matching: named group, longest rule wins) | error |
| `robots.txt` returns 5xx | error |
| `User-agent: *` disallows `/` | warning |
| No `Sitemap:` line | warning |
| `/llms.txt` is HTML (soft 404), empty, has no `# Title`, wrong content-type, or returns an error | error |
| Links inside `llms.txt` return 4xx/5xx (first 20 by default) | error |
| `llms.txt` missing | notice (error with `require-llms-txt: true`) |
| `noindex`/`none` in `X-Robots-Tag` or `<meta name="robots">` (also per-bot meta like `GPTBot`) on the homepage | error |
| `noai`, `noimageai`, `nosnippet`, `noarchive` | warning |

Results appear as annotations and in the job summary.

## Usage

```yaml
name: ai-crawler-check
on:
  schedule: [{ cron: '0 6 * * 1' }]
  workflow_dispatch:
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: wiks-sq/ai-crawler-check-action@v1
        with:
          urls: |
            https://example.org
            https://docs.example.org
          ignore-bots: CCBot        # blocked on purpose
          require-llms-txt: true
```

Want to **block** AI training crawlers and prove it? Use `expect: block` with `bots: GPTBot,ClaudeBot,CCBot,Google-Extended`.

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `urls` | required | sites, newline or comma separated |
| `bots` | 10 common AI agents | user-agents to test |
| `expect` | `allow` | `allow` fails if a bot is blocked; `block` fails if one is allowed |
| `ignore-bots` | – | skip these bots |
| `require-llms-txt` | `false` | missing file fails |
| `check-llms-links` | `20` | links probed (0 = off) |
| `fail-on-warning` | `false` | warnings fail the run |

Output `result`: JSON report.

## Example output

```
::error::example.org: AI crawler access: robots.txt blocks the homepage for: GPTBot, ClaudeBot. Remove the rule, or list them in ignore-bots if intentional.
::warning::example.org: llms.txt: Valid H1 but no markdown links to pages; ...
PASS example.org: Meta robots: No noindex/noai/nosnippet directives on the homepage.
1 error(s), 1 warning(s) across 1 site(s).
```

## Limits

Checks only what is publicly served: the homepage rule set, not every path; CDN/WAF rules that block bots by IP are invisible to a robots check. `llms.txt` is an unofficial proposal, so a missing file is only a notice by default.

## More

Free web checkers and the SiteReady MCP server (headers, TLS, redirects, mail DNS, AI crawlers): https://siteready.marginnotes.me · https://gigs.marginnotes.me/tools/ · sibling action: [site-health-action](https://github.com/wiks-sq/site-health-action)

MIT licensed.

---

Free and open source. If it saves you time, you can [buy me a coffee](https://buymeacoffee.com/wikssq) ☕
