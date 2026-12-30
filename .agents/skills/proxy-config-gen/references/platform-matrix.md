# Multi-Platform Proxy Configuration Matrix

Reference documentation for `proxy-config-gen`.

## 1. Platform Adaptations

### sing-box 1.14+

| Platform | Inbounds | Domestic Bypass | Dashboard / API | Memory & Adblock Default |
| --- | --- | --- | --- | --- |
| `linux` | `tun-in` (`auto_route` + `auto_redirect`), `mixed-in` (`0.0.0.0:17890`) | `route.rules[0]` `action: "bypass"` for private + `geoip-cn` | 9090 `sing-box-dashboard` (`/etc/sing-box/dashboard`) + 9095 `Yacd-meta` (`/etc/sing-box/ui`), `cache.db` in `/etc/sing-box/` | `cache_capacity: 8192`, `adblock=pro` |
| `windows` | `tun-in` (`auto_route` + `platform.http_proxy`), `mixed-in` (`0.0.0.0:17890`) | `🌉 桥接` (`type: "bridge"`) outbound + `preferred_by` rule | 9090 `sing-box-dashboard` (`dashboard`), relative `cache.db` | `cache_capacity: 8192`, `adblock=pro` |
| `macos` | `tun-in` (`auto_route` + `platform.http_proxy`), `mixed-in` (`127.0.0.1:17890`) | Standard TUN routing (no `bypass`, no `bridge`) | 9090 `sing-box-dashboard` (`dashboard`), relative `cache.db` | `cache_capacity: 8192`, `adblock=pro` |
| `iphone` | `tun-in` (`auto_route` + `platform.http_proxy`), `mixed-in` (`127.0.0.1:17890`) | Standard TUN routing | **Disabled** (saves RAM & battery) | **50MB iOS NE limit**: `cache_capacity: 2048`, no `store_dns`, no `ntp`, `adblock=light` (or `off`) |
| `momo` | `dns-in` (1053), `http-in` (8080), `socks-in` (1080), `redirect-in` (17890), `tproxy-in` (7891), `tun-in` (`momo`, `172.31.0.1/30`, `auto_route: false`) | OpenWrt nftables/TProxy managed externally | 9090 `sing-box-dashboard` + 9095 `Yacd-meta` (relative paths) | `fake-ip-dns-server` tag required by Momo; `adblock=light` default (`pro` safe on ≥512MB x86) |
| `2s-ui` | Template only (top-level `inbounds` `tun-in` dual-stack + `strict_route: true`, `mixed-in`); 2s-ui injects subscriber routes | No firewall bypass in template; rules route `fakeipfilter-cn` + `geosite-cn` direct | top-level `services` api (official `sing-box-dashboard` on 9090, `http_client: "默认代理下载"`) + `experimental.clash_api` (`Yacd-meta` on 9095), top-level `ntp` + `certificate.store: "chrome"` | JSON template with `outbound_groups` (native `direct`/`block` leaves, works with `subJsonNoDefGrp`); emoji groups; `adblock=pro` (HaGeZi + AWAvenue) via route selector defaulting to `🚫 禁止连接` |

#### 2s-ui JSON template (`--core sing-box --platform 2s-ui`)

- Output is **not** a standalone sing-box config: top-level `log` / `dns` / `outbound_groups` / `inbounds` / `services` / `ntp` / `certificate` / `rules` / `rule_set` / `final` / `default_domain_resolver` / `experimental` / `http_clients` / `default_http_client`; no `outbounds`, no `route` (2s-ui injects subscriber nodes/routes and forwards top-level `services` / `ntp` / `certificate`).
- Built-in outbound tags: `proxy` (selector auto+direct+nodes), `auto` (urltest), `direct`; `block` is injected when referenced by a group member/rule/final. Reserved group names: `proxy`, `auto`, `direct`, `all`.
- Template avoids built-in `proxy` / `auto` entirely (defines its own `🚀 默认代理` and `⚡ 自动选择`), so it works with `subJsonNoDefGrp` (**Disable Default Groups**) enabled — recommended, since 2s-ui then injects only `direct` and no unused default groups.
- Native leaf entries instead of wrapper selectors:
  - `🎯 直接连接`: `{ "tag": "🎯 直接连接", "type": "direct", "domain_resolver": "ali" }`
  - `🚫 禁止连接`: `{ "tag": "🚫 禁止连接", "type": "block" }`
  - `🛡️ 广告拦截`: `selector` over `["🚫 禁止连接", "🚀 默认代理", "⚡ 自动选择", "🎯 直接连接", "all"]`, `default: "🚫 禁止连接"` (defaults to block so overseas ad domains never leak to AliDNS; full outbounds allow switching to direct or any proxy on demand)
- Dashboard, NTP, cert & cache: BOTH dashboards are declared — top-level `services` api for the official panel (`listen: "127.0.0.1"`, `listen_port: 9090`, `secret`, `dashboard: {enabled: true, path: "dashboard", download_url: SagerNet/sing-box-dashboard zip, http_client: "默认代理下载"}`, served at `http://127.0.0.1:9090/dashboard/`) AND `experimental.clash_api` for Yacd-meta (`external_controller: "127.0.0.1:9095"`, `external_ui: "ui"`, `secret`, `external_ui_download_url: MetaCubeX/Yacd-meta zip`, `external_ui_download_detour: "🚀 默认代理"`, `default_mode: "rule"`, served at `http://127.0.0.1:9095/ui/`). Keep the UI directories (`dashboard` vs `ui`) and ports (9090 vs 9095) separate. Also top-level `ntp` (`enabled: true`, `server: "time.apple.com"`), `certificate.store: "chrome"`, and `experimental.cache_file` with both `store_fakeip: true` and `store_dns: true`. Set a secret such as `passwd` (or via `--profile`).
- Formatting: output must match the user's compact formatting (one-line objects per array item, inline `{ ... }` / `[ ... ]` with inner spaces, expanded `dns` and `experimental` blocks); use `format2SUIJson`, not `JSON.stringify(..., 2)`.
- Rule-set downloads use sing-box 1.14+ shorthand: omit `format` for `.srs` URLs, and group compatible sets with `tag` arrays + `{tag}` URL placeholder (only `fakeipfilter-*` here; MetaCubeX geosite/geoip filenames do not match the `geosite-*`/`geoip-*` tags, so those are one entry per tag). Keep catalog tags `geosite-private`, `geosite-cn`, `geoip-cn` as entries so 2s-ui's chip editor matches them.
- Subscriber nodes are pulled in by `"all"`; groups must include other groups, `direct`, `block`, or `all` only (never node names, never `proxy`/`auto`). 2s-ui JSON subscriptions always expand `all` (case-insensitive; there is no `subJsonSprtAll` switch). sing-box outbounds carry UDP inherently (no `udp: true` boolean), so JSON needs no equivalent of Clash's "默认开启 UDP" (`subClashUdp`).
- AI groups: `🧠 Claude`, `💡 ChatGPT`, `✨ Gemini`, `🌌 Grok`, `🔮 Perplexity` before `🤖 AI`; per-service rules from MetaCubeX `sing` branch (`geosite-anthropic`, `geosite-openai`, `geosite-google-gemini`, `geosite-xai`, `geosite-perplexity`, same datasets as the Mihomo template); Claude also has `ip_cidr` (sing-box has no ASN matcher). `geosite-category-ntp` is NOT included.
- `fakeipfilter-cn` is routed to `🎯 直接连接` right after `geosite-private` (before adblock / `microsoft` / `apple` / `steam`) so Windows NCSI and domestic fakeipfilter domains always go direct.
- `local-domains` is an inline `rule_set` (when `--local-domains` or `--profile` is used), referenced by DNS, sniff exclusion and route direct rules; `--direct-ips` / `profile.directIps` inserts a direct `ip_cidr` rule right after `port: 853` reject.
- Remote rule sets use `http_clients: [{tag: "默认代理下载", detour: "🚀 默认代理"}]` + top-level `default_http_client`; URLs are direct by default (`--gh-proxy` optional).
- 2s-ui `subJsonExt` is a single global template — it cannot auto-serve different desktop/router templates. A desktop-oriented template also works for Clashoo's sing-box core because Clashoo normalizes DNS/inbounds/TUN from UCI.

### Mihomo

| Platform | Nodes | TUN & LAN | Adblock Layer |
| --- | --- | --- | --- |
| `s-ui` | Omitted (`include-all: true`; 2s-ui / S-UI injects `proxies`); one universal desktop/Clashoo template | `allow-lan: false`, `ipv6: true`, `dns.ipv6: false`, `tun.enable: false`, `strict-route: true` (desktop values; Clashoo overrides) | Route-layer `广告拦截` selector (`include-all: true`, `[PASS, REJECT, 默认代理, 自动选择, 故障转移, DIRECT]`, default `PASS`) |
| `windows` / `macos` | Placeholder VLESS Reality + Hysteria2 in `proxies:` | `allow-lan: false`, `tun.enable: false` | Route-layer `广告拦截` selector (default `PASS`) |
| `linux` | Placeholder VLESS Reality + Hysteria2 in `proxies:` | `allow-lan: true`, `0.0.0.0:9090`, `tun.enable: true`, `auto-redirect: true` | Route-layer by default; with `--linux-exclude-cn` (`route-exclude-address-set`), auto-switches to DNS `rcode://name_error` |

#### Mihomo / S-UI / Clashoo notes

- FlClash overrides TUN enable/auto-route/device/dns-hijack, ports, allow-lan, controller/secret, log/mode, geo settings, but **keeps profile `ipv6`, `dns`, `strict-route`, rule-providers/rules** unless the user enables FlClash override keys. So keep desktop values in the universal template.
- Clashoo overrides `allow-lan` (UCI default on), `ipv6` (UCI `enable_ipv6`), the whole `tun` block (dropping `strict-route` to Mihomo default false), controller/secret, ports, log level, rules/DNS. It strips `fallback`/`fallback-filter.geoip` in fake-ip mode. To keep template behavior, disable `dns_leak_protect` and `sniffer_streaming`, set `enable_ipv6=0`, `ipv6_proxy=0`, `tcp_mode/udp_mode=tun`, `stack=mips`, `block_quic=0`, `dns_respect_rules=0`, and set `dash_pass`.
- Rule providers: all HTTP providers use `proxy: 默认代理` with direct GitHub / jsDelivr URLs (no gh-proxy by default). `local_domains` is an inline `behavior: domain` provider referenced by rules, its own `"rule-set:local_domains"` `nameserver-policy` key placed before `fakeipfilter_noncn` (2s-ui preserves YAML map key order), `fake-ip-filter`, and `sniffer.skip-domain`.
- DNS: `nameserver` stays `8.8.8.8#默认代理` + ECS; `fallback` is independent `1.1.1.1#默认代理` + `fallback-lazy-query: true` + `fallback-filter` (`geoip: true`, `geoip-code: CN`, `ipcidr: [240.0.0.0/4, 0.0.0.0/32]`); DoH canary NXDOMAIN in `nameserver-policy` + `fake-ip-filter`; static `+.cn` fallback; `geo-auto-update: true` + `geox-url.mmdb` only (no `geox-url.asn` / `IP-ASN`, since Clashoo does not ship `ASN.mmdb` and its startup download fails on routers); Claude is matched by `IP-CIDR 160.79.104.0/21` + `IP-CIDR6 2607:6bc0::/32`; `ntp_domain` is removed; Mihomo NTP uses `ntp.aliyun.com`.
- Routing: `RULE-SET,fakeipfilter_cn,DIRECT` and `RULE-SET,fakeipfilter_cn_regex,DIRECT` sit right after `private_domain` (before adblock / `microsoft` / `apple` / `steam`) so Windows NCSI and domestic fakeipfilter domains always go direct.
- Sniffer: `override-destination: true`, `force-dns-mapping: true`, `parse-pure-ip: true`; add unusual SNI-mismatch domains to `skip-domain`.

## 2. IPv6 Strategies (`--ipv6`)

- **`plan-a` (Recommended default — 国内双栈 + 代理纯 IPv4)**:
  - **sing-box**: `dns.strategy: "prefer_ipv4"`, TUN has IPv4 + IPv6 address (`fdfe:dcba:9876::1/126`), proxy DNS rules reply `AAAA -> NOERROR`, `fakeip` allocates IPv4 only.
  - **Mihomo**: top-level `ipv6: true` (TUN captures IPv6), `dns.ipv6: false` (no FakeIPv6 on proxy domains).
- **`ipv4-only`**: Disables IPv6 across DNS and TUN (`strategy: "ipv4_only"` / `ipv6: false`). Use when ISP or router has broken IPv6.
- **`dual-stack`**: Enables IPv6 everywhere including FakeIPv6 (`inet6_range: "fc00::/18"` / `dns.ipv6: true`). Only use when **all** self-hosted VPS nodes have clean IPv6 egress.

## 3. Adblock Mutual Exclusion Rule (HaGeZi + AWAvenue Fusion)

Never combine DNS-layer hard rejection for adblock (`NXDOMAIN` / `rcode://name_error` under a HaGeZi + AWAvenue rule-set) with a dashboard-toggleable route-layer adblock selector group.
- **Standard sing-box**: DNS `NXDOMAIN` (after `Direct`, `geosite-private`, `fakeipfilter-cn`, `fakeipfilter-noncn`; before `geosite-cn`) + route-layer `action: "reject"` fallback for non-Linux-bypass profiles; required on Linux because `route.rules[0]` bypasses domestic IPs before route rules run.
- **2s-ui**: route-layer `🛡️ 广告拦截` selector (`["🚫 禁止连接", "🚀 默认代理", "⚡ 自动选择", "🎯 直接连接", "all"]`, `default: "🚫 禁止连接"` — default-block prevents AliDNS leaks, full outbounds allow on-demand override), `hagezi-<tier>` rule-set routed to the group; no DNS HaGeZi NXDOMAIN.
- **Mihomo**: route-layer `广告拦截` group (`include-all: true`, `[PASS, REJECT, 默认代理, 自动选择, 故障转移, DIRECT]`, default `PASS` for zero false positives / zero DNS leak, switch to `REJECT` on demand); DNS `rcode://name_error` only when `--linux-exclude-cn` bypasses domestic IPs from TUN.
- DoH/DDR canary `NXDOMAIN` (`use-application-dns.net`, `mask.icloud.com`, `mask-h2.icloud.com`, `_dns.resolver.arpa`) is **not** adblock and must exist in all profiles.

## 4. Private Profiles (`--profile`) & Self-Hosted Node Replacement

Keep public `templates/` sanitized (`example.com`, empty Mihomo secret / `"passwd"` sing-box secret, no personal IPs or custom rules). To render private templates into gitignored `local/out/`:
```bash
node .agents/skills/proxy-config-gen/scripts/generate.mjs --core mihomo --platform s-ui --profile local/my-profile.json --out local/out/2s-ui-clash.yaml
node .agents/skills/proxy-config-gen/scripts/generate.mjs --core sing-box --platform 2s-ui --profile local/my-profile.json --out local/out/2s-ui-singbox.json
```

For standalone configs, replace placeholder values in `outbounds` (sing-box) or `proxies` (Mihomo desktop/linux):
- `your-server.example.com` → VPS domain or IP
- `YOUR_UUID` / `YOUR_PUBLIC_KEY` / `YOUR_SHORT_ID` → VLESS Reality credentials
- `YOUR_PASSWORD` → Hysteria2 password
- For `mihomo --platform s-ui`, paste into **2s-ui → 设置 → Clash 订阅 (subClashExt)** or **S-UI → 设置 → 订阅 → Clash 模板 (Clash Ext)**, and enable **不添加默认分组 (No Default Group)** and **默认开启 UDP (`subClashUdp`)** (Mihomo proxy entries default `udp: false`). The Clash "支持 'all'" (`subClashSprtAll`) toggle is not needed: the template uses `include-all: true` and explicit group members. Generated file: `templates/mihomo/2s-ui-clash.yaml`.
- For `sing-box --platform 2s-ui`, paste into **2s-ui → 设置 → JSON 订阅 (subJsonExt)** and enable **Disable Default Groups (不添加默认分组, `subJsonNoDefGrp`)**; 2s-ui replaces `outbounds` with the subscriber's nodes, expands `all` in `outbound_groups`, passes native `direct`/`block` entries through, and forwards top-level `services` / `ntp` / `certificate`. Dashboard: `http://127.0.0.1:9095/dashboard/`.
