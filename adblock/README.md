# adblock — HaGeZi 五档 + AWAvenue 国内叠加层自建转换仓

将 [HaGeZi DNS Blocklists](https://github.com/hagezi/dns-blocklists) Multi 系列五档与 [AWAvenue-Ads-Rule（秋风广告规则）](https://github.com/TG-Twilight/AWAvenue-Ads-Rule) 融合后转换为双内核规则集并每日自动发布，文件名与订阅 URL 保持 100% 向后兼容：

| 产物档位 | 上游构成 | 强度 | 规模（2026-12-26 上游） | 适用 |
| --- | --- | --- | --- | --- |
| `hagezi-light` | HaGeZi Multi LIGHT + AWAvenue | 基础 | 104,209 | 低误杀优先、低内存设备 |
| `hagezi-normal` | HaGeZi Multi NORMAL + AWAvenue | 均衡 | 199,052 | 日常默认可选 |
| `hagezi-pro` | HaGeZi Multi PRO（作者推荐档）+ AWAvenue | 加强 | 241,341 | **默认推荐** |
| `hagezi-proplus` | HaGeZi Multi PRO++ + AWAvenue | 进取 | 278,727 | 更激进，可接受少量误杀 |
| `hagezi-ultimate` | HaGeZi Multi ULTIMATE + AWAvenue | 最高 | 302,235 | 最激进，误杀风险最高 |

每档产物（以 `X` 代档位名）：

| 文件 | 格式 | 用途 |
| --- | --- | --- |
| `dist/X.srs` | sing-box source 编译（domain 语义） | sing-box 路由规则 / DNS 规则 |
| `dist/X.mrs` | mihomo domain mrs（`convert-ruleset` 生成） | mihomo `rule-providers`（路由 / `nameserver-policy`） |
| `dist/X.list` | mihomo domain text（`+.域名` 行，`behavior: domain, format: text`） | 人读与二次转换 |
| `dist/X.json` | sing-box source json（version 3） | 透明可审计 |
| `dist/manifest.json` | 各档与叠加层构建统计与上游版本 | 溯源（内容未变时幂等保留时间戳） |
| `dist/allow-list.{srs,mrs,list,json}` | `sources/allow.list` 同步编译产物 | 供客户端放行例外直接引用（置于广告集之前） |

本仓定位为**国际广告/遥测/追踪主防（HaGeZi Multi）+ 国内 App SDK/开屏/摇一摇广告补齐（AWAvenue-Ads-Rule，991 条有效域）**：合并后先经 `sources/allow.list` 双向剔除，再做后缀包含剪枝，兼顾低误杀与规则集紧凑度。TIF（威胁情报叠加）与 DoH/VPN-Bypass 类名单不随档发布，避免阻断自用加密 DNS 造成自杀。

## 使用

### mihomo

```yaml
rule-providers:
  hagezi-pro:                      # 档位可换 light / normal / proplus / ultimate
    type: http
    behavior: domain
    format: mrs
    url: "https://github.com/ikreva/ruleset/releases/download/adblock/hagezi-pro.mrs"
    path: ./ruleset/hagezi-pro.mrs
    interval: 21600
#   allow-list: https://github.com/ikreva/ruleset/releases/download/adblock/allow-list.mrs
#   hagezi-pro: https://github.com/ikreva/ruleset/releases/download/adblock/hagezi-pro.mrs
rules:
  # 放行例外必须置于广告集之前
  - RULE-SET,allow-list,DIRECT
  - RULE-SET,hagezi-pro,REJECT
  - MATCH,默认代理
```

### sing-box（路由层）

```json
{
  "route": {
    "rule_set": [
      { "type": "remote", "tag": "hagezi-pro", "format": "binary",
        "url": "https://github.com/ikreva/ruleset/releases/download/adblock/hagezi-pro.srs",
        "update_interval": "6h" }
    ],
    "rules": [
      { "inbound": "dns-in", "protocol": "dns", "action": "hijack-dns" },
      { "rule_set": "allow-list", "outbound": "direct" },
      { "rule_set": "hagezi-pro", "action": "reject" }
    ]
  }
}
```

### sing-box（DNS 层硬拒绝，模式 A）

```json
{
  "dns": {
    "rules": [
      { "rule_set": "hagezi-pro", "action": "predefined", "rcode": "NXDOMAIN" }
    ]
  }
}
```

> **互斥原则**：在「DNS 层硬拒绝（零 Fake-IP 分配、零连接建立；置于 Fake-IP 规则之前且不限 `query_type`，一并拦截 `HTTPS`/`SVCB`）」与「面板可切换开关组（仅路由层指向 `[REJECT, DIRECT]` 组、不进 DNS 拒绝）」之间二选一，勿混写导致面板开关失效。URL 中 `hagezi-pro` 按需替换为其他档位。

## 放行例外（误杀防线）

`sources/allow.list`：**两用域 / 基础设施域在合并后构建期双向剔除**（连网检测/Captive Portal、NTP、公共加密 DNS 防自杀），既剔除其自身与全部子域，也阻断任何会覆盖它们的上游父域（同时作用于 HaGeZi 与 AWAvenue 叠加层）。新增例外直接追加一行后触发 `workflow_dispatch`，或提 issue。

## 构建与本地验证

```bash
node scripts/fetch.mjs     # 下载五档 + AWAvenue 叠加层（主备双链重试 + 头/行数下限校验 + 新鲜度告警 + 无变化幂等跳过）
node scripts/build.mjs     # 逐档解析 → 叠加 AWAvenue → 双向剔除 → 后缀剪枝 → json/list/srs/mrs
node scripts/assert.mjs    # 逐档断言矩阵（全量 allow.list + 国际/国内探针域 + 规模阈值 + SRS 反编译读回 + MRS Zstd/头校验）
```

- 各源规模下限（`sources/upstream.txt` 的 `floor=`）：light 60000 / normal 150000 / pro 200000 / proplus 210000 / ultimate 240000 / awavenue 500，低于下限即中止发布。
- 依赖：零第三方依赖的 **Node.js 24 LTS**（使用内置 `node:zlib` `zstdDecompressSync`）、`sing-box` v1.14.11、`mihomo` v1.19.36（PATH 或 `SINGBOX_BIN`/`MIHOMO_BIN`）。
- 断言过程所有临时反编译文件均写入系统临时目录并自动清理，绝不污染 `dist/`。构建记录见 `dist/manifest.json`。

## CI

`.github/workflows/adblock.yml`：每日定时自动构建五档并发布至固定 Tag 的 **GitHub Release（`adblock`）**，产物不入 Git 历史（零体积膨胀、秒级更新无分支 CDN 滞后）；**任一档断言失败不发布**；`upstream/` 缓存通过 `actions/cache` 持久化并以 `failSince` 记录连续失败天数（连续失败达 5 天红灯中止）。

## 许可

[HaGeZi DNS Blocklists](https://github.com/hagezi/dns-blocklists/blob/main/LICENSE) 与 [TG-Twilight/AWAvenue-Ads-Rule](https://github.com/TG-Twilight/AWAvenue-Ads-Rule/blob/main/LICENSE) 均遵循 **GPL-3.0**；本仓转换产物与脚本同以 GPL-3.0 发布，上游规则版权分属各自作者所有。
