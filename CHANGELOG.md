# Changelog

## 0.1.0 — Unreleased

- Preserve the original discovery, SHA-256 inventory, browser decoding, responsive screenshots, SVG previews and offline catalog.
- Use the pinned local Playwright library and disposable contexts. Default to Firefox on every platform.
- Keep page text and raw URLs out of reports. Use credential-free, size-limited secondary downloads and report partial runs.
- Stop scrolling, downloads and subsequent views on network denial or rate limiting.
- Add original fixtures, browser and CLI integration tests, and clean project installation checks for five agent targets.
- Flag enlarged images, possible tracking pixels, probable responsive variants, uniform screenshots and identical captures while keeping original bytes.
- Print the resolved output directory and retain verified media in partial reports even when no screenshot survived.
- Keep secondary downloads within the original and explicit origins, reject additional credential parameters and remove direct SVG links in new catalogs.
- Document field results, installation recovery, network restrictions and private output handling.
