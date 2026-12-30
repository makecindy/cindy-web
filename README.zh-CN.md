<p align="right"><a href="README.md">English</a> · <strong>简体中文</strong></p>

# Cindy Web

在任何浏览器里使用自己电脑上的 [Cindy](https://github.com/makecindy/cindy)。浏览器和电脑之间端到端加密，中间的服务器只负责转发，看不到内容。

官方站点是 [runcindy.com](https://runcindy.com)，这个仓库是它的源码。

![桌面浏览器和手机上的 Cindy Web，内容为示例数据](.github/assets/screenshot.png)

## 在本地试用

需要 Node.js 22.13 或更新版本，以及 pnpm 11。

```sh
pnpm install
pnpm dev
```

打开 <http://localhost:5179/?demo=1> 查看带示例数据的演示，不需要账号，也不需要联网。

要连接自己的电脑，另开一个终端运行 `pnpm dev:worker`，打开 <http://localhost:5179>，用 Cindy 账号登录。

## 自己部署

Cindy Web 运行在 Cloudflare Workers 上。你需要一个 Cloudflare 账号，以及它管理的域名下的两个主机名。第二个主机名用来隔离插件和 MCP 应用的内容，所以必须和第一个不同。

如果跳过了上面的本地试用，请先运行 `pnpm install`。

1. 把 `apps/web/wrangler.jsonc` 复制为 `apps/web/wrangler.local.jsonc`，取消注释并填入 `vars` 和 `routes`，换成你的主机名。
2. 创建文件里写的两个存储桶：

   ```sh
   npx wrangler r2 bucket create nara-drafts
   npx wrangler r2 bucket create nara-diagnostics
   ```

3. 构建并部署：

   ```sh
   NARA_WRANGLER_CONFIG=wrangler.local.jsonc pnpm cf:deploy
   ```

少填主机名时，构建会停下来并说明缺哪一个，不会悄悄改用官方站点。

部署前请了解：

- **仍然需要 Cindy 账号和官方服务。** 登录和查找你的电脑都由它们完成，这个仓库不包含这些服务。
- **在自己的域名上，需要人机验证的登录步骤无法完成。** 官方登录服务只允许在 runcindy.com 上显示人机验证。
- **直连是可选的。** 设置 `CF_TURN_TOKEN_ID` 和 `CF_TURN_API_TOKEN` 两个密钥后可以使用 Cloudflare TURN；不设置时，无法直连的流量走 Cindy 中转。

## 目录

| 路径 | 内容 |
| --- | --- |
| `apps/web` | 网页版和它的 Cloudflare Worker |
| `vendor/cindy` | 从 [makecindy/cindy](https://github.com/makecindy/cindy) 复制的共享包，只读 |
| `scripts` | 同步、检查和许可声明 |

makecindy/cindy 里的 `apps/web` 是另一样东西：它是在浏览器里显示桌面界面的适配层。

想改代码，请先看 [CONTRIBUTING.md](CONTRIBUTING.md)。发现安全问题，请看 [SECURITY.md](SECURITY.md)。

## 许可和商标

代码以 [Apache-2.0](LICENSE) 许可发布。第三方组件见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。

许可不包含 Cindy 和 RunCindy 的名称与标识。你可以运行和修改这个软件，但不要让人误以为你的站点是官方服务。
