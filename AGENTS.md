# Cindy Web

- The web app lives in `apps/web`; its own rules are in [apps/web/AGENTS.md](apps/web/AGENTS.md).
- `vendor/cindy` is a read-only copy written by `pnpm run sync`. Change it in makecindy/cindy; see [CONTRIBUTING.md](CONTRIBUTING.md).
- `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `mirror.lock.json`, and `THIRD-PARTY-NOTICES.txt` are generated. Do not edit them by hand.
- Merging to `main` releases runcindy.com once every check passes, so work on a branch and open a pull request. Never push to `main` directly or run `pnpm cf:deploy` against the official site.
- Hostnames come only from the Wrangler config (`PUBLIC_ORIGIN`, `SANDBOX_ORIGIN`). Never hard-code the official ones.
- Before opening a pull request, run the checks listed in CONTRIBUTING.md.
