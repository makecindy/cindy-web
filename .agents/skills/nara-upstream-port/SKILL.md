---
name: nara-upstream-port
description: Survey upstream makecindy/cindy changes for Cindy Web (apps/web / @cindy/nara), port or fix verified gaps, and inspect UI changes in demo mode.
---

# Nara Upstream Port

Survey upstream `makecindy/cindy` commits to decide what Cindy Web (`apps/web`, package `@cindy/nara`) should port or fix, implement approved changes, and verify UI updates in demo mode.

## 1. Upstream Source Comparison

- Resolve the local `makecindy/cindy` checkout via `UPSTREAM_CINDY_DIR`, falling back to the sibling `../cindy` directory of the main repository checkout (when running in a linked worktree, locate the main checkout via `git rev-parse --git-common-dir`).
- Inspect upstream first-parent history (`git log --first-parent`), capped at the commit recorded in `mirror.lock.json` so surveys never run ahead of synced shared packages.
- Focus on paths that affect web parity or remote protocols:
  - `apps/desktop/src/renderer`
  - `apps/mobile`
  - `apps/desktop/src/shared`
  - `apps/host`
  - shared `packages/*`

## 2. Mandatory Mirror Check

In every survey round, diff upstream against the web copies:

- `apps/desktop/src/renderer/components/chat/RichAnswer.tsx` → `apps/web/web/src/components/RichAnswer.tsx`
- `apps/desktop/src/renderer/components/chat/rich-answer.css` → `apps/web/web/src/rich-answer.css`

If either upstream file changed, sync the changes into `apps/web` to keep them aligned as required by `apps/web/AGENTS.md`.

## 3. Filtering and Premise Verification

- Before proposing or porting any item, open the relevant files under `apps/web/web/src` to verify that the gap actually exists in the current web codebase.
- Filter out:
  - items already ported to `apps/web`,
  - desktop- or mobile-native-only capabilities,
  - internal host-side changes inherited automatically over the remote connection.
- Classify remaining actionable items into four buckets:
  - **A**: Web currently behaves incorrectly (bug or regression).
  - **B**: Small alignment or parity port.
  - **C**: New feature.
  - **D**: Host-side gap where a required remote channel or API is missing.

## 4. Implementation and Review Standards

- Follow root `AGENTS.md`, `apps/web/AGENTS.md`, and `CONTRIBUTING.md`.
- Edit only `apps/web` (never modify `vendor/cindy` or generated files).
- Do not lose previously visible or clickable text, links, or images.
- For remote-state changes, add unit tests covering all four edge cases:
  1. superseded by a newer operation,
  2. disconnect and reconnect,
  3. partial load,
  4. multi-source conflict.
- Update i18n strings and `?demo=1` demo data (`apps/web/web/src/dev/demoRuntime.ts`, plus `apps/web/web/src/net/browserRuntime.ts` when adding runtime methods).
- Before opening a PR, run all checks from `CONTRIBUTING.md` (`pnpm check`, `pnpm notices --check`, `pnpm test:scripts`, `pnpm typecheck`, `pnpm build --local`, `pnpm test`) and a local `codex review --base origin/main`.
- Sign off commits with `git commit -s` and land via a pull request.

## 5. Demo-Mode Browser Verification

Use `scripts/demo-browser.mjs` against a local dev server (`pnpm --filter @cindy/nara dev:web`) in `?demo=1` mode.

One-time setup (installs `playwright-core` outside the repo; override location with `NARA_PW_DIR`):

```sh
npm i --prefix ~/.cache/nara-pw playwright-core
```

Capture light/dark × 1280px/380px screenshots (`light-1280.png`, `light-380.png`, `dark-1280.png`, `dark-380.png`):

```sh
PORT=<port> node .agents/skills/nara-upstream-port/scripts/demo-browser.mjs <path> <outDir> [selector]...
```

For custom interaction scripts, import the module helpers directly:

- `open(path, { width, height, scheme, mobile, reducedMotion })`: launches Chrome on `http://localhost:${PORT || 5179}` (defaulting to `?demo=1` unless a valid `?demo=<scenario>` is already set) and waits for `window.__naraDemo`.
- `pushRemote(page, deviceId, channel, payload)`: emits a `remote-push` event through `window.__naraDemo`.

Always open and visually inspect the generated screenshots directly before finishing a UI change.
