<p align="right"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>

# Cindy Web

Use the [Cindy](https://github.com/makecindy/cindy) running on your own computers from any browser. The connection between the browser and your computer is end-to-end encrypted; the server in between only relays data it cannot read.

The hosted version is [runcindy.com](https://runcindy.com). This repository is its source code.

![Cindy Web in a desktop browser and on a phone, showing sample data](.github/assets/screenshot.png)

## Try it locally

You need Node.js 22.13 or newer and pnpm 11.

```sh
pnpm install
pnpm dev
```

Open <http://localhost:5179/?demo=1> for a demo with sample data. It needs no account and no network.

To connect to your own computers, run `pnpm dev:worker` in a second terminal, open <http://localhost:5179>, and sign in with your Cindy account.

## Host it yourself

Cindy Web runs on Cloudflare Workers. You need a Cloudflare account and two hostnames on a domain it manages. The second hostname isolates content from plugins and MCP apps, so it must differ from the first.

If you skipped the local trial above, run `pnpm install` first.

1. Copy `apps/web/wrangler.jsonc` to `apps/web/wrangler.local.jsonc`, then uncomment `vars` and `routes` and fill in your hostnames.
2. Create the storage buckets named in that file:

   ```sh
   npx wrangler r2 bucket create nara-drafts
   npx wrangler r2 bucket create nara-diagnostics
   ```

3. Build and deploy:

   ```sh
   NARA_WRANGLER_CONFIG=wrangler.local.jsonc pnpm cf:deploy
   ```

If a hostname is missing, the build stops and tells you which one. Nothing falls back to the official site.

What to expect:

- **You still need a Cindy account and the official Cindy services.** They handle sign-in and help your browser find your computers. This repository does not include them.
- **Sign-in steps that show a captcha do not work on your own domain.** The official sign-in service only allows its captcha on runcindy.com.
- **Direct connections are optional.** Set the secrets `CF_TURN_TOKEN_ID` and `CF_TURN_API_TOKEN` to use Cloudflare TURN. Without them, traffic that cannot connect directly goes through the Cindy relay.

## What is in here

| Path | Contents |
| --- | --- |
| `apps/web` | The web app and its Cloudflare Worker |
| `vendor/cindy` | Shared packages copied from [makecindy/cindy](https://github.com/makecindy/cindy), read-only |
| `scripts` | Syncing, checks, and license notices |

`apps/web` in makecindy/cindy is a different thing: a small layer that shows the desktop interface in a browser.

Want to change something? Start with [CONTRIBUTING.md](CONTRIBUTING.md). Found a security problem? See [SECURITY.md](SECURITY.md).

## License and trademarks

The code is licensed under [Apache-2.0](LICENSE). Third-party components are listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).

The license does not cover the names and logos Cindy and RunCindy. You may run and modify this software, but do not present your copy as the official service.
