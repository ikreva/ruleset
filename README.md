# ruleset

自建代理规则集、客户端配置模板、零依赖生成/校验技能与 OpenWrt 集成脚本，统一技术栈（**零依赖 Node.js 24 LTS ESM**）维护在同一个仓库中。

规则集产物通过 **GitHub Releases 固定 Tag**（`adblock` / `fakeipfilter`）实时发布，不进入 Git 历史，既消除 jsDelivr 分支 CDN 滞后，又避免 `.git` 二进制体积日更膨胀。

## 目录结构

```text
.
├── .agents/skills/proxy-config-gen/   # 模板生成与校验技能（零依赖 Node.js）
├── .github/
│   ├── actions/setup-cores/           # 统一安装 Node 24 + sing-box + mihomo 的复用 Action
│   └── workflows/                     # 规则集每日发布 Releases（adblock / fakeipfilter）+ PR/Push 校验（validate）
├── templates/                         # 公开脱敏正式模板（由 generate.mjs 生成，单一事实来源）
│   ├── README.md
│   ├── mihomo/2s-ui-clash.yaml
│   └── sing-box/2s-ui-singbox.json
├── scripts/verify-all.mjs             # 全矩阵生成 + validate.mjs + 真实 sing-box check / mihomo -t
├── integrations/openwrt/clashoo/      # OpenWrt Clashoo UCI 配置脚本
├── adblock/                           # 自建规则集：HaGeZi 五档 + AWAvenue 国内去广告融合（dist/ 与 upstream/ 已忽略）
├── fakeipfilter/                      # 自建规则集：Fake-IP 排除名单（cn / noncn，dist/ 与 upstream/ 已忽略）
├── package.json                       # 统一脚本入口（零 dependencies）
└── local/                             # 本地私有配置与临时产物（已 gitignore：my-profile.json、bin/、out/）
```

## 自建规则集（GitHub Releases 固定 Tag 分发）

| 目录 | 内容 | Release Tag | 产物 | Workflow |
| --- | --- | --- | --- | --- |
| `adblock/` | HaGeZi Multi 五档 + AWAvenue 国内 App SDK 去广告融合 + allow-list | `adblock` | `hagezi-*.{srs,mrs,list,json}`、`allow-list.*`、`manifest.json`、`sha256sums.txt` | `.github/workflows/adblock.yml` |
| `fakeipfilter/` | Fake-IP 排除名单 `fakeipfilter-cn` / `fakeipfilter-noncn`（含 Mihomo 5B 拆分） | `fakeipfilter` | `fakeipfilter-{cn,noncn}.{srs,mrs,list,json}`、`*-regex.list`、`sha256sums.txt` | `.github/workflows/fakeipfilter.yml` |

固定下载地址（秒级更新，零分支 CDN 滞后；模板已默认走代理下载）：

```text
https://github.com/ikreva/ruleset/releases/download/adblock/hagezi-pro.srs
https://github.com/ikreva/ruleset/releases/download/adblock/hagezi-pro.mrs
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn.srs
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-noncn.srs
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn.mrs
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-noncn.mrs
```

> 首次将本仓库推送到 GitHub 后，手动在 Actions 页触发一次 `adblock` 与 `fakeipfilter` workflow（`workflow_dispatch`），即可立即创建对应 Release 并上传首批产物。

本地构建与断言（要求 Node.js `>= 22.15`，推荐 Node 24 LTS，以及 `sing-box` / `mihomo` 二进制）：

```bash
npm run adblock:all
npm run fakeipfilter:all
```

## 模板与私有配置生成

| 内核 | 面板 | 公开脱敏模板 |
| --- | --- | --- |
| Mihomo | 2s-ui（Clash 订阅模板，兼容 S-UI / Clashoo 路由器） | `templates/mihomo/2s-ui-clash.yaml` |
| sing-box 1.14+ | 2s-ui（JSON 订阅模板） | `templates/sing-box/2s-ui-singbox.json` |

`templates/` 中仅保留**公开脱敏**模板；个人域名、公网直连 IP、内网规则与面板密钥通过已忽略的 `local/my-profile.json` 注入，一键生成到 `local/out/`：

```bash
# 重新生成公开脱敏模板
npm run templates:gen

# 基于 local/my-profile.json 生成个人专属模板到 local/out/
npm run templates:gen:private

# 全量校验（模板零漂移 + 全平台矩阵 + validate.mjs + sing-box check + mihomo -t）
npm run verify
```

其他平台/参数与 `--profile` Schema 详见 `.agents/skills/proxy-config-gen/SKILL.md` 与 `templates/README.md`。

## OpenWrt 集成

```bash
# 把脚本传到路由器后在路由器上执行
sh integrations/openwrt/clashoo/apply-clashoo-settings.sh [--no-bypass-china] [secret]
```

脚本把 Clashoo 的 UCI 设置调整到与 `templates/mihomo/2s-ui-clash.yaml` 匹配（关闭 `dns_leak_protect` / `sniffer_streaming` 等）。

## GitHub Actions CI

- `.github/actions/setup-cores/action.yml`：统一安装 Node 24、锚定版本 `sing-box 1.14.11` 与 `mihomo v1.19.36`。
- `.github/workflows/adblock.yml` / `.github/workflows/fakeipfilter.yml`：每日 UTC 21:00（北京时间 05:00）执行 `fetch → build → assert`，通过 `actions/cache` 持久化 `upstream/` 兜底缓存与 `failSince` 故障计时，校验和有变更时通过 `gh release upload --clobber` 秒级覆盖发布到固定 Tag Release。
- `.github/workflows/validate.yml`：在 Push / PR 时自动执行模板零漂移校验、全平台矩阵生成、`validate.mjs`、`sing-box check`、`mihomo -t` 以及 `adblock`/`fakeipfilter` 全量构建断言。
