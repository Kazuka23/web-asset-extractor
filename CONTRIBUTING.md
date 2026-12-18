# Contributing

Use a clean checkout named `web-asset-extractor` and follow the [setup](README.md#install-playwright-locally). Run the tests from its root.

```sh
npm test
npm run test:browser
npm run test:cli
```

The first command needs only Node.js. It covers the CLI, simulated browser events, cancellation, downloads, publication and tamper detection. Both integration suites require the locked local Playwright dependency and matching Firefox. All suites use temporary directories. Add small original fixtures for changes to discovery, decoding and verification.

Expect 20 offline passes and one pass from each integration suite. Treat failures, skips and blocked tests as release blockers. See [troubleshooting](docs/TROUBLESHOOTING.md) for permitted recovery. Run `npm audit` with approved registry access and review changes to lockfile integrity and engine requirements.

The original `tests/fixtures/solid.png` is a 2×5 RGB image with every pixel set to #fffefd and scanlines using PNG filters 0 through 4 in sequence. Keep quality flags advisory. Include regression checks for original bytes, private data exclusion and partial results. Compare the ZIP entry list and contents with the reviewed allowlist before distribution.

The browser test intercepts every request before opening a page. It serves fixture responses for a reserved invalid domain and blocks other destinations, WebSockets and service workers. Firefox offline emulation can reject navigation before interception, so only the separate media validation context uses it. Keep secondary downloads disabled and never forward fixture requests to the network.

The CLI test starts a temporary server on an ephemeral IPv4 loopback port. It runs the real extractor and report commands in subprocesses, checks both viewports, and verifies that a secondary HTTP 429 preserves the first view and stops the next. It requires a host that permits loopback connections and sandboxed browser tabs. Neither integration suite relies on a public website.

For release checks, validate the root with `skills-ref validate .` from the [Agent Skills reference tools](https://agentskills.io/specification) and the skill-creator quick validator if available. Test each project install from a clean export before installing dependencies into it. Keep the installed skill directory separate from the project root when running `npm ci`. Record the operating system, browser, target agent and which checks actually ran.

Review `git status --short --untracked-files=all` and `git diff --cached`. The ignore file allows only reviewed source locations. Extend it deliberately when adding files. Never include captures, browser state, credentials, logs, private links, or third-party fixtures. Use synthetic examples in issues. For security concerns contact the maintainer privately with a minimal reproduction and affected version.
