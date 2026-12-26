---
name: proxy-config-gen
description: >-
  Generates and validates zero-DNS-leak, IPv6-ready self-hosted proxy configuration
  templates for sing-box 1.14+ (linux, windows, macos, iphone, momo, 2s-ui JSON template)
  and Mihomo / S-UI / Clashoo (s-ui universal desktop/router template, linux, windows,
  macos) using zero-dependency Node.js scripts. Use this skill whenever the user asks to
  generate, adapt, or validate a sing-box, 2s-ui JSON, or Mihomo/Clash/S-UI proxy
  configuration file for any platform, adjust IPv6/adblock tiers, split AI groups, or
  customize self-hosted node templates.
---

# Proxy Config Generator (`proxy-config-gen`)

Generate and validate production-grade self-hosted proxy configurations for **sing-box 1.14+**, **2s-ui JSON subscription templates**, and **Mihomo (S-UI / Clashoo / Desktop / Linux)** with zero external dependencies (Node.js ESM only).

All generated templates enforce:
- **Zero DNS leak**: `HTTPS`/`SVCB` blocked, DoH/DDR canary domains answered with `NXDOMAIN`/`rcode://name_error`, domestic/private/fakeipfilter-cn routed to domestic DoH, unknown domains evaluated via `8.8.8.8` + ECS (`223.5.5.0/24`), overseas domains assigned FakeIP + remote resolution, static `+.cn` direct fallback in Mihomo.
- **IPv6 Plan A (default)**: Domestic dual-stack + proxy pure IPv4, with TUN capturing IPv6 to prevent leaks.
- **Rulesets**: self-hosted sets live in this repo under `fakeipfilter` (`fakeipfilter-cn` / `fakeipfilter-noncn`, `.srs` for sing-box; 5B `.mrs` + `-regex.list` for Mihomo) and `adblock` (HaGeZi + AWAvenue fused tiers), published via rolling GitHub Releases (`github.com/ikreva/ruleset/releases/download/{adblock,fakeipfilter}/...`) with zero branch-CDN lag. sing-box (standard and 2s-ui) and Mihomo share the same `MetaCubeX/meta-rules-dat` datasets: sing-box uses the `sing` branch (`geo/geosite/<name>.srs`, `geo/geoip/<name>.srs`, `geo-lite/geoip/apple.srs`), Mihomo uses the `meta` branch `.mrs`. Keep sing-box tags named `geosite-<name>` / `geoip-<name>`; because MetaCubeX filenames are bare (`cn.srs`, not `geosite-cn.srs`), geosite rule-sets are written one entry per tag instead of a `{tag}` group. Never mix SagerNet/sing-geosite or sing-geoip into these templates. Rule/rule-set downloads carry `proxy: 默认代理` / `http_clients.detour: 默认代理` and use direct GitHub / jsDelivr URLs by default (no third-party gh-proxy dependency unless explicitly requested).
- **Unified routing groups**: `AI`, `Claude`, `ChatGPT`, `Gemini`, `Grok`, `Perplexity`, `YouTube`, `Google`, `GitHub`, `Telegram`, `TikTok`, `X`, `Discord`, `Netflix`, `Disney+`, `Spotify`, `Wallet`, `Steam`, `Microsoft`, `OneDrive`, `Apple`, `漏网之鱼`, and lean `GLOBAL`; Claude gets Anthropic `IP-CIDR` + `IP-CIDR6` (160.79.104.0/21 + 2607:6bc0::/32, covering AS399358; no Mihomo `IP-ASN` so startup never depends on downloading `ASN.mmdb`). `category-ntp` is NOT routed to Claude (removed).
- **Sniffer (Mihomo)**: `override-destination: true`, `force-dns-mapping: true`, `parse-pure-ip: true`; exceptions go in `skip-domain` (not by disabling sniffing).
- **Personal domains & private profiles**: group personal direct domains into one reusable `local_domains` rule-set (inline in Mihomo / 2s-ui / sing-box) referenced from rules, DNS policy, fake-ip-filter and sniffer skip-domain instead of duplicating per-domain entries. Keep public `templates/` completely sanitized; use `--profile <path>` (e.g., `local/my-profile.json`) to inject personal `localDomains`, `directIps`, `secret`, and `customRules` into gitignored `local/out/`.
- **Conventions**: sing-box/2s-ui use emoji labels (`🎯 直接连接`, `🚫 禁止连接`, `🛡️ 广告拦截`); 2s-ui JSON template uses top-level `outbound_groups` with latest built-ins `proxy` / `auto` / `direct` / `block` / `all` and selector wrappers for emoji labels; Mihomo uses clean text labels + PNG `icon` URLs (no emojis, no YAML anchors).

For platform-specific details (Windows `bridge`, iOS 50MB RAM limit, OpenWrt `momo` inbounds, 2s-ui template, Clashoo overrides, IPv6 modes), read [platform-matrix.md](./references/platform-matrix.md).
**Before manually editing, debugging, or extending any generated config**, read [invariants.md](./references/invariants.md) and obey all non-negotiable guardrails below.

## Non-Negotiable Guardrails (Do Not Break)

- **DNS integrity**: Never add `1.1.1.1` to Mihomo `nameserver` (breaks `8.8.8.8`+ECS domestic detection); keep `nameserver` on `8.8.8.8#默认代理 + ECS`; use independent `1.1.1.1#默认代理` as fallback with `fallback-lazy-query: true`; always keep Mihomo `fallback-filter` (`geoip: true`, `geoip-code: CN`, `ipcidr: [240.0.0.0/4, 0.0.0.0/32]`); always block `HTTPS`/`SVCB` (sing-box `reject`, Mihomo `disable-qtype-64/65`) and add DoH/DDR canary NXDOMAIN rules.
- **2s-ui `nameserver-policy` alphabetical-sort invariant**: 2s-ui (`sub/clashService.go`) unmarshals Mihomo YAML into Go `map[string]interface{}` and re-marshals via `yaml.v3`, sorting all map keys lexicographically. Merge `local_domains` into `"rule-set:cn_domain,local_domains,private_domain,fakeipfilter_cn,fakeipfilter_cn_regex,steamcn_domain,microsoftcn_domain,applecn_domain"` (starting with `'c' < 'f'`) instead of a separate `"rule-set:local_domains"` key (which `'l' > 'f'` would sort AFTER `"rule-set:fakeipfilter_noncn,..."`).
- **Rule & filter ordering**: `fakeipfilter-cn` MUST precede `fakeipfilter-noncn` in DNS AND must be routed to `DIRECT`/`🎯 直接连接` right after `private_domain`/`geosite-private` (before adblock/`microsoft`/`apple`/`steam`) so Windows NCSI (`msftconnecttest.com`, `msftncsi.com`) and domestic fakeipfilter domains always go direct; `@cn` rules (`microsoft@cn`, `apple@cn`, `steam@cn`) MUST precede parent rules; service AI sets (`anthropic`, `openai`, `google-gemini`, `xai`, `perplexity`) MUST precede generic `category-ai-!cn`, and `AI` MUST precede `X`; do NOT route `category-ntp` to Claude; Mihomo bottom IP rules (`google_ip`, `apple_ip`, `telegram_ip`, `netflix_ip`, `cn_ip`) MUST NOT use `no-resolve` (only `private_ip` and explicit `directIps` use `no-resolve`); static `DOMAIN-SUFFIX,cn,DIRECT` sits before `cn_domain`.
- **Adblock mutual exclusion**: Never combine DNS-layer `NXDOMAIN`/`rcode://` adblock with a route-layer toggleable `广告拦截` group. Standard sing-box profiles use DNS NXDOMAIN + route reject fallback; 2s-ui sing-box uses route-layer `🛡️ 广告拦截` with full outbounds defaulting to `🚫 禁止连接` (zero DNS leak); Mihomo uses route-layer `广告拦截` with `include-all: true` and `proxies: [PASS, REJECT, 默认代理, 自动选择, 故障转移, DIRECT]` (default `PASS`, on-demand `REJECT`). DoH/DDR canary `NXDOMAIN` is not adblock and may coexist.
- **Core compatibility**:
  - **sing-box 1.14+**: Never emit `tun.stack`, rule-level DNS `strategy`, legacy `type: "dns"` outbound, or `Zashboard` in `clash_api` (use `Yacd-meta` on 9095 and `sing-box-dashboard` on 9090 on standalone platforms). Keep `type: "block"` (`🚫 禁止连接`)—it was officially undeprecated in 1.11.11+ for selectors. Rule-set downloads use 1.14 shorthand: omit `format` when URL ends `.srs`/`.json`; use `tag` arrays with `{tag}` URL placeholder for shared downloads; `type: remote` stays required (inline `type` is optional); never use deprecated `download_detour`. Standalone sing-box allows STUN by default (only rejects `port: 853` and `protocol: "quic"`, unless `--block-stun` is passed) so `fakeipfilter-noncn` STUN domains work out of the box.
  - **2s-ui JSON template**: top-level `outbound_groups` / `rules` / `rule_set` / `final` / `http_clients`, no `outbounds`, no `route`, and NO top-level `services` (verified in 2s-ui v2.1.4 `sub/jsonService.go`: `addOthers()` ignores and drops `services`; `experimental.clash_api` with `Yacd-meta` is the working dashboard, and `experimental.cache_file` sets both `store_fakeip: true` and `store_dns: true`); `tun-in` keeps dual-stack address + `strict_route: true`; members may reference other groups or built-ins `proxy` / `auto` / `direct` / `block` / `all`; wrap built-ins with `🎯 直接连接` / `🚫 禁止连接` selector groups for emoji labels. Preserve the user's compact JSON formatting via `format2SUIJson`.
  - **Mihomo / S-UI / Clashoo**: Zero emojis in group names (PNG `icon` only), zero YAML anchors (`&`/`<<:`), and omit `proxies` / `proxy-providers` on `s-ui`. One universal desktop-oriented template also serves Clashoo routers: Clashoo overrides `allow-lan`, `ipv6`, TUN, controller/secret via UCI; disable `dns_leak_protect` and `sniffer_streaming` so template DNS/sniffer/QUIC rules stay in effect (Clashoo still strips `fallback` under fake-ip).

## Workflow

1. **Confirm target parameters** from the user's request (use sensible defaults when unspecified):
   - `--core`: `sing-box` or `mihomo`
   - `--platform`:
     - `sing-box`: `linux` | `windows` | `macos` | `iphone` | `momo` | `2s-ui`
     - `mihomo`: `s-ui` | `windows` | `macos` | `linux`
   - `--profile <path>`: optional JSON profile with personal `localDomains`, `directIps`, `secret` (string or `{mihomo, "sing-box"}`), `ipv6`, `adblock`, `ghProxy`, `nodes`, and `customRules` (`mihomo.beforeQuic`, `mihomo.afterPrivateDomain`, `sing-box.afterPrivateIp`). Explicit CLI flags override profile values.
   - `--ipv6`: `plan-a` (default) | `ipv4-only` | `dual-stack`
   - `--adblock`: `auto` (default: `light` on `iphone`/`momo`, `pro` elsewhere) | `off` | `light` | `normal` | `pro` | `proplus` | `ultimate` (HaGeZi + AWAvenue fused sets)
   - `--nodes`: comma-separated self-hosted node names (default `自建节点-1,自建节点-2`; ignored on `mihomo --platform s-ui` and `sing-box --platform 2s-ui`)
   - `--local-domains`: comma-separated personal direct domains grouped into one `local_domains` rule-set (inline in Mihomo / 2s-ui / sing-box)
   - `--direct-ips`: comma-separated personal direct IP CIDRs (inserted before overseas QUIC reject in Mihomo and after `port: 853` reject in 2s-ui)
   - `--gh-proxy`: GitHub mirror prefix (default `none`; rule downloads go through `默认代理` / `http_clients`)
   - `--secret`: API secret (default `passwd` for sing-box, `""` for Mihomo)
   - `--block-stun`: optional flag for standalone `sing-box` to also reject overseas STUN alongside QUIC & port 853 (default allows STUN; `--allow-stun` kept as a backward-compatible no-op alias)
   - `--linux-exclude-cn`: optional flag for `mihomo --platform linux` to enable `route-exclude-address-set: [cn_ip, private_ip]` (auto-switches adblock to DNS-layer `rcode://name_error` to avoid domestic-IP ad bypass)

2. **Generate the configuration** using [generate.mjs](./scripts/generate.mjs) (resolve `<skill-dir>` to the directory containing this `SKILL.md`):
   ```bash
   node <skill-dir>/scripts/generate.mjs \
     --core sing-box \
     --platform linux \
     --out ./linux.json
   ```
   Examples for other platforms:
   ```bash
   # Sanitized public 2s-ui templates
   node <skill-dir>/scripts/generate.mjs --core mihomo --platform s-ui --local-domains example.com --out templates/mihomo/2s-ui-clash.yaml
   node <skill-dir>/scripts/generate.mjs --core sing-box --platform 2s-ui --local-domains example.com --out templates/sing-box/2s-ui-singbox.json

   # Private templates generated from local/my-profile.json into gitignored local/out/
   node <skill-dir>/scripts/generate.mjs --core mihomo --platform s-ui --profile local/my-profile.json --out local/out/2s-ui-clash.yaml
   node <skill-dir>/scripts/generate.mjs --core sing-box --platform 2s-ui --profile local/my-profile.json --out local/out/2s-ui-singbox.json

   # iPhone (SFI) low-memory profile
   node <skill-dir>/scripts/generate.mjs --core sing-box --platform iphone --adblock light --out ./iphone.json

   # Windows sing-box with custom self-hosted nodes
   node <skill-dir>/scripts/generate.mjs --core sing-box --platform windows --nodes "HK-Reality,JP-Hy2" --out ./windows.json
   ```

3. **If the user provided real self-hosted node details or share URIs** (VLESS, Hysteria2, Trojan, SS, etc.):
   - Pass their node names via `--nodes`, then replace the generated placeholder node objects in `outbounds` (sing-box) or `proxies` (Mihomo) with the user's actual credentials (set Hysteria2 `up_mbps`/`down_mbps` to ~80–100% of real ISP bandwidth).

4. **Validate the generated file** using [validate.mjs](./scripts/validate.mjs) (mandatory after every generation or manual edit):
   ```bash
   node <skill-dir>/scripts/validate.mjs ./linux.json
   ```
   Confirm exit code `0` and `ALL VALID`. If any check fails, fix the cause and re-validate before delivering to the user.

5. **Summarize for the user**:
   - Link the generated file path.
   - Note which platform adaptations, IPv6 mode, and adblock tier were applied.
   - Remind the user to disable built-in browser Secure DNS (DoH) so browser queries don't bypass TUN port-53 hijacking, and where to fill in credentials (if placeholders remain) or paste into 2s-ui Clash 订阅模板（`mihomo --platform s-ui`，兼容 S-UI） / 2s-ui JSON subscription template (for `sing-box --platform 2s-ui`).
   - For Clashoo routers using the universal Mihomo template, remind the user that Clashoo overrides UCI-managed fields and requires disabling `dns_leak_protect` and `sniffer_streaming` (plus matching `enable_ipv6=0`, `tcp/udp=tun`, `stack=mips`, `dash_pass`) so template DNS/sniffer/QUIC rules remain active.
