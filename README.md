# ruleset

自建代理的规则集、客户端订阅模板与 OpenWrt 配置脚本。

仓库里的规则集每天自动构建并发布到 GitHub Releases，下载地址固定不变；订阅模板可以直接粘贴到面板使用，节点由面板自动注入。

## 规则集

### 去广告：adblock

由 [HaGeZi DNS Blocklists](https://github.com/hagezi/dns-blocklists) 五档名单与 [秋风广告规则](https://github.com/TG-Twilight/AWAvenue-Ads-Rule) 合并转换而成，兼顾国际广告与国内 App 广告。

| 档位 | 强度 | 适用 |
| --- | --- | --- |
| `hagezi-light` | 基础 | 低误杀优先、低内存设备 |
| `hagezi-normal` | 均衡 | 日常使用 |
| `hagezi-pro` | 加强 | **推荐** |
| `hagezi-proplus` | 进取 | 可接受少量误杀 |
| `hagezi-ultimate` | 最高 | 最激进，误杀风险最高 |

每个档位提供以下格式：

| 文件 | 内核 | 说明 |
| --- | --- | --- |
| `hagezi-pro.mrs` | Mihomo | `rule-providers`（`behavior: domain`，`format: mrs`） |
| `hagezi-pro.srs` | sing-box | 远程 `rule_set` |
| `hagezi-pro.list` / `.json` | 通用 | 可读文本 / 源数据 |
| `allow-list.mrs` / `.srs` | 双内核 | 放行名单，需放在广告规则之前 |

下载地址示例（把 `hagezi-pro` 换成其他档位即可）：

```text
https://github.com/ikreva/ruleset/releases/download/adblock/hagezi-pro.mrs
https://github.com/ikreva/ruleset/releases/download/adblock/hagezi-pro.srs
```

### Fake-IP 排除：fakeipfilter

列出需要真实 IP 的域名（联网检测、NTP、STUN、游戏主机 NAT 等），避免它们被 Fake-IP 劫持。名单分为国内与海外两份，国内名单必须排在海外名单之前。

| 文件 | 用途 |
| --- | --- |
| `fakeipfilter-cn.mrs` + `fakeipfilter-cn-regex.list` | Mihomo 国内方向 |
| `fakeipfilter-noncn.mrs` + `fakeipfilter-noncn-regex.list` | Mihomo 海外方向 |
| `fakeipfilter-cn.srs` / `fakeipfilter-noncn.srs` | sing-box |
| `fakeipfilter-{cn,noncn}.list` / `.json` | 兼容文本 / 源数据 |

```text
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn.mrs
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn-regex.list
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-noncn.mrs
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-noncn-regex.list
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-cn.srs
https://github.com/ikreva/ruleset/releases/download/fakeipfilter/fakeipfilter-noncn.srs
```

## 订阅模板

| 内核 | 模板文件 | 适用面板 |
| --- | --- | --- |
| Mihomo | `templates/mihomo/2s-ui-clash.yaml` | 2s-ui / S-UI / Clashoo |
| sing-box 1.14+ | `templates/sing-box/2s-ui-singbox.json` | 2s-ui |

模板已内置分流分组、DNS 防泄漏、广告拦截开关与常用服务分流，不包含节点信息。

### 在 2s-ui / S-UI 中使用

1. 打开面板的订阅设置。
2. 把模板完整粘贴到对应的订阅模板输入框：Mihomo 选 Clash 订阅模板（`subClashExt`），sing-box 选 JSON 订阅模板（`subJsonExt`）。
3. 建议在 Clash 与 JSON 订阅设置中都开启“不添加默认分组”（Clash 为 `subClashNoDefGrp`，JSON 为 `subJsonNoDefGrp`）：两个模板都自带了默认代理/自动选择分组，不依赖面板注入的 `Proxy`/`Auto`。
   - Clash 订阅建议同时开启“默认开启 UDP”（`subClashUdp`）：Mihomo 节点默认 `udp: false`，不开会导致游戏/语音等 UDP 流量不通。Clash 的“支持 'all'”开关本模板不需要（分组已用 `include-all: true`）。
   - JSON 订阅没有对应的 `all`/UDP 开关：`outbound_groups` 里的 `all` 始终会展开为订阅者的全部节点；sing-box 出站协议默认支持 UDP，没有 `udp: true` 这类选项，无需开启。
   - sing-box 模板同时提供两个面板：官方面板 `sing-box-dashboard`（`services` API，`http://127.0.0.1:9090/dashboard/`）与 `Yacd-meta`（`experimental.clash_api`，`http://127.0.0.1:9095/ui/`），密钥取模板里的 `secret`。
4. 保存并更新订阅。

### OpenWrt + Clashoo

在 2s-ui / S-UI 更新订阅后，把脚本上传到路由器执行：

```bash
sh integrations/openwrt/clashoo/apply-clashoo-settings.sh [secret]
```

可选参数：`--no-bypass-china`（关闭国内 IP 绕过，让全部流量进入内核）。脚本会把 Clashoo 的 DNS 防泄漏、Sniffer 流式嗅探、TUN 模式等设置调整到与模板一致。

## 本地生成与校验

需要 Node.js 22.15+（推荐 24 LTS）；运行内核校验时还需安装 `sing-box` 与 `mihomo`。

```bash
npm run templates:gen          # 生成公开模板
npm run templates:gen:private  # 用 local/my-profile.json 生成个人模板到 local/out/
npm run verify                 # 全量校验：模板一致性、平台矩阵、sing-box check、mihomo -t

npm run adblock:all            # 下载、构建并校验去广告规则集
npm run fakeipfilter:all       # 下载、构建并校验 Fake-IP 排除名单
```

个人配置放在 `local/my-profile.json`（已加入 `.gitignore`），支持 `localDomains`、`directIps`、`secret` 与 `customRules`，生成结果输出到同样被忽略的 `local/out/`。详细参数见 [`.agents/skills/proxy-config-gen/SKILL.md`](.agents/skills/proxy-config-gen/SKILL.md)。

仓库主要目录：

| 路径 | 内容 |
| --- | --- |
| `adblock/` | 去广告规则集的下载、构建与校验脚本 |
| `fakeipfilter/` | Fake-IP 排除名单的下载、构建与校验脚本 |
| `templates/` | 公开订阅模板 |
| `integrations/openwrt/clashoo/` | OpenWrt Clashoo 配置脚本 |
| `.agents/skills/proxy-config-gen/` | 模板生成器与校验规则 |
| `.github/workflows/` | 每日自动构建与校验工作流 |

## 上游致谢与许可

本仓库的规则集与模板基于以下开源项目，感谢原作者：

| 项目 | 用途 | 许可 |
| --- | --- | --- |
| [HaGeZi DNS Blocklists](https://github.com/hagezi/dns-blocklists) | adblock 主名单 | GPL-3.0 |
| [TG-Twilight/AWAvenue-Ads-Rule](https://github.com/TG-Twilight/AWAvenue-Ads-Rule) | adblock 国内叠加名单 | GPL-3.0 |
| [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat) | 分流分类与 geoip 数据源 | GPL-3.0 |
| [v2fly/domain-list-community](https://github.com/v2fly/domain-list-community) | 分类域名原始数据 | MIT |
| [SagerNet/sing-box](https://github.com/SagerNet/sing-box) | sing-box 内核 | GPL-3.0 |
| [MetaCubeX/mihomo](https://github.com/MetaCubeX/mihomo) | Mihomo 内核 | GPL-3.0 |
| [s0lnce/mofish-icon](https://github.com/s0lnce/mofish-icon) | 部分策略组图标 | 版权归原作者所有 |
| [Koolson/Qure](https://github.com/Koolson/Qure) | 部分策略组图标 | 版权归原作者所有 |

- 上游规则与数据版权归各自作者所有，本仓库仅做格式转换、合并与分发。
- 本项目脚本与转换产物以 GPL-3.0 发布，许可证见 [LICENSE](LICENSE)（`adblock/LICENSE` 为同副本）。
