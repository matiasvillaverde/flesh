# Contributing to Flesh

Start with the [build instructions](README.md#try-it) and a disposable daybook. Keep reproductions small and use synthetic data. Report sensitive problems [privately](SECURITY.md).

## Find the right layer

| Change | Start here |
| --- | --- |
| Commands, intent selection and policy | [engine/decide.blood](engine/decide.blood) |
| Task order, search and excerpts | [engine/rank.blood](engine/rank.blood) and [host/app.mjs](host/app.mjs) |
| Scoring and model instructions | [engine/decisions.blood](engine/decisions.blood) |
| Reviews, version checks and SQLite | [host/store.mjs](host/store.mjs) |
| Local models, identity and plan access | [host/models.mjs](host/models.mjs) and [host/chatgpt.mjs](host/chatgpt.mjs) |
| Public pages and renderer isolation | [User request and transport](host/public-page.mjs), [browser tool](host/browser.mjs), [renderer](host/renderer.mjs) and [installer](tools/browser.mjs) |
| Loopback server, CLI and browser | [host/server.mjs](host/server.mjs), [host/cli.mjs](host/cli.mjs) and [web/](web/) |

Blood consumes a bounded JSON request over standard input and returns a decision. The host owns authentication, persistence and side effects. Keep model suggestions separate from the user's authorization. A rejected, changed, expired or reused approval must leave the active records unchanged. Never silently retry a request that could already have consumed plan usage.

## Check a change

```sh
npm ci --ignore-scripts
./flesh build
./flesh check --full
```

The build pins Blood 0.0.23, checks the package, runs the native tests and repeats the seeded properties with 32 seeds each. It writes the binary and a source stamp under `.build/`. Rebuild after changing any Blood file.

The full check runs the Node tests and a headless Chromium session. Set `CHROMIUM` to an executable path if needed. Use `./flesh check` for the Node suite alone after building. These checks use temporary profiles, loopback model fixtures and an in-process identity provider. No personal account or model weights are required.

The [browser tests](tests/browse.test.mjs) supply synthetic pages and connection fixtures. The native rendering test needs the pinned browser and Bubblewrap. Check for skipped tests when qualifying a browser change. Run `./flesh doctor` and verify `tools.browse.ready`. Build from a verified local archive with `FLESH_BROWSER_ARCHIVE` for network-isolated checks. For a live smoke test, use `./flesh browse https://bloodbrowser.context.dev/` with a disposable profile. Expect a page source, no new review and zero model calls.

For optional live local model trials, configure both models as described in [Local settings](README.md#local-settings), then run `node tests/live.mjs` with those environment variables. This sends synthetic requests to the configured servers. The page trial supplies a fictional timetable and checks for a citation and for accidental mixing with saved bookings. Results depend on the models.

## Before opening a pull request

- Explain the observable change and the checks you ran. Add a regression test for behavior changes.
- Use `git diff --cached --check` and inspect the staged file list. Keep real profiles, private links, logs, screenshots, weights and generated binaries out of Git.
- Run a local, redacted secret scan. For example, with Gitleaks 8 use `gitleaks git --staged --redact=100` before committing and `gitleaks git --log-opts=--all --redact=100` before sharing a branch.
- If dependencies change, review the lockfile, install hooks and licenses. Run `npm audit --include=optional` and `npm audit signatures`. Update the [third-party notices](THIRD_PARTY_NOTICES.md) where applicable.

Contributions are made under the project's [MIT license](LICENSE).
