# Contributing

## Where a change belongs

Open a pull request here for anything except `vendor/cindy`. That directory is a read-only copy of the packages shared with the desktop app, so change those in [makecindy/cindy](https://github.com/makecindy/cindy). CI rejects manual edits, because the next sync would overwrite them.

## How changes reach runcindy.com

Every commit on `main` runs all checks and tests, and is released only if they pass.

## How shared packages are updated

Every six hours the [sync workflow](.github/workflows/sync.yml) copies the newest shared packages, updates the lockfile and license notices, and runs every check and test. If all pass, it updates `main`, which triggers a release. If a sync fails before updating `main`, `main` stays as it is. A failed sync, or 24 hours without a successful one, opens an issue.

When a shared package changed in a way the web app must adapt to, run `pnpm run sync` and `pnpm notices` on a branch, fix `apps/web`, and open a pull request with both.

`mirror.lock.json` records the exact source commit.

## Checks

```sh
pnpm check           # shared packages are unedited, no blocked content
pnpm notices --check # license notices are current
pnpm test:scripts
pnpm typecheck
pnpm build --local   # local bundle without official Wrangler hostnames
pnpm test
```

Sign off your commits with `git commit -s` to accept the [Developer Certificate of Origin](https://developercertificate.org). Do not commit credentials, tokens, or personal data.
