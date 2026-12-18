# Troubleshooting Web Asset Extractor

Field observations include recurring Codex network denial, a privacy dialog, HTTP 429, small or repeated images, blank captures and one SVG decode failure. The Firefox interception problem below occurred in testing. Other entries describe possible causes and environment checks. A symptom alone does not identify its cause.

Examples use PowerShell. Run installer commands in the project, dependency and test commands in the skill directory, and live captures in a private workspace. On macOS and Linux use `npm` and `npx` without `.cmd`. Keep diagnostics local and redact paths, URLs, account names and tokens before sharing.

## Installation and upgrades

### Commands missing, unsupported engine or script execution blocked

Check `Get-Command node,npm.cmd,npx.cmd,git`, `node -v`, `npm.cmd -v` and `git --version`. A stale PATH or a blocked PowerShell shim can hide a working installation. Use the Windows command shims above without changing execution policy. Install a maintained Node.js with npm and npx, and Git for remote sources. Reopen the terminal and repeat the checks.

The [Skills CLI](https://github.com/vercel-labs/skills) 1.11.0 needs Node 22.20.0 or newer. Direct execution needs at least 20.3.0 for [AbortSignal.any](https://nodejs.org/api/globals.html#static-method-abortsignalanysignals). Playwright 1.66.0 requires Node 20+. Prefer a maintained LTS satisfying all three. Check `npx.cmd skills --version` and `node scripts/extract.mjs --help` in their respective directories.

### Missing skill, wrong copy or stale dependencies

Compare `npx.cmd skills list` with `npx.cmd skills list -g`. Project copies apply in that workspace. Global copies apply across projects for that user. Check which folder the agent discovered before updating. Prefer a project install from a reviewed source.

```powershell
npx.cmd skills add Kazuka23/web-asset-extractor --skill web-asset-extractor -a codex --copy
npx.cmd skills list
npx.cmd skills check
```

Use `-g` on add only for an intentional global install. See [CLI commands](https://github.com/vercel-labs/skills/blob/main/docs/commands.md) and check `npx.cmd skills update --help` for the scope supported by your version. Review upstream changes, then update the intended copy or reinstall from the reviewed source in the same scope. Restart the agent and confirm its path. A missing module after installation usually means only the skill files were copied.

From that copy, verify `Test-Path .\package-lock.json`, run `npm.cmd ci --ignore-scripts` in this dedicated directory (it replaces local node_modules), then `npm.cmd ls --all`. Expect matching playwright and playwright-core versions. Resolve registry or integrity errors with the package administrator before proceeding.

### Garbled prompts, stray input or installer warnings

Interactive terminals can paste control sequences into a selection. Cancel with Ctrl+C, open a fresh terminal, check `Get-Location` and `npx.cmd skills add --help`, then enter one command at a time. For unattended use only after reviewing the source, destination and overwrite risk, append `-y` to the explicit scoped add command. Verify the resulting file location with `npx.cmd skills list`.

[find-skills](https://github.com/vercel-labs/skills/tree/main/skills/find-skills) is optional. If needed, review it independently before `npx.cmd skills add vercel-labs/skills --skill find-skills -a codex`. Check the named package, version and finding in each installer warning. A third-party finding is separate from an extractor dependency audit. Stop on unresolved concerns, consult the maintainer and verify the reviewed version before continuing. No discovery skill is needed to run extraction.

## Browser setup and tests

### Executable missing, launch failure or crashed tab

Ordinary Firefox lacks Playwright's patches. A different user, environment, cache cleanup or library update can leave the matching build unavailable. In the skill copy run

```powershell
Get-Item Env:PLAYWRIGHT_BROWSERS_PATH -ErrorAction SilentlyContinue
node -p "require('playwright').firefox.executablePath()"
npx.cmd playwright install --list
npx.cmd playwright install firefox
Test-Path (node -p "require('playwright').firefox.executablePath()")
npm.cmd run test:browser
```

Install and run as the same user with the same cache setting. Default caches are `%USERPROFILE%\AppData\Local\ms-playwright`, `~/Library/Caches/ms-playwright` on macOS and `~/.cache/ms-playwright` on Linux. Use approved download channels. See [browser installation and cache](https://playwright.dev/docs/browsers) and [system requirements](https://playwright.dev/docs/intro#system-requirements). Missing Linux libraries, unsupported hosts and subprocess policy can break a launch even with the executable present. Ask the administrator for dependencies or use a supported, authorized desktop or CI runner. A tab crash alone does not establish a policy failure. Confirm a passing browser test.

### NS_ERROR_OFFLINE, pending promises or hanging tests

In earlier Firefox testing, offline emulation could reject navigation before a routed 429 response. Run `npm.cmd run test:browser` separately from `npm.cmd run test:cli`. Check the environment flags below. The browser fixture intercepts traffic before navigation and keeps offline emulation for decoding. The CLI fixture requires permitted local loopback. Neither test needs a public target.

For a hang, inspect `Get-Process node,firefox -ErrorAction SilentlyContinue | Select-Object Id,StartTime`. Interrupt only your test with Ctrl+C. Check that handlers settle, browser contexts close and the fixture server shuts down even on errors. Preserve the expected 429 and network guards. Verify each suite exits on its own with one pass, no skipped tests and no asynchronous errors. Escalate persistent failures with sanitized logs.

## Codex and Windows

### Network disabled, ERR_NETWORK_ACCESS_DENIED or offline mode

Recurring denial across new sessions was observed. A command approval can authorize execution while the process still has no network access. Check `/status` in Codex and inspect the actual runner environment.

```powershell
Get-Item Env:CODEX_SANDBOX_NETWORK_DISABLED,Env:WEB_ASSET_EXTRACTOR_OFFLINE -ErrorAction SilentlyContinue
Get-Location
Test-Path .\.codex\config.toml
```

Either flag set to `1` stops live extraction before output creation. Do not clear sandbox flags. Respect intentional offline mode. Use `node scripts/report.mjs "<existing-output>"` for a completed local report. `--browser-only` still needs networking.

Only if policy permits, use an approved session setting for a one-off run, for example `codex --sandbox workspace-write --ask-for-approval on-request -c sandbox_workspace_write.network_access=true`. For recurring work prefer a **trusted project's** `.codex/config.toml` over a global change. Network permission applies to commands throughout that scope. Review existing settings with the project owner first. Merge these keys, placing both root keys before any table and the network key inside the named table exactly once.

```toml
sandbox_mode = "workspace-write"
approval_policy = "on-request"

[sandbox_workspace_write]
network_access = true
```

A global setting resolved repeated denials in the reported environment. It is optional and broader in scope (`~/.codex/config.toml` or `config.toml` under `CODEX_HOME`). Session overrides, project trust and managed requirements affect the effective policy. Start a new session in the intended project, check `/status` and the flags again, then verify with one authorized public page if permitted. Status alone cannot prove connectivity. If policy still blocks access, stop and consult the administrator. See [configuration layers](https://developers.openai.com/codex/config-basic), [configuration reference](https://developers.openai.com/codex/config-reference), [security](https://developers.openai.com/codex/security) and [slash commands](https://developers.openai.com/codex/cli/slash-commands).

### Windows sandbox setup refresh errors or Git ownership failures

Refresh errors may involve managed permissions or a stale workspace. Reopen the trusted project and check `/status`. For a specific Git error, compare results in an authorized normal terminal at the repository root.

```powershell
whoami
git rev-parse --show-toplevel
Get-Item -Force -LiteralPath .git | Select-Object FullName,Attributes,LinkType,PSIsContainer
Get-Acl -LiteralPath .git | Select-Object Owner
icacls.exe ".git"
git status --short
```

A read-only sandbox can be intentional. Do not change permissions for a policy restriction. If the path is a file, link, reparse point, worktree pointer or managed location, stop and consult the owner. Only for a confirmed incorrect owner on this exact ordinary directory, an authorized administrator can restore the independently verified owner using `icacls.exe ".git" /setowner "DOMAIN\ApprovedOwner"` with the actual approved account. Never automate this or propagate changes to descendants. Recheck the owner and Git status, restart the session and verify refresh. See [Microsoft icacls](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls).

## Capture and output

### Access refusals, challenges, rate limits or timeouts

Check the exit code immediately, then inspect `Get-Content "$out/unavailable.json"` locally if present and review screenshots. HTTP 401 and 403 indicate authentication or access issues, 407 a proxy requirement, and 429 rate limiting. A challenge can also look like a successful HTML response. Stop on any wall. Do not supply session data, solve challenges automatically or repeatedly retry. For proxy issues consult the administrator. For 429 honor Retry-After and wait for authorization and capacity. Verify any later permitted run once in a fresh directory.

A timeout can reflect slow rendering, a blocked resource or a page exceeding capture limits. Check the failed view and browser test. Only after ruling out restrictions, try one authorized layout with `--view desktop --browser-only`. Check the manifest, screenshots and remaining omissions.

### Privacy dialogs, lazy content, blank shots and missing media

Review screenshots, `manifest.json` and `unavailable.json` together. Consent overlays can mask a page, and delayed or offscreen content may never render. Keep consent unchanged. On an unrestricted page, a modest `--wait 1500` may help rendering. Compare fresh captures manually. Solid frames and identical PNG bytes are flagged heuristically. Other blank-looking frames may be missed.

A tiny image can be a placeholder or spacer. Compare native dimensions, placement boxes, variant groups and SHA-256 values. Keep all originals. Use the largest verified appropriate variant if available. Never upscale or infer missing pixels. An SVG may depend on external fonts, styles or references, or fail offline decoding. Check the preview and rejection list. Never execute raw SVG or fetch hidden dependencies to force a decode. Request an authorized standalone original if necessary.

### Missing output, temporary directories and exit codes

Relative paths resolve from the invoking directory. Choose a unique, nonexistent child of a private workspace with restricted inherited permissions. Record the printed absolute path locally. For example, replace the skill path and example URL before use.

```powershell
Get-Location
$out = Join-Path (Get-Location) ('.asset-review-' + [guid]::NewGuid())
node "<skill-dir>/scripts/extract.mjs" "https://example.org/" "$out"
$code = $LASTEXITCODE
$code
Test-Path -LiteralPath $out
[IO.Path]::GetTempPath()
```

Exit 0 means a verified inventory with possible omissions. Exit 2 means partial capture or no decoded assets. Exit 1 means a fatal error, including an existing destination, blocked environment or launch failure. Early failures may create nothing. Preserve incomplete folders. Check `Get-ChildItem -Force -LiteralPath $out` if present. Test directories are temporary and normally removed. Session storage may disappear at shutdown. Keep private results in approved durable storage.

For a published report run `node "<skill-dir>/scripts/report.mjs" "$out"` and check `$LASTEXITCODE`. A passing consistency check can still describe a partial capture. If files are missing or hashes differ, preserve the evidence and investigate before relying on it.
