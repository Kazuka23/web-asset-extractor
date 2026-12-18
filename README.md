# Web Asset Extractor

[![CI status](https://github.com/Kazuka23/web-asset-extractor/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Kazuka23/web-asset-extractor/actions/workflows/test.yml)

Web Asset Extractor is an [Agent Skill](https://agentskills.io/specification) for inventorying the visual assets of an authorized public webpage. It captures desktop and mobile screenshots, finds browser-delivered and declared media, decodes images and fonts, and builds an offline catalog. Files are deduplicated by SHA-256.

## Quick start

With Node.js 22.20+ and Git, run these commands in a trusted project for Codex. Review the source before installation. Other agent targets are listed below.

```sh
npx skills add Kazuka23/web-asset-extractor --skill web-asset-extractor -a codex --copy
cd .agents/skills/web-asset-extractor
npm ci --ignore-scripts
npx playwright install firefox
node scripts/extract.mjs --help
```

Restart the agent in the project and [request a capture](#use). For installation, network denial, browser or output issues see [troubleshooting](docs/TROUBLESHOOTING.md).

## Install the skill

Use a maintained Node.js release (22.20+ for the [skills CLI](https://github.com/vercel-labs/skills)), npm with npx, and Git for remote installs. The extractor requires Node.js 20.3 or newer. A compatible agent needs permission to run local scripts, write private output and access the requested page.

Run the command for your agent from your project directory, then [install Playwright locally](#install-playwright-locally).

| Agent | Project installation | How to request a capture |
| --- | --- | --- |
| Codex | `npx skills add Kazuka23/web-asset-extractor -a codex --copy` | Name `$web-asset-extractor` in your prompt. |
| Claude Code | `npx skills add Kazuka23/web-asset-extractor -a claude-code --copy` | Use `/web-asset-extractor` followed by the request. |
| Gemini CLI | `npx skills add Kazuka23/web-asset-extractor -a gemini-cli --copy` | Ask for the skill by name in a project session. |
| Antigravity | `npx skills add Kazuka23/web-asset-extractor -a antigravity --copy` | Name the skill in a workspace request. |
| Cursor | `npx skills add Kazuka23/web-asset-extractor -a cursor --copy` | Name the skill in Agent chat. |

To install from the release ZIP, extract the `web-asset-extractor` folder beside your project and replace `Kazuka23/web-asset-extractor` in the command with `../web-asset-extractor`. Use a clean copy because local installs can include ignored files, dependencies and private captures.

For another compatible agent, use its [skills CLI target](https://github.com/vercel-labs/skills/blob/main/docs/agents.md) or copy the complete `web-asset-extractor` folder into its skill discovery directory. Keep the folder name and relative script paths intact. The root `SKILL.md` is the shared entry point. `agents/openai.yaml` is optional Codex interface metadata. The Node.js scripts also run directly.

## Install Playwright locally

The skill installer copies files. **Run these commands in the installed skill folder containing `package-lock.json`**, once per copy and after updates. For the project installs above this is `.agents/skills/web-asset-extractor`, or `.claude/skills/web-asset-extractor` for Claude Code. For direct use, run them in the repository root.

```sh
npm ci --ignore-scripts
npx playwright install firefox
```

The lockfile pins the local `playwright` library to 1.66.0. It loads relative to the scripts. The second command installs its matching Firefox browser in Playwright's browser cache. A global CLI or an ordinary Firefox installation alone cannot supply these dependencies. Downloads require access to the package registry and browser distribution or populated caches. Linux may need [system libraries](https://playwright.dev/docs/browsers#install-system-dependencies). In Windows PowerShell, use `npm.cmd` and `npx.cmd` if script shims are blocked.

## Use

Start a session in the project after setup. For example, ask your agent to “Use web-asset-extractor on https://example.org/ for both layouts. Keep the output private and report any missing assets.” Substitute an authorized public URL with media. The example domain can produce an empty inventory.

For direct use from a private workspace, replace `<skill-dir>` with the installed folder and choose a new output path. The CLI prints its resolved directory after creation. Keep this path and the output private.

```sh
node "<skill-dir>/scripts/extract.mjs" "https://example.org/" "./asset-review"
node "<skill-dir>/scripts/report.mjs" "./asset-review"
```

Only run the second command on a completed report. It works offline with Node.js alone. Open `catalog.html` locally, check `manifest.json` for placements and source aliases, `manifest.csv` for a compact inventory and `unavailable.json` for omissions. Screenshots live in `screenshots/`, verified originals in `assets/` and derived SVG previews in `previews/`. The checker verifies hashes, CSV, findings and catalog consistency. It cannot establish completeness or authenticate a replaced manifest.

| Option | Behavior |
| --- | --- |
| `--browser` | `firefox` by default on all platforms. Other choices are Playwright `chromium` or `webkit`, installed Chrome (`chrome`) or Edge (`msedge`). |
| `--view` | `both` (default), `desktop` (1440 × 960), `mobile` (390 × 844) |
| `--sections`, `--max-height` | Up to 6 clips by default (0–30). Skip full pages over 30000 CSS pixels (1–50000). |
| `--steps`, `--wait` | 45 scroll steps (1–150), 750 ms settling time (0–15000) |
| `--limit`, `--mb` | Per view, 250 payloads (1–1500) and 40 MiB (1–100), 24 MiB per payload |
| `--browser-only` | Skip secondary downloads. The page still uses the network. |
| `--origin` | Repeat to allow additional authorized origins for secondary downloads. The default is the original requested origin, even after navigation redirects. |
| `--click` | One unique selector for an authorized, reversible view control |

A network denial, HTTP 429 or access refusal (401, 403, 407) stops the current capture, including scrolling, queued downloads and subsequent views. Work already captured can still be validated locally. Check the exit code and any findings before using the results.

- **0** means a verified report. Individual resources can still be missing.
- **1** means a fatal failure or invalid report. The output folder might be absent or incomplete.
- **2** means a partial run or no decodable media. Inspect screenshots for challenges and blank pages.

Retry only after conditions change, using a fresh directory. Never disable TLS, sandboxing or network controls. Setting `WEB_ASSET_EXTRACTOR_OFFLINE=1` prevents live extraction. The runner also respects `CODEX_SANDBOX_NETWORK_DISABLED=1`.

## Privacy and scope

Never pass secrets in arguments, selectors or URLs. Shell history may record them. Each view uses a disposable context. Browser traffic can include cookies set during that visit. Secondary requests omit credentials and reject redirects. Reports use randomized source aliases. Compare hashes across runs.

Page JavaScript, browser requests and redirects can reach external and private hosts. `--origin` only scopes secondary downloads. There is no private-IP or DNS isolation in the extractor. Use a trusted public URL and an isolated environment whose network policy blocks sensitive destinations. Never expose this CLI as a service accepting arbitrary URLs. Leave consent choices unchanged.

URL checks reject common credential parameters but cannot recognize every secret. Originals and screenshots can contain private information, metadata or active SVG content. Keep them outside shared folders and source control. The catalog displays SVGs as images without direct download links. Never serve or execute untrusted captures.

## Compatibility and limits

**Windows validation passed all 22 tests** in PowerShell outside the Codex sandbox. This included 20 offline tests, one Firefox integration test and one end-to-end CLI test. No tests failed, skipped or were cancelled. `npm audit` reported zero vulnerabilities at validation time.

[GitHub Actions](https://github.com/Kazuka23/web-asset-extractor/actions/workflows/test.yml) passed the earlier 18-test suite on Windows, Ubuntu and macOS. Check the workflow run for the specific commit when verifying cross-platform coverage of the expanded suite.

**Project installation** was verified with skills CLI 1.11.0 on Windows and Ubuntu for Codex, Claude Code, Gemini CLI, Antigravity and Cursor. Public GitHub installation and **native Codex execution** also succeeded in field testing. Native execution in the other four agents remains unverified.

Firefox is the tested browser. Other browser channels remain unverified. See the [Playwright system requirements](https://playwright.dev/docs/intro#system-requirements) for desktop platforms. Mobile hosts and systems unable to launch sandboxed browser subprocesses are unsupported for live capture. Restricted environments can still verify saved reports.

Viewports approximate responsive layouts. Roles are inferred. Lazy content, cross-origin styles, closed shadow trees, frames, video, canvas, animation layers and SVG dependencies can be incomplete. Budgets limit retained payloads, not total traffic, memory, screenshots or derived files.

## Reading quality warnings

One complex site yielded 60 verified assets despite HTTP 429, tiny images, repeated variants, blank screenshots, a privacy dialog and an SVG decode failure. A simpler portfolio produced useful visuals. Verification checks file integrity and decoding. Inspect each layout for coverage.

The manifest, CSV and catalog flag possible 1×1 tracking pixels or spacers and raster images displayed at least twice their native size in both dimensions. Images up to 96 pixels on the longest side at that enlargement are possible placeholders. Probable size groups use related URLs with numeric sizing or quality parameters and similar proportions. The group ID points to the largest candidate. These hints can miss renamed files or group distinct images. Original bytes and SHA-256 identities are preserved. No image is upscaled to replace missing detail.

Screenshot warnings cover identical bytes and uniform non-interlaced 8-bit RGB or RGBA PNGs up to 64 MiB of filtered data. Near-blank pages, similar artwork and visual correctness still need human review. A partial report may contain assets without screenshots. Its offline integrity check can pass even when extraction exited 2.

See [contributing and testing](CONTRIBUTING.md) and the [changelog](CHANGELOG.md). The [MIT license](LICENSE) covers this project and its original fixtures. Rights in extracted material remain with their respective holders.
