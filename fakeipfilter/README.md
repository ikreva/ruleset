# fakeipfilter

Fake-IP 排除名单（`fakeipfilter-cn` / `fakeipfilter-noncn`）自建仓：上游类别 + 手写段 → 每日 CI 校验合并（同族正则合并、强制 `^...$` 两端锚定、纯前缀 `*.x` 落 Trie `domain_suffix`、后缀包含剪枝、`cn`/`noncn` 严格互斥）→ **sing-box `.srs` / mihomo `.mrs` + 极简 `-regex.list`（+ 兼容全量 `.list`）** 双内核分发，三层产物全对称断言守门。

> 命名说明：非国内名单采用 `fakeipfilter-noncn`（纯 ASCII 字符），避免 GitHub Releases 将 `!` 字符清洗为 `.` 导致下载 404，同时也天然保证字典序 `cn` 在 `noncn` 之前。

| 产物 | 格式 | 分发（GitHub Releases 固定 Tag `fakeipfilter`） |
| --- | --- | --- |
| `fakeipfilter-{cn,noncn}.srs` | sing-box domain+regex 二进制（1 个文件含全部） | `https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn.srs`（`noncn` 同路径） |
| `fakeipfilter-{cn,noncn}.mrs` | **mihomo 纯域名二进制 Trie（推荐主集，$O(L)$ 查找）** | `https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn.mrs`（`noncn` 同路径） |
| `fakeipfilter-{cn,noncn}-regex.list` | **mihomo 极简正则伴随集（4 条 / 7 条，配合 `.mrs`）** | `https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn-regex.list`（`noncn` 同路径） |
| `fakeipfilter-{cn,noncn}.list` | mihomo 兼容全量 classical text（单文件向后兼容） | `https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn.list`（`noncn` 同路径） |
| `fakeipfilter-{cn,noncn}.json` | sing-box source（透明可审计） | 同路径 `.json` |

## 使用

### sing-box（单文件 `.srs` 原生内置 Trie + 正则）

```json
{
  "type": "remote",
  "tag": ["fakeipfilter-cn", "fakeipfilter-noncn"],
  "url": "https://github.com/ikreva/ruleset/releases/download/fakeipfilter/{tag}.srs",
  "update_interval": "6h"
}
```

引用于 `dns.rules`（`fakeipfilter-cn` → 国内上游，`fakeipfilter-noncn` → 代理上游）。**顺序要求**：`fakeipfilter-cn` 必须置于 `fakeipfilter-noncn` 之前（`noncn` 含 `+.pool.ntp.org`、`^ntp[1-7]?\.[^.]+\.com$` 等全局父级匹配）。

### mihomo（推荐 5B 高性能模式：`.mrs` 二进制 Trie + 极简 `-regex.list`）

```yaml
rule-providers:
  fakeipfilter_cn:
    type: http
    proxy: 默认代理
    behavior: domain
    format: mrs
    url: "https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn.mrs"
    interval: 21600
  fakeipfilter_cn_regex:
    type: http
    proxy: 默认代理
    behavior: classical
    format: text
    url: "https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn-regex.list"
    interval: 21600
  fakeipfilter_noncn:
    type: http
    proxy: 默认代理
    behavior: domain
    format: mrs
    url: "https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-noncn.mrs"
    interval: 21600
  fakeipfilter_noncn_regex:
    type: http
    proxy: 默认代理
    behavior: classical
    format: text
    url: "https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-noncn-regex.list"
    interval: 21600
```

> **为什么拆分 `.mrs` + `-regex.list`**：mihomo 的 `mrs` 格式仅支持纯域名 Trie，不支持 `DOMAIN-REGEX`。拆分后 600+ 精确/后缀域名走 $O(L)$ 二进制 `mrs`（零 `Classical` 警告），仅 4 条（`cn`）+ 7 条（`noncn`）正则走极小 classical 文件，每次 DNS 查询大幅降耗。若追求极简配置也可继续使用兼容单文件 `fakeipfilter-{cn,noncn}.list`。

## 准入语义（唯一）

域名进名单的理由只有两个：**客户端要在本地消费真实 IP**（NTP / STUN / 连网检测 / 游戏主机 NAT / 号码认证 / 金融风控 / DDNS / 本地域），或**快速通过机制需要真实 IP 作输入**。不满足则必须走 Fake-IP（代理 + 落地解析）：
- Windows NCSI（`msftncsi.com` / `msftconnecttest.com`）与 Apple/国产手机连网检测归 `fakeipfilter-cn`，防止代理未就绪时误报断网；
- 两用域（`gstatic.com`、`cp.cloudflare.com`）由 `sources/connectivity-exclude.list` 剔除；
- 上游 `.cn` 域及已知国内游戏 tracker（`3dmgame` / `ali213` / `sdo`）在构建期自动归入 `fakeipfilter-cn`；`ookla-speedtest` 保留在 `fakeipfilter-noncn`（适合测代理出口带宽，测国内宽带请使用国内测速站）；
- 流媒体 CDN（Netflix/Disney+）、DNS 泄露检测站、分流分类目永不收。

## 构建与 CI

```bash
node scripts/fetch.mjs
SINGBOX_BIN=<sing-box> MIHOMO_BIN=<mihomo> node scripts/build.mjs
SINGBOX_BIN=<sing-box> node scripts/assert.mjs
```

CI：`.github/workflows/fakeipfilter.yml` 每日 UTC 21:00（北京时间 05:00）自动构建并发布到固定 Tag 的 **GitHub Release（`fakeipfilter`）**，产物不入 Git 历史；编译器锚定 `sing-box v1.14.11` 与 `mihomo v1.19.36`；任一断言失败不发布。
