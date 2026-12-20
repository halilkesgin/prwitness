---
"prwitness": minor
---

Download Chromium automatically on first use. `init` and `verify` install the headless Chromium build that PRWitness's own Playwright needs, so `npx playwright install chromium` is no longer a setup step. `verify` now checks the browser before building, so a missing or broken browser fails in seconds instead of after the builds. Install commands in error messages are pinned to the bundled Playwright version, and missing Linux system libraries get their own message. Set `PRWITNESS_NO_BROWSER_DOWNLOAD=1` to turn the download off.
