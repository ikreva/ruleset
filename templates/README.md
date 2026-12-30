# 模板说明

模板按内核（配置语法）分目录，文件名对应使用它的面板或客户端。所有公开模板均由 `.agents/skills/proxy-config-gen/scripts/generate.mjs` 统一生成并已脱敏（不包含个人域名、服务器 IP、自定义规则或真实密钥）。

| 内核 | 面板 / 客户端 | 文件 | 说明 |
| --- | --- | --- | --- |
| Mihomo | 2s-ui（兼容 S-UI） | `mihomo/2s-ui-clash.yaml` | 2s-ui Clash 订阅模板（`subClashExt`，由面板自动注入 `proxies`）；桌面端通用，Clashoo 路由器同样使用本文件并配合 UCI 脚本覆盖路由字段；`广告拦截` 默认 `PASS` 且含全节点/策略组（按需切 `REJECT`）；`nameserver-policy` 按声明顺序保留 YAML 键顺序，`local_domains` 独立成键并排在 `fakeipfilter_noncn` 之前 |
| sing-box 1.14+ | 2s-ui | `sing-box/2s-ui-singbox.json` | 2s-ui JSON 订阅模板（`outbound_groups` 原生 `direct`/`block` 叶子出站、`all` 展开，不依赖内置 `proxy`/`auto`，兼容 `subJsonNoDefGrp` 不添加默认分组；紧凑 JSON 格式）；`🛡️ 广告拦截` 默认 `🚫 禁止连接` 且含全出站（防 DNS 泄露）；顶层 `services` API（官方面板 `sing-box-dashboard`，9090）+ `experimental.clash_api`（`Yacd-meta`，9095）、`ntp` 与 `certificate`（`chrome`），使用 `experimental.cache_file` 缓存 Fake-IP/DNS |

## 约定

- Mihomo 模板与 sing-box 模板共用同一套路由分组语义（AI 细分组、`@cn` 例外、`fakeipfilter-cn` 直连对齐、HaGeZi + AWAvenue 融合广告拦截、`local_domains` 等，不劫持系统 NTP），规则集统一使用 MetaCubeX `meta-rules-dat` 数据源与本仓库 `jsDelivr` 分发。
- 面板相关的字段差异通过模板注释和 `integrations/` 下的脚本处理，不复制整份模板。
- **生成公开脱敏模板**：
  ```bash
  node .agents/skills/proxy-config-gen/scripts/generate.mjs --core mihomo --platform s-ui --local-domains example.com --out templates/mihomo/2s-ui-clash.yaml
  node .agents/skills/proxy-config-gen/scripts/generate.mjs --core sing-box --platform 2s-ui --local-domains example.com --out templates/sing-box/2s-ui-singbox.json
  ```
- **生成个人私有模板（写入被 `.gitignore` 忽略的 `local/out/`）**：
  在 `local/my-profile.json` 中维护个人 `localDomains`、`directIps`、`secret`、`customRules` 等字段，使用 `--profile` 一键渲染：
  ```bash
  node .agents/skills/proxy-config-gen/scripts/generate.mjs --core mihomo --platform s-ui --profile local/my-profile.json --out local/out/2s-ui-clash.yaml
  node .agents/skills/proxy-config-gen/scripts/generate.mjs --core sing-box --platform 2s-ui --profile local/my-profile.json --out local/out/2s-ui-singbox.json
  ```
- 将来新增面板：在此目录按内核新建文件，并在上表登记；完整生成/校验说明见仓库根 `README.md` 与技能 `.agents/skills/proxy-config-gen/SKILL.md`。
