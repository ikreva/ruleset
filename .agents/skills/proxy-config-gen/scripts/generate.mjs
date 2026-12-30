#!/usr/bin/env node
/**
 * Multi-platform self-hosted proxy config generator (zero external dependencies).
 * Supports:
 *   - sing-box 1.14+: linux, windows, macos, iphone, momo, 2s-ui
 *   - mihomo:         s-ui, windows, macos, linux
 */
import fs from "node:fs";
import path from "node:path";

const VALID_CORES = new Set(["sing-box", "mihomo"]);
const VALID_PLATFORMS = {
  "sing-box": new Set(["linux", "windows", "macos", "iphone", "momo", "2s-ui"]),
  mihomo: new Set(["s-ui", "windows", "macos", "linux"]),
};
const VALID_IPV6 = new Set(["plan-a", "ipv4-only", "dual-stack"]);
const VALID_ADBLOCK = new Set(["auto", "off", "light", "normal", "pro", "proplus", "ultimate"]);

const ICON_MOFISH = "https://raw.githubusercontent.com/s0lnce/mofish-icon/refs/heads/main/mihomo/pure/corner";
const ICON_QURE = "https://raw.githubusercontent.com/Koolson/Qure/master/IconSet/Color";
const SELF_ADBLOCK_BASE = "https://github.com/ikreva/ruleset/releases/download/adblock";
const SELF_FAKEIP_BASE = "https://github.com/ikreva/ruleset/releases/download/fakeipfilter";
const META_SING = "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/sing";
const GEOSITE_SETS = [
  ["geosite-anthropic", "anthropic"],
  ["geosite-openai", "openai"],
  ["geosite-google-gemini", "google-gemini"],
  ["geosite-xai", "xai"],
  ["geosite-perplexity", "perplexity"],
  ["geosite-category-ai-!cn", "category-ai-!cn"],
  ["geosite-youtube", "youtube"],
  ["geosite-google", "google"],
  ["geosite-github", "github"],
  ["geosite-onedrive", "onedrive"],
  ["geosite-microsoft@cn", "microsoft@cn"],
  ["geosite-microsoft", "microsoft"],
  ["geosite-apple@cn", "apple@cn"],
  ["geosite-apple", "apple"],
  ["geosite-telegram", "telegram"],
  ["geosite-tiktok", "tiktok"],
  ["geosite-x", "x"],
  ["geosite-discord", "discord"],
  ["geosite-netflix", "netflix"],
  ["geosite-disney", "disney"],
  ["geosite-spotify", "spotify"],
  ["geosite-paypal", "paypal"],
  ["geosite-binance", "binance"],
  ["geosite-okx", "okx"],
  ["geosite-category-cryptocurrency", "category-cryptocurrency"],
  ["geosite-steam@cn", "steam@cn"],
  ["geosite-steam", "steam"],
  ["geosite-geolocation-!cn", "geolocation-!cn"],
  ["geosite-cn", "cn"],
  ["geosite-private", "private"],
];
const geoRuleSets = (ghProxy) =>
  GEOSITE_SETS.map(([tag, file]) => ({
    tag,
    type: "remote",
    url: ghUrl(ghProxy, `${META_SING}/geo/geosite/${file}.srs`),
    update_interval: "6h",
  }));

function usage(exitCode = 0) {
  const msg = `Usage:
  node generate.mjs --core <sing-box|mihomo> --platform <target> [options]

Options:
  --core <sing-box|mihomo>            Target proxy core (required)
  --platform <name>                   sing-box: linux|windows|macos|iphone|momo|2s-ui
                                      mihomo:   s-ui|windows|macos|linux
  --ipv6 <plan-a|ipv4-only|dual-stack> IPv6 strategy (default: plan-a)
  --adblock <auto|off|light|normal|pro|proplus|ultimate>
                                      HaGeZi + AWAvenue adblock tier (default: auto; light on iphone/momo, pro elsewhere)
  --profile <path>                    JSON profile file with localDomains/directIps/secret/customRules (CLI flags override)
  --nodes <a,b,...>                   Self-hosted node names (default: 自建节点-1,自建节点-2; ignored on s-ui/2s-ui)
  --local-domains <a.com,b.com>       Personal direct domains grouped into one reusable rule-set
  --direct-ips <cidr1,cidr2>          Personal direct IPs/CIDRs (added before overseas QUIC reject)
  --gh-proxy <url|none>               GitHub mirror prefix (default: none; rule downloads use default proxy)
  --secret <string>                   API secret (default: passwd for sing-box, "" for mihomo)
  --block-stun                        sing-box only: also reject overseas STUN alongside QUIC & port 853
                                      (default allows STUN so fakeipfilter-noncn STUN domains work out of the box)
  --linux-exclude-cn                  Mihomo linux only: add route-exclude-address-set [cn_ip, private_ip]
                                      and move adblock to DNS rcode://name_error (single-layer mutual exclusion)
  --out <path>                        Output file path (prints to stdout if omitted)
  -h, --help                          Show this help
`;
  (exitCode ? console.error : console.log)(msg);
  process.exit(exitCode);
}

function parseListValue(val) {
  if (Array.isArray(val)) {
    return val.map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof val === "string") {
    return val
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function parseArgs(argv) {
  const opts = {
    core: "",
    platform: "",
    profile: "",
    ipv6: "plan-a",
    adblock: "auto",
    nodes: "自建节点-1,自建节点-2",
    localDomains: "",
    directIps: "",
    ghProxy: "",
    secret: null,
    blockStun: false,
    linuxExcludeCn: false,
    out: "",
    customRules: {
      mihomo: { beforeQuic: [], afterPrivateDomain: [] },
      "sing-box": { afterPrivateIp: [] },
    },
  };
  const cliSet = new Set();

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") usage(0);
    else if (a === "--block-stun") {
      opts.blockStun = true;
      cliSet.add("blockStun");
    } else if (a === "--linux-exclude-cn") opts.linuxExcludeCn = true;
    else if (a.startsWith("--")) {
      const key = a.slice(2);
      const val = argv[++i];
      if (val === undefined) {
        console.error(`Missing value for --${key}`);
        usage(1);
      }
      if (key === "core") opts.core = val.toLowerCase();
      else if (key === "platform") opts.platform = val.toLowerCase();
      else if (key === "profile") opts.profile = val;
      else if (key === "ipv6") {
        opts.ipv6 = val.toLowerCase();
        cliSet.add("ipv6");
      } else if (key === "adblock") {
        opts.adblock = val.toLowerCase();
        cliSet.add("adblock");
      } else if (key === "nodes") {
        opts.nodes = val;
        cliSet.add("nodes");
      } else if (key === "local-domains") {
        opts.localDomains = val;
        cliSet.add("localDomains");
      } else if (key === "direct-ips") {
        opts.directIps = val;
        cliSet.add("directIps");
      } else if (key === "gh-proxy") {
        opts.ghProxy = val;
        cliSet.add("ghProxy");
      } else if (key === "secret") {
        opts.secret = val;
        cliSet.add("secret");
      } else if (key === "out") opts.out = val;
      else {
        console.error(`Unknown option: --${key}`);
        usage(1);
      }
    } else {
      console.error(`Unexpected argument: ${a}`);
      usage(1);
    }
  }

  if (!VALID_CORES.has(opts.core)) {
    console.error(`Invalid or missing --core: "${opts.core}". Expected: sing-box | mihomo`);
    usage(1);
  }
  if (!VALID_PLATFORMS[opts.core].has(opts.platform)) {
    console.error(
      `Invalid --platform "${opts.platform}" for core "${opts.core}". Expected: ${[...VALID_PLATFORMS[opts.core]].join(" | ")}`
    );
    usage(1);
  }

  let profileData = null;
  if (opts.profile) {
    const profilePath = path.resolve(opts.profile);
    try {
      profileData = JSON.parse(fs.readFileSync(profilePath, "utf8"));
    } catch (e) {
      console.error(`Failed to read/parse --profile "${opts.profile}": ${e.message}`);
      process.exit(1);
    }
    if (!profileData || typeof profileData !== "object" || Array.isArray(profileData)) {
      console.error(`Invalid --profile "${opts.profile}": expected a JSON object`);
      process.exit(1);
    }
  }

  if (profileData) {
    if (!cliSet.has("ipv6") && typeof profileData.ipv6 === "string" && profileData.ipv6.trim()) {
      opts.ipv6 = profileData.ipv6.trim().toLowerCase();
    }
    if (!cliSet.has("adblock") && typeof profileData.adblock === "string" && profileData.adblock.trim()) {
      opts.adblock = profileData.adblock.trim().toLowerCase();
    }
    if (!cliSet.has("ghProxy") && typeof profileData.ghProxy === "string") {
      opts.ghProxy = profileData.ghProxy.trim();
    }
    if (!cliSet.has("nodes") && profileData.nodes !== undefined) {
      opts.nodes = profileData.nodes;
    }
    if (!cliSet.has("localDomains") && profileData.localDomains !== undefined) {
      opts.localDomains = profileData.localDomains;
    }
    if (!cliSet.has("directIps") && profileData.directIps !== undefined) {
      opts.directIps = profileData.directIps;
    }
    if (!cliSet.has("secret") && profileData.secret !== undefined && profileData.secret !== null) {
      if (typeof profileData.secret === "string") {
        opts.secret = profileData.secret;
      } else if (typeof profileData.secret === "object" && typeof profileData.secret[opts.core] === "string") {
        opts.secret = profileData.secret[opts.core];
      }
    }
    if (profileData.customRules && typeof profileData.customRules === "object") {
      const mRules = profileData.customRules.mihomo;
      if (mRules && typeof mRules === "object") {
        if (Array.isArray(mRules.beforeQuic)) {
          opts.customRules.mihomo.beforeQuic = mRules.beforeQuic.map((r) => String(r).trim()).filter(Boolean);
        }
        if (Array.isArray(mRules.afterPrivateDomain)) {
          opts.customRules.mihomo.afterPrivateDomain = mRules.afterPrivateDomain
            .map((r) => String(r).trim())
            .filter(Boolean);
        }
      }
      const sbRules = profileData.customRules["sing-box"];
      if (sbRules && typeof sbRules === "object") {
        if (Array.isArray(sbRules.afterPrivateIp)) {
          opts.customRules["sing-box"].afterPrivateIp = sbRules.afterPrivateIp.filter(
            (r) => r && typeof r === "object"
          );
        }
      }
    }
  }

  if (!VALID_IPV6.has(opts.ipv6)) {
    console.error(`Invalid --ipv6: "${opts.ipv6}". Expected: plan-a | ipv4-only | dual-stack`);
    usage(1);
  }
  if (!VALID_ADBLOCK.has(opts.adblock)) {
    console.error(`Invalid --adblock: "${opts.adblock}". Expected: ${[...VALID_ADBLOCK].join(" | ")}`);
    usage(1);
  }

  // Resolve auto adblock tier based on platform RAM constraints
  if (opts.adblock === "auto") {
    opts.adblock = opts.platform === "iphone" || opts.platform === "momo" ? "light" : "pro";
  }

  // Normalize gh-proxy prefix
  if (!opts.ghProxy || opts.ghProxy === "none" || opts.ghProxy === "off") {
    opts.ghProxy = "";
  } else if (!opts.ghProxy.endsWith("/")) {
    opts.ghProxy += "/";
  }

  // Normalize node list, local domains, and direct IPs
  opts.nodeList = parseListValue(opts.nodes);
  if (!opts.nodeList.length) opts.nodeList = ["自建节点-1", "自建节点-2"];
  opts.localDomainList = parseListValue(opts.localDomains)
    .map((s) => s.replace(/^\+\./, ""))
    .filter(Boolean);
  opts.directIpList = parseListValue(opts.directIps);

  if (opts.secret === null) {
    opts.secret = opts.core === "sing-box" ? "passwd" : "";
  }

  return opts;
}

function ghUrl(ghProxy, rawUrl) {
  return ghProxy ? `${ghProxy}${rawUrl}` : rawUrl;
}

// ============================================================================
// sing-box 1.14+ Generator
// ============================================================================
function buildSingBoxNodes(nodeList) {
  return nodeList.map((tag, idx) => {
    if (idx % 2 === 0) {
      return {
        tag,
        type: "vless",
        server: "your-server.example.com",
        server_port: 443,
        uuid: "YOUR_UUID",
        flow: "xtls-rprx-vision",
        tls: {
          enabled: true,
          server_name: "www.microsoft.com",
          utls: { enabled: true, fingerprint: "chrome" },
          reality: { enabled: true, public_key: "YOUR_PUBLIC_KEY", short_id: "YOUR_SHORT_ID" },
        },
      };
    }
    return {
      tag,
      type: "hysteria2",
      server: "your-server.example.com",
      server_port: 443,
      password: "YOUR_PASSWORD",
      up_mbps: 100,
      down_mbps: 500,
      tls: { enabled: true, server_name: "your-server.example.com" },
    };
  });
}

function generateSingBox(opts) {
  if (opts.platform === "2s-ui") return generateSingBox2SUI(opts);
  const { platform, ipv6, adblock, nodeList, ghProxy, secret, blockStun, localDomainList, directIpList, customRules } =
    opts;
  const isMomo = platform === "momo";
  const isIphone = platform === "iphone";
  const isWindows = platform === "windows";
  const isLinux = platform === "linux";

  const fakeipTag = isMomo ? "fake-ip-dns-server" : "fakeip";
  const adTag = adblock !== "off" ? `hagezi-${adblock}` : null;

  // --- DNS servers ---
  const fakeipServer = { tag: fakeipTag, type: "fakeip", inet4_range: "198.19.0.0/16" };
  if (ipv6 === "dual-stack") {
    fakeipServer.inet6_range = "fc00::/18";
  }

  const dnsServers = [
    { tag: "ali", type: "https", server: "223.5.5.5" },
    { tag: "google", type: "https", server: "8.8.8.8", detour: "🚀 默认代理" },
    fakeipServer,
  ];

  // --- DNS rules ---
  const dnsRules = [
    { query_type: ["HTTPS", "SVCB"], action: "reject" },
    {
      domain: ["use-application-dns.net", "mask.icloud.com", "mask-h2.icloud.com", "_dns.resolver.arpa"],
      action: "predefined",
      rcode: "NXDOMAIN",
    },
    { clash_mode: "Direct", server: "ali" },
  ];

  if (ipv6 === "plan-a") {
    dnsRules.push(
      { clash_mode: "Global", query_type: "AAAA", action: "predefined", rcode: "NOERROR" },
      { clash_mode: "Global", query_type: "A", server: fakeipTag, rewrite_ttl: 1 },
      { clash_mode: "Global", server: "google" }
    );
  } else {
    dnsRules.push(
      { clash_mode: "Global", query_type: ["A", "AAAA"], server: fakeipTag, rewrite_ttl: 1 },
      { clash_mode: "Global", server: "google" }
    );
  }

  if (localDomainList.length) dnsRules.push({ rule_set: "local-domains", server: "ali" });
  dnsRules.push({ rule_set: ["geosite-private", "fakeipfilter-cn"], server: "ali" });

  if (ipv6 === "plan-a") {
    dnsRules.push({ rule_set: "fakeipfilter-noncn", query_type: "AAAA", action: "predefined", rcode: "NOERROR" });
  }
  dnsRules.push({ rule_set: "fakeipfilter-noncn", server: "google" });

  if (adTag) {
    dnsRules.push({ rule_set: adTag, action: "predefined", rcode: "NXDOMAIN" });
  }

  dnsRules.push(
    { rule_set: ["geosite-cn", "geosite-microsoft@cn", "geosite-apple@cn", "geosite-steam@cn"], server: "ali" },
    {
      type: "logical",
      mode: "and",
      rules: [{ query_type: ["A", "AAAA"] }, { rule_set: "geosite-geolocation-!cn", invert: true }],
      action: "evaluate",
      server: "google",
      client_subnet: "223.5.5.0/24",
      timeout: "2s",
    },
    { match_response: true, rule_set: "geoip-cn", server: "ali" }
  );

  if (ipv6 === "plan-a") {
    dnsRules.push(
      { query_type: "AAAA", action: "predefined", rcode: "NOERROR" },
      { query_type: "A", server: fakeipTag, rewrite_ttl: 1 }
    );
  } else {
    dnsRules.push({ query_type: ["A", "AAAA"], server: fakeipTag, rewrite_ttl: 1 });
  }

  const dnsStrategy = ipv6 === "ipv4-only" ? "ipv4_only" : "prefer_ipv4";

  // --- Outbounds ---
  const groupOutbounds = ["🚀 默认代理", "⚡ 自动选择", "🎯 直接连接", "🚫 禁止连接", ...nodeList];
  const businessGroups = [
    "🤖 AI",
    "🧠 Claude",
    "💡 ChatGPT",
    "✨ Gemini",
    "🌌 Grok",
    "🔮 Perplexity",
    "📹 YouTube",
    "🔍 Google",
    "🐙 GitHub",
    "✈️ Telegram",
    "🎵 TikTok",
    "𝕏 X",
    "💬 Discord",
    "🎬 Netflix",
    "🏰 Disney+",
    "🎧 Spotify",
    "💰 Wallet",
    "🎮 Steam",
    "🪟 Microsoft",
    "☁️ OneDrive",
    "🍎 Apple",
    "🐟 漏网之鱼",
    "GLOBAL",
  ];

  const outbounds = [
    { tag: "🚀 默认代理", type: "selector", outbounds: ["⚡ 自动选择", ...nodeList] },
    {
      tag: "⚡ 自动选择",
      type: "urltest",
      outbounds: [...nodeList],
      url: "https://clients1.google.com/generate_204",
      interval: isIphone ? "10m" : "5m",
      tolerance: 100,
    },
    ...businessGroups.map((tag) => ({ tag, type: "selector", outbounds: [...groupOutbounds] })),
    { tag: "🎯 直接连接", type: "direct", domain_resolver: "ali" },
    { tag: "🚫 禁止连接", type: "block" },
  ];

  if (isWindows) {
    outbounds.push({ tag: "🌉 桥接", type: "bridge" });
  }
  outbounds.push(...buildSingBoxNodes(nodeList));

  // --- Route rules ---
  const routeRules = [];
  if (isLinux) {
    routeRules.push({
      type: "logical",
      mode: "and",
      rules: [
        { port: [53, 853], invert: true },
        { clash_mode: "Global", invert: true },
        { type: "logical", mode: "or", rules: [{ ip_is_private: true }, { rule_set: "geoip-cn" }] },
      ],
      action: "bypass",
    });
  } else if (isWindows) {
    routeRules.push({
      type: "logical",
      mode: "and",
      rules: [
        { port: [53, 853], invert: true },
        { clash_mode: "Global", invert: true },
        { preferred_by: ["🌉 桥接"] },
        { type: "logical", mode: "or", rules: [{ ip_is_private: true }, { rule_set: "geoip-cn" }] },
      ],
      outbound: "🌉 桥接",
    });
  }

  const sniffExclude = [{ domain_suffix: "push.apple.com" }];
  if (localDomainList.length) sniffExclude.push({ rule_set: "local-domains" });
  sniffExclude.push({ rule_set: "geoip-telegram" });
  routeRules.push({
    type: "logical",
    mode: "or",
    rules: sniffExclude,
    invert: true,
    action: "sniff",
    sniffer: ["http", "tls", "stun", "quic", "dns"],
    timeout: "100ms",
  });

  if (isMomo) {
    routeRules.push({ inbound: "dns-in", action: "hijack-dns" });
  } else {
    routeRules.push({
      type: "logical",
      mode: "or",
      rules: [{ port: 53 }, { protocol: "dns" }],
      action: "hijack-dns",
    });
  }

  if (localDomainList.length) routeRules.push({ rule_set: "local-domains", outbound: "🎯 直接连接" });
  if (directIpList.length) routeRules.push({ ip_cidr: [...directIpList], outbound: "🎯 直接连接" });

  routeRules.push({ ip_is_private: true, outbound: "🎯 直接连接" });
  if (customRules["sing-box"].afterPrivateIp.length) {
    routeRules.push(...customRules["sing-box"].afterPrivateIp);
  }
  routeRules.push(
    {
      type: "logical",
      mode: "or",
      rules: [{ port: 853 }, blockStun ? { protocol: ["stun", "quic"] } : { protocol: "quic" }],
      action: "reject",
      no_drop: true,
    },
    { network: "icmp", action: "resolve" },
    { network: "icmp", outbound: "🎯 直接连接" },
    { clash_mode: "Direct", outbound: "🎯 直接连接" },
    { clash_mode: "Global", outbound: "GLOBAL" },
    { rule_set: "geosite-private", outbound: "🎯 直接连接" },
    { rule_set: "fakeipfilter-cn", outbound: "🎯 直接连接" }
  );

  if (adTag) {
    routeRules.push({ rule_set: adTag, action: "reject" });
  }

  routeRules.push(
    { rule_set: "geosite-anthropic", outbound: "🧠 Claude" },
    { ip_cidr: ["160.79.104.0/21", "2607:6bc0::/32"], outbound: "🧠 Claude" },
    { rule_set: "geosite-openai", outbound: "💡 ChatGPT" },
    { rule_set: "geosite-google-gemini", outbound: "✨ Gemini" },
    { rule_set: "geosite-xai", outbound: "🌌 Grok" },
    { rule_set: "geosite-perplexity", outbound: "🔮 Perplexity" },
    { rule_set: "geosite-category-ai-!cn", outbound: "🤖 AI" },
    { rule_set: "geosite-youtube", outbound: "📹 YouTube" },
    { rule_set: "geosite-google", outbound: "🔍 Google" },
    { rule_set: "geosite-github", outbound: "🐙 GitHub" },
    { rule_set: "geosite-onedrive", outbound: "☁️ OneDrive" },
    { rule_set: "geosite-microsoft@cn", outbound: "🎯 直接连接" },
    { rule_set: "geosite-microsoft", outbound: "🪟 Microsoft" },
    { rule_set: "geosite-apple@cn", outbound: "🎯 直接连接" },
    { rule_set: "geosite-apple", outbound: "🍎 Apple" },
    { rule_set: "geosite-telegram", outbound: "✈️ Telegram" },
    { rule_set: "geosite-tiktok", outbound: "🎵 TikTok" },
    { rule_set: "geosite-x", outbound: "𝕏 X" },
    { rule_set: "geosite-discord", outbound: "💬 Discord" },
    { rule_set: "geosite-netflix", outbound: "🎬 Netflix" },
    { rule_set: "geosite-disney", outbound: "🏰 Disney+" },
    { rule_set: "geosite-spotify", outbound: "🎧 Spotify" },
    { rule_set: "geosite-paypal", outbound: "💰 Wallet" },
    { rule_set: "geosite-binance", outbound: "💰 Wallet" },
    { rule_set: "geosite-okx", outbound: "💰 Wallet" },
    { rule_set: "geosite-category-cryptocurrency", outbound: "💰 Wallet" },
    { rule_set: "geosite-steam@cn", outbound: "🎯 直接连接" },
    { rule_set: "geosite-steam", outbound: "🎮 Steam" },
    { rule_set: "geosite-geolocation-!cn", outbound: "🚀 默认代理" },
    { rule_set: "geosite-cn", outbound: "🎯 直接连接" }
  );

  if (isMomo) {
    routeRules.push({ action: "resolve" });
  } else {
    routeRules.push({ inbound: "mixed-in", action: "resolve" });
  }

  routeRules.push(
    { rule_set: "geoip-telegram", outbound: "✈️ Telegram" },
    { rule_set: "geoip-cn", outbound: "🎯 直接连接" }
  );

  // --- Rule sets ---
  const ruleSets = [];
  if (localDomainList.length) {
    ruleSets.push({
      tag: "local-domains",
      type: "inline",
      rules: [{ domain_suffix: [...localDomainList] }],
    });
  }
  ruleSets.push({
    tag: ["fakeipfilter-cn", "fakeipfilter-noncn"],
    type: "remote",
    url: ghUrl(ghProxy, `${SELF_FAKEIP_BASE}/{tag}.srs`),
    update_interval: "6h",
  });
  if (adTag) {
    ruleSets.push({
      tag: adTag,
      type: "remote",
      url: ghUrl(ghProxy, `${SELF_ADBLOCK_BASE}/${adTag}.srs`),
      update_interval: "6h",
    });
  }
  ruleSets.push(
    ...geoRuleSets(ghProxy),
    {
      tag: "geoip-telegram",
      type: "remote",
      url: ghUrl(ghProxy, `${META_SING}/geo/geoip/telegram.srs`),
      update_interval: "6h",
    },
    {
      tag: "geoip-cn",
      type: "remote",
      url: ghUrl(ghProxy, `${META_SING}/geo/geoip/cn.srs`),
      update_interval: "6h",
    }
  );

  // --- Inbounds ---
  const tunAddress =
    ipv6 === "ipv4-only"
      ? [isMomo ? "172.31.0.1/30" : "172.19.0.1/30"]
      : [isMomo ? "172.31.0.1/30" : "172.19.0.1/30", "fdfe:dcba:9876::1/126"];

  let inbounds;
  if (isMomo) {
    inbounds = [
      { tag: "dns-in", type: "direct", listen: "::", listen_port: 1053 },
      { tag: "http-in", type: "http", listen: "::", listen_port: 8080 },
      { tag: "socks-in", type: "socks", listen: "::", listen_port: 1080 },
      { tag: "redirect-in", type: "redirect", listen: "::", listen_port: 17890 },
      { tag: "tproxy-in", type: "tproxy", listen: "::", listen_port: 7891 },
      {
        tag: "tun-in",
        type: "tun",
        interface_name: "momo",
        address: tunAddress,
        auto_route: false,
        auto_redirect: false,
      },
    ];
  } else if (isLinux) {
    inbounds = [
      { tag: "tun-in", type: "tun", address: tunAddress, auto_route: true, auto_redirect: true },
      { tag: "mixed-in", type: "mixed", listen: "0.0.0.0", listen_port: 17890 },
    ];
  } else {
    const mixedListen = isWindows ? "0.0.0.0" : "127.0.0.1";
    inbounds = [
      {
        tag: "tun-in",
        type: "tun",
        address: tunAddress,
        auto_route: true,
        ...(isIphone ? {} : { strict_route: true }),
        platform: {
          http_proxy: { enabled: true, server: "127.0.0.1", server_port: 17890 },
        },
      },
      { tag: "mixed-in", type: "mixed", listen: mixedListen, listen_port: 17890 },
    ];
  }

  // --- Assemble top-level config ---
  const cfg = {
    $schema: "https://sing-box.sagernet.org/schema.json",
    dns: {
      servers: dnsServers,
      rules: dnsRules,
      final: "google",
      strategy: dnsStrategy,
      cache_capacity: isIphone ? 2048 : 8192,
      optimistic: { enabled: true },
      reverse_mapping: true,
    },
    outbounds,
    http_clients: [{ tag: "默认代理下载", detour: "🚀 默认代理" }],
    route: {
      rules: routeRules,
      rule_set: ruleSets,
      final: "🐟 漏网之鱼",
      default_http_client: "默认代理下载",
      auto_detect_interface: true,
      default_domain_resolver: { server: "ali", strategy: dnsStrategy },
    },
    inbounds,
  };

  if (!isIphone) {
    const dashPath = isLinux ? "/etc/sing-box/dashboard" : "dashboard";
    cfg.services = [
      {
        type: "api",
        listen: isLinux || isMomo ? "0.0.0.0" : "127.0.0.1",
        listen_port: 9090,
        secret,
        dashboard: {
          enabled: true,
          path: dashPath,
          download_url: ghUrl(
            ghProxy,
            "https://github.com/SagerNet/sing-box-dashboard/archive/refs/heads/gh-pages.zip"
          ),
        },
      },
    ];
  }

  if (isIphone) {
    cfg.experimental = { cache_file: { enabled: true } };
  } else if (isLinux || isMomo) {
    cfg.experimental = {
      cache_file: {
        enabled: true,
        path: isLinux ? "/etc/sing-box/cache.db" : "cache.db",
        store_dns: true,
      },
      clash_api: {
        external_controller: "0.0.0.0:9095",
        external_ui: isLinux ? "/etc/sing-box/ui" : "ui",
        external_ui_download_url: ghUrl(
          ghProxy,
          "https://github.com/MetaCubeX/Yacd-meta/archive/refs/heads/gh-pages.zip"
        ),
        secret,
        default_mode: "Rule",
      },
    };
  } else {
    cfg.experimental = {
      cache_file: { enabled: true, store_dns: true },
    };
  }

  cfg.certificate = { store: "chrome" };
  if (!isIphone) {
    cfg.ntp = { enabled: true, server: "time.apple.com" };
  }
  cfg.log = { disabled: false, level: "info", timestamp: true };

  return JSON.stringify(cfg, null, 2) + "\n";
}

// ============================================================================
// 2s-ui JSON subscription generator (sing-box outbound_groups template)
// ============================================================================
function generateSingBox2SUI(opts) {
  const { ipv6, adblock, ghProxy, secret, localDomainList, directIpList, customRules } = opts;
  const apiSecret = secret || "";
  const adTag = adblock !== "off" ? `hagezi-${adblock}` : null;
  const isDualStack = ipv6 === "dual-stack";
  const isIpv4Only = ipv6 === "ipv4-only";
  const dnsStrategy = isIpv4Only ? "ipv4_only" : "prefer_ipv4";

  const fakeip = { tag: "fakeip", type: "fakeip", inet4_range: "198.19.0.0/16" };
  if (isDualStack) fakeip.inet6_range = "fc00::/18";

  const dnsRules = [
    { query_type: ["HTTPS", "SVCB"], action: "reject" },
    {
      domain: ["use-application-dns.net", "mask.icloud.com", "mask-h2.icloud.com", "_dns.resolver.arpa"],
      action: "predefined",
      rcode: "NXDOMAIN",
    },
    { clash_mode: "Direct", server: "ali" },
    { clash_mode: "Global", query_type: "AAAA", action: "predefined", rcode: "NOERROR" },
    { clash_mode: "Global", query_type: "A", server: "fakeip", rewrite_ttl: 1 },
    { clash_mode: "Global", server: "google" },
  ];
  if (localDomainList.length) dnsRules.push({ rule_set: "local-domains", server: "ali" });
  dnsRules.push({ rule_set: ["geosite-private", "fakeipfilter-cn"], server: "ali" });
  if (!isDualStack) {
    dnsRules.push({ rule_set: "fakeipfilter-noncn", query_type: "AAAA", action: "predefined", rcode: "NOERROR" });
  }
  dnsRules.push(
    { rule_set: "fakeipfilter-noncn", server: "google" },
    { rule_set: ["geosite-cn", "geosite-microsoft@cn", "geosite-apple@cn", "geosite-steam@cn"], server: "ali" },
    {
      type: "logical",
      mode: "and",
      rules: [
        { query_type: ["A", "AAAA"] },
        { rule_set: "geosite-geolocation-!cn", invert: true },
      ],
      action: "evaluate",
      server: "google",
      client_subnet: "223.5.5.0/24",
      timeout: "2s",
    },
    { match_response: true, rule_set: "geoip-cn", server: "ali" }
  );
  if (isDualStack) {
    dnsRules.push({ query_type: ["A", "AAAA"], server: "fakeip", rewrite_ttl: 1 });
  } else {
    dnsRules.push(
      { query_type: "AAAA", action: "predefined", rcode: "NOERROR" },
      { query_type: "A", server: "fakeip", rewrite_ttl: 1 }
    );
  }

  const serviceOutbounds = ["🚀 默认代理", "⚡ 自动选择", "🎯 直接连接", "🚫 禁止连接", "all"];
  const serviceGroups = [
    "🤖 AI",
    "🧠 Claude",
    "💡 ChatGPT",
    "✨ Gemini",
    "🌌 Grok",
    "🔮 Perplexity",
    "📹 YouTube",
    "🔍 Google",
    "🐙 GitHub",
    "✈️ Telegram",
    "🎵 TikTok",
    "𝕏 X",
    "💬 Discord",
    "🎬 Netflix",
    "🏰 Disney+",
    "🎧 Spotify",
    "💰 Wallet",
    "🎮 Steam",
    "🪟 Microsoft",
    "☁️ OneDrive",
    "🍎 Apple",
    "🐟 漏网之鱼",
  ];
  const outboundGroups = [
    { tag: "🚀 默认代理", type: "selector", outbounds: ["⚡ 自动选择", "all"] },
    {
      tag: "⚡ 自动选择",
      type: "urltest",
      outbounds: ["all"],
      url: "https://www.gstatic.com/generate_204",
      interval: "5m",
      tolerance: 50,
    },
    { tag: "🎯 直接连接", type: "direct", domain_resolver: "ali" },
    { tag: "🚫 禁止连接", type: "block" },
  ];
  if (adTag) {
    outboundGroups.push({
      tag: "🛡️ 广告拦截",
      type: "selector",
      outbounds: ["🚫 禁止连接", "🚀 默认代理", "⚡ 自动选择", "🎯 直接连接", "all"],
      default: "🚫 禁止连接",
    });
  }
  for (const tag of serviceGroups) {
    outboundGroups.push({ tag, type: "selector", outbounds: [...serviceOutbounds] });
  }
  outboundGroups.push({
    tag: "GLOBAL",
    type: "selector",
    outbounds: ["🚀 默认代理", "⚡ 自动选择", ...(adTag ? ["🛡️ 广告拦截"] : []), "🎯 直接连接", "🚫 禁止连接", "all"],
  });

  const routeRules = [
    { port: 853, action: "reject" },
  ];
  if (directIpList.length) routeRules.push({ ip_cidr: [...directIpList], outbound: "🎯 直接连接" });
  const sniffExclude = [{ domain_suffix: "push.apple.com" }];
  if (localDomainList.length) sniffExclude.push({ rule_set: "local-domains" });
  sniffExclude.push({ rule_set: "geoip-telegram" });
  routeRules.push(
    {
      type: "logical",
      mode: "or",
      rules: sniffExclude,
      invert: true,
      action: "sniff",
      sniffer: ["http", "tls", "quic", "dns"],
      timeout: "100ms",
    },
    { type: "logical", mode: "or", rules: [{ port: 53 }, { protocol: "dns" }], action: "hijack-dns" }
  );
  if (localDomainList.length) routeRules.push({ rule_set: "local-domains", outbound: "🎯 直接连接" });
  routeRules.push(
    {
      type: "logical",
      mode: "and",
      rules: [{ rule_set: "geosite-geolocation-!cn" }, { network: "udp" }, { port: 443 }],
      action: "reject",
      no_drop: true,
    },
    { ip_is_private: true, outbound: "🎯 直接连接" }
  );
  if (customRules["sing-box"].afterPrivateIp.length) {
    routeRules.push(...customRules["sing-box"].afterPrivateIp);
  }
  routeRules.push(
    { network: "icmp", action: "resolve" },
    { network: "icmp", outbound: "🎯 直接连接" },
    { clash_mode: "Direct", outbound: "🎯 直接连接" },
    { clash_mode: "Global", outbound: "GLOBAL" },
    { rule_set: "geosite-private", outbound: "🎯 直接连接" },
    { rule_set: "fakeipfilter-cn", outbound: "🎯 直接连接" }
  );
  if (adTag) routeRules.push({ rule_set: adTag, outbound: "🛡️ 广告拦截" });
  routeRules.push(
    { rule_set: "geosite-anthropic", outbound: "🧠 Claude" },
    { ip_cidr: ["160.79.104.0/21", "2607:6bc0::/32"], outbound: "🧠 Claude" },
    { rule_set: "geosite-openai", outbound: "💡 ChatGPT" },
    { rule_set: "geosite-google-gemini", outbound: "✨ Gemini" },
    { rule_set: "geosite-xai", outbound: "🌌 Grok" },
    { rule_set: "geosite-perplexity", outbound: "🔮 Perplexity" },
    { rule_set: "geosite-category-ai-!cn", outbound: "🤖 AI" },
    { rule_set: "geosite-youtube", outbound: "📹 YouTube" },
    { rule_set: "geosite-google", outbound: "🔍 Google" },
    { rule_set: "geosite-github", outbound: "🐙 GitHub" },
    { rule_set: "geosite-onedrive", outbound: "☁️ OneDrive" },
    { rule_set: "geosite-microsoft@cn", outbound: "🎯 直接连接" },
    { rule_set: "geosite-microsoft", outbound: "🪟 Microsoft" },
    { rule_set: "geosite-apple@cn", outbound: "🎯 直接连接" },
    { rule_set: "geosite-apple", outbound: "🍎 Apple" },
    { rule_set: "geosite-telegram", outbound: "✈️ Telegram" },
    { rule_set: "geosite-tiktok", outbound: "🎵 TikTok" },
    { rule_set: "geosite-x", outbound: "𝕏 X" },
    { rule_set: "geosite-discord", outbound: "💬 Discord" },
    { rule_set: "geosite-netflix", outbound: "🎬 Netflix" },
    { rule_set: "geosite-disney", outbound: "🏰 Disney+" },
    { rule_set: "geosite-spotify", outbound: "🎧 Spotify" },
    { rule_set: "geosite-paypal", outbound: "💰 Wallet" },
    { rule_set: "geosite-binance", outbound: "💰 Wallet" },
    { rule_set: "geosite-okx", outbound: "💰 Wallet" },
    { rule_set: "geosite-category-cryptocurrency", outbound: "💰 Wallet" },
    { rule_set: "geosite-steam@cn", outbound: "🎯 直接连接" },
    { rule_set: "geosite-steam", outbound: "🎮 Steam" },
    { rule_set: "geosite-geolocation-!cn", outbound: "🚀 默认代理" },
    { rule_set: "geosite-cn", outbound: "🎯 直接连接" },
    { inbound: "mixed-in", action: "resolve", strategy: dnsStrategy },
    { rule_set: "geoip-google", outbound: "🔍 Google" },
    { rule_set: "geoip-apple", outbound: "🍎 Apple" },
    { rule_set: "geoip-telegram", outbound: "✈️ Telegram" },
    { rule_set: "geoip-netflix", outbound: "🎬 Netflix" },
    { rule_set: "geoip-cn", outbound: "🎯 直接连接" }
  );

  const ruleSets = [];
  if (localDomainList.length) {
    ruleSets.push({
      tag: "local-domains",
      type: "inline",
      rules: [{ domain_suffix: [...localDomainList] }],
    });
  }
  ruleSets.push({
    tag: ["fakeipfilter-cn", "fakeipfilter-noncn"],
    type: "remote",
    url: ghUrl(ghProxy, `${SELF_FAKEIP_BASE}/{tag}.srs`),
    update_interval: "6h",
  });
  if (adTag) {
    ruleSets.push({
      tag: adTag,
      type: "remote",
      url: ghUrl(ghProxy, `${SELF_ADBLOCK_BASE}/${adTag}.srs`),
      update_interval: "6h",
    });
  }
  ruleSets.push(...geoRuleSets(ghProxy));
  ruleSets.push(
    {
      tag: "geoip-google",
      type: "remote",
      url: ghUrl(ghProxy, `${META_SING}/geo/geoip/google.srs`),
      update_interval: "6h",
    },
    {
      tag: "geoip-apple",
      type: "remote",
      url: ghUrl(ghProxy, `${META_SING}/geo-lite/geoip/apple.srs`),
      update_interval: "6h",
    },
    {
      tag: "geoip-telegram",
      type: "remote",
      url: ghUrl(ghProxy, `${META_SING}/geo/geoip/telegram.srs`),
      update_interval: "6h",
    },
    {
      tag: "geoip-netflix",
      type: "remote",
      url: ghUrl(ghProxy, `${META_SING}/geo/geoip/netflix.srs`),
      update_interval: "6h",
    },
    {
      tag: "geoip-cn",
      type: "remote",
      url: ghUrl(ghProxy, `${META_SING}/geo/geoip/cn.srs`),
      update_interval: "6h",
    }
  );

  const tunAddress = isIpv4Only
    ? ["172.19.0.1/30"]
    : ["172.19.0.1/30", "fdfe:dcba:9876::1/126"];

  const cfg = {
    log: { disabled: false, level: "info", timestamp: true },
    dns: {
      servers: [
        { tag: "ali", type: "https", server: "223.5.5.5" },
        { tag: "google", type: "https", server: "8.8.8.8", detour: "🚀 默认代理" },
        fakeip,
      ],
      rules: dnsRules,
      final: "google",
      strategy: dnsStrategy,
      cache_capacity: 8192,
      optimistic: { enabled: true },
      reverse_mapping: true,
    },
    outbound_groups: outboundGroups,
    inbounds: [
      { tag: "tun-in", type: "tun", address: tunAddress, auto_route: true, strict_route: true },
      { tag: "mixed-in", type: "mixed", listen: "127.0.0.1", listen_port: 17890 },
    ],
    services: [
      {
        type: "api",
        tag: "api-in",
        listen: "127.0.0.1",
        listen_port: 9090,
        secret: apiSecret,
        dashboard: {
          enabled: true,
          path: "dashboard",
          download_url: ghUrl(
            ghProxy,
            "https://github.com/SagerNet/sing-box-dashboard/archive/refs/heads/gh-pages.zip"
          ),
          http_client: "默认代理下载",
        },
      },
    ],
    ntp: { enabled: true, server: "time.apple.com" },
    certificate: { store: "chrome" },
    rules: routeRules,
    rule_set: ruleSets,
    final: "🐟 漏网之鱼",
    default_domain_resolver: { server: "ali", strategy: dnsStrategy },
    experimental: {
      cache_file: { enabled: true, path: "cache.db", store_fakeip: true, store_dns: true },
      clash_api: {
        external_controller: "127.0.0.1:9095",
        external_ui: "ui",
        secret: apiSecret,
        external_ui_download_url: ghUrl(
          ghProxy,
          "https://github.com/MetaCubeX/Yacd-meta/archive/refs/heads/gh-pages.zip"
        ),
        external_ui_download_detour: "🚀 默认代理",
        default_mode: "rule",
      },
    },
    http_clients: [{ tag: "默认代理下载", detour: "🚀 默认代理" }],
    default_http_client: "默认代理下载",
  };
  return format2SUIJson(cfg);
}

function inlineJson(value) {
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return `[ ${value.map(inlineJson).join(", ")} ]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) return "{}";
    return `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${inlineJson(v)}`).join(", ")} }`;
  }
  return JSON.stringify(value);
}

function format2SUIJson(cfg) {
  const lines = ["{"];
  const entries = Object.entries(cfg);
  entries.forEach(([key, value], index) => {
    const comma = index < entries.length - 1 ? "," : "";
    if (key === "dns") {
      lines.push(`  "dns": {`);
      const dnsEntries = Object.entries(value);
      dnsEntries.forEach(([dk, dv], di) => {
        const dComma = di < dnsEntries.length - 1 ? "," : "";
        if (Array.isArray(dv)) {
          lines.push(`    ${JSON.stringify(dk)}: [`);
          dv.forEach((item, ii) => lines.push(`      ${inlineJson(item)}${ii < dv.length - 1 ? "," : ""}`));
          lines.push(`    ]${dComma}`);
        } else {
          lines.push(`    ${JSON.stringify(dk)}: ${inlineJson(dv)}${dComma}`);
        }
      });
      lines.push(`  }${comma}`);
    } else if (key === "experimental") {
      lines.push(`  "experimental": {`);
      const expEntries = Object.entries(value);
      expEntries.forEach(([ek, ev], ei) => {
        const eComma = ei < expEntries.length - 1 ? "," : "";
        if (ev && typeof ev === "object" && !Array.isArray(ev)) {
          lines.push(`    ${JSON.stringify(ek)}: {`);
          const subEntries = Object.entries(ev);
          subEntries.forEach(([sk, sv], si) =>
            lines.push(`      ${JSON.stringify(sk)}: ${inlineJson(sv)}${si < subEntries.length - 1 ? "," : ""}`)
          );
          lines.push(`    }${eComma}`);
        } else {
          lines.push(`    ${JSON.stringify(ek)}: ${inlineJson(ev)}${eComma}`);
        }
      });
      lines.push(`  }${comma}`);
    } else if (Array.isArray(value)) {
      lines.push(`  ${JSON.stringify(key)}: [`);
      value.forEach((item, ii) => lines.push(`    ${inlineJson(item)}${ii < value.length - 1 ? "," : ""}`));
      lines.push(`  ]${comma}`);
    } else {
      lines.push(`  ${JSON.stringify(key)}: ${inlineJson(value)}${comma}`);
    }
  });
  lines.push("}");
  return lines.join("\n") + "\n";
}

// ============================================================================
// Mihomo Generator (clean YAML, no anchors, PNG icons, no emojis)
// ============================================================================
function buildMihomoNodesYaml(nodeList) {
  const blocks = nodeList.map((name, idx) => {
    if (idx % 2 === 0) {
      return `  - name: "${name}"
    type: vless
    server: your-server.example.com
    port: 443
    uuid: YOUR_UUID
    network: tcp
    tls: true
    udp: true
    flow: xtls-rprx-vision
    servername: www.microsoft.com
    client-fingerprint: chrome
    reality-opts:
      public-key: YOUR_PUBLIC_KEY
      short-id: YOUR_SHORT_ID`;
    }
    return `  - name: "${name}"
    type: hysteria2
    server: your-server.example.com
    port: 443
    password: YOUR_PASSWORD
    up: "100 Mbps"
    down: "500 Mbps"
    sni: your-server.example.com`;
  });
  return `proxies:\n${blocks.join("\n")}\n\n`;
}

function generateMihomo(opts) {
  const { platform, ipv6, adblock, nodeList, ghProxy, secret, linuxExcludeCn, localDomainList, directIpList, customRules } =
    opts;
  const isSui = platform === "s-ui";
  const isLinux = platform === "linux";
  const adKey = adblock !== "off" ? `hagezi_${adblock}` : null;
  const adDnsMode = Boolean(adKey && isLinux && linuxExcludeCn);
  const adRouteMode = Boolean(adKey && !adDnsMode);

  const globalIpv6 = ipv6 !== "ipv4-only";
  const dnsIpv6 = ipv6 === "dual-stack";
  const allowLan = isLinux;
  const extCtrl = isLinux ? "0.0.0.0:9090" : "127.0.0.1:9090";
  const tunEnable = isLinux;
  const zashboardUrl = ghUrl(ghProxy, "https://github.com/Zephyruso/zashboard/archive/refs/heads/gh-pages.zip");

  const headerLines = isSui
    ? [
        "# 2s-ui / S-UI Clash/Mihomo 订阅模板（自建节点版，无机场订阅，由 proxy-config-gen 生成）",
        "# 用法：2s-ui → 设置 → Clash 订阅（subClashExt）或 S-UI → 设置 → 订阅 → Clash 模板（Clash Ext），粘贴本文件内容",
        "# 说明：",
        "#  1. 不写 proxies / proxy-providers，节点由面板自动注入到 proxies 中。",
        "#  2. 所有业务策略组使用 include-all: true 自动包含面板注入的全部节点，无需手动写节点名。",
        "#  3. 已去掉 YAML 锚点（&/<<），避免面板解析/重新生成 YAML 时出错。",
        "#  4. 建议在面板中开启 “不添加默认分组”(No Default Group)，避免多出 Proxy/Auto 两个组。",
        "#  5. 本模板为桌面/客户端通用值；Clashoo 路由器使用时会覆盖 allow-lan / ipv6 / tun / controller 等，需配合关闭冲突的 DNS 防泄漏与 Sniffer streaming 选项。",
      ]
    : [
        `# Mihomo ${platform.toUpperCase()} 自建节点配置（由 proxy-config-gen 生成）`,
        "# 说明：将下方 proxies 中的占位节点替换为你的真实自建节点即可直接使用。",
      ];

  const tunExtra = isLinux
    ? [
        "  auto-redirect: true",
        ...(linuxExcludeCn ? ["  route-exclude-address-set: [cn_ip, private_ip]"] : []),
      ]
    : ["  # 跨平台客户端模板不写 Linux 专属的 auto-redirect 与 route-exclude-address-set"];

  const fakeipRange6 = dnsIpv6 ? "\n  fake-ip-range6: fdfe:dcba:9876::1/64" : "";

  const adPolicyLine = adDnsMode
    ? `\n    "rule-set:${adKey}":\n      - "rcode://name_error"`
    : "";

  const adComment = !adKey
    ? "  # 未启用广告拦截"
    : adDnsMode
      ? "  # Linux 启用了 route-exclude-address-set：广告拦截自动切至 DNS 层 rcode://name_error（单层互斥，防国内广告绕过 TUN）"
      : "  # 广告拦截采用路由层可切换策略组（默认 PASS 放行，面板按需切 REJECT），遵循互斥原则，不在 DNS 层写 rcode://name_error";

  const adGroupLine = adRouteMode
    ? `  # ===== 广告拦截（默认 PASS 跳过继续匹配原规则，零误杀零泄露；面板可按需切 REJECT 或任意节点）=====\n  - {name: 广告拦截, type: select, include-all: true, proxies: [PASS, REJECT, 默认代理, 自动选择, 故障转移, DIRECT], icon: "${ICON_QURE}/Advertising.png"}\n`
    : "";

  const adRuleLine = adRouteMode ? `  - RULE-SET,${adKey},广告拦截\n` : "";
  const adProviderLine = adKey
    ? `  ${adKey}: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${ghUrl(ghProxy, `${SELF_ADBLOCK_BASE}/hagezi-${adblock}.mrs`)}"}\n`
    : "";

  const localDomainsProvider = localDomainList.length
    ? `  local_domains:\n    type: inline\n    behavior: domain\n    payload:\n${localDomainList.map((d) => `      - "+.${d}"`).join("\n")}\n`
    : "";
  // 2s-ui preserves YAML map key order when re-marshalling subClashExt, so local_domains can be
  // its own nameserver-policy key placed before fakeipfilter_noncn.
  const cnPolicyRuleSets =
    "cn_domain,private_domain,fakeipfilter_cn,fakeipfilter_cn_regex,steamcn_domain,microsoftcn_domain,applecn_domain";
  const localDomainsPolicy = localDomainList.length
    ? `\n    "rule-set:local_domains":\n      - "https://dns.alidns.com/dns-query#disable-qtype-64=true&disable-qtype-65=true"\n      - "https://doh.pub/dns-query#disable-qtype-64=true&disable-qtype-65=true"`
    : "";
  const localDomainsFakeIp = localDomainList.length ? "    - rule-set:local_domains\n" : "";
  const localDomainsSkip = localDomainList.length ? "\n    - rule-set:local_domains" : "";
  const localDomainsRule = localDomainList.length ? "  - RULE-SET,local_domains,DIRECT\n" : "";
  const directIpsRules = directIpList.length
    ? directIpList
        .map((cidr) => `  - ${cidr.includes(":") ? "IP-CIDR6" : "IP-CIDR"},${cidr},DIRECT,no-resolve\n`)
        .join("")
    : "";
  const beforeQuicRules = customRules.mihomo.beforeQuic.length
    ? customRules.mihomo.beforeQuic.map((r) => `  - ${r}\n`).join("")
    : "";
  const afterPrivateDomainRules = customRules.mihomo.afterPrivateDomain.length
    ? customRules.mihomo.afterPrivateDomain.map((r) => `  - ${r}\n`).join("")
    : "";

  const proxiesSection = isSui ? "" : buildMihomoNodesYaml(nodeList);
  const globalProxies = adRouteMode
    ? "[默认代理, 自动选择, 故障转移, 广告拦截, DIRECT, REJECT]"
    : "[默认代理, 自动选择, 故障转移, DIRECT, REJECT]";

  const groups = [
    ["AI", `${ICON_MOFISH}/ai.png`],
    ["Claude", `${ICON_MOFISH}/ai.png`],
    ["ChatGPT", `${ICON_MOFISH}/ai.png`],
    ["Gemini", `${ICON_MOFISH}/ai.png`],
    ["Grok", `${ICON_MOFISH}/ai.png`],
    ["Perplexity", `${ICON_MOFISH}/ai.png`],
    ["YouTube", `${ICON_MOFISH}/youtube.png`],
    ["Google", `${ICON_MOFISH}/google.png`],
    ["GitHub", `${ICON_MOFISH}/github.png`],
    ["Telegram", `${ICON_MOFISH}/telegram.png`],
    ["TikTok", `${ICON_MOFISH}/douyin.png`],
    ["X", `${ICON_QURE}/X.png`],
    ["Discord", `${ICON_QURE}/Discord.png`],
    ["Netflix", `${ICON_MOFISH}/netflix.png`],
    ["Disney+", `${ICON_MOFISH}/disney.png`],
    ["Spotify", `${ICON_QURE}/Spotify.png`],
    ["Wallet", `${ICON_MOFISH}/wallet.png`],
    ["Steam", `${ICON_MOFISH}/steam.png`],
    ["Microsoft", `${ICON_MOFISH}/microsoft.png`],
    ["OneDrive", `${ICON_MOFISH}/onedrive.png`],
    ["Apple", `${ICON_MOFISH}/apple.png`],
  ];

  const groupLines = groups
    .map(
      ([name, icon]) =>
        `  - {name: ${name}, type: select, include-all: true, proxies: [默认代理, 自动选择, 故障转移, DIRECT, REJECT], icon: "${icon}"}`
    )
    .join("\n");

  const metaBase = ghUrl(ghProxy, "https://github.com/MetaCubeX/meta-rules-dat/raw/refs/heads/meta");

  return `${headerLines.join("\n")}

mixed-port: 17890
allow-lan: ${allowLan}
bind-address: "*"
mode: rule
ipv6: ${globalIpv6}
unified-delay: true
tcp-concurrent: true
log-level: info
find-process-mode: off
keep-alive-idle: 600
keep-alive-interval: 15
profile:
  store-selected: true
  store-fake-ip: true

external-controller: ${extCtrl}
secret: "${secret}"
external-ui: ui
external-ui-name: zashboard
external-ui-url: "${zashboardUrl}"

geox-url:
  mmdb: "https://testingcf.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@release/country.mmdb"
geo-auto-update: true
geo-update-interval: 24

ntp:
  enable: true
  server: ntp.aliyun.com
  write-to-system: false

tun:
  enable: ${tunEnable}
  stack: mips
  dns-hijack: ["any:53", "tcp://any:53"]
  auto-route: true
  auto-detect-interface: true
  strict-route: true
${tunExtra.join("\n")}

sniffer:
  enable: true
  override-destination: true
  force-dns-mapping: true
  parse-pure-ip: true
  sniff:
    HTTP:
      ports: [80, 8080]
    TLS:
      ports: [443, 8443]
    QUIC:
      ports: [443, 8443]
  skip-domain:
    - "Mijia Cloud"
    - "+.push.apple.com"${localDomainsSkip}

dns:
  enable: true
  cache-algorithm: arc
  ipv6: ${dnsIpv6}
  respect-rules: false
  enhanced-mode: fake-ip
  fake-ip-ttl: 1
  fake-ip-range: 198.18.0.1/16${fakeipRange6}
  fake-ip-filter-mode: blacklist
  default-nameserver:
    - https://223.5.5.5/dns-query
    - https://120.53.53.53/dns-query
  proxy-server-nameserver:
    - https://dns.alidns.com/dns-query
    - https://doh.pub/dns-query
  direct-nameserver:
    - https://dns.alidns.com/dns-query
    - https://doh.pub/dns-query
  # fakeipfilter 采用 5B 高性能模式（.mrs 二进制 Trie + 极小正则伴生集），且 cn 必须在 noncn 之前
${adComment}
  nameserver-policy:
    "use-application-dns.net": "rcode://name_error"
    "mask.icloud.com": "rcode://name_error"
    "mask-h2.icloud.com": "rcode://name_error"
    "_dns.resolver.arpa": "rcode://name_error"
    "+.cn":
      - "https://dns.alidns.com/dns-query#disable-qtype-64=true&disable-qtype-65=true"
      - "https://doh.pub/dns-query#disable-qtype-64=true&disable-qtype-65=true"${localDomainsPolicy}
    "rule-set:${cnPolicyRuleSets}":
      - "https://dns.alidns.com/dns-query#disable-qtype-64=true&disable-qtype-65=true"
      - "https://doh.pub/dns-query#disable-qtype-64=true&disable-qtype-65=true"
    "rule-set:fakeipfilter_noncn,fakeipfilter_noncn_regex":
      - "https://8.8.8.8/dns-query#默认代理&disable-qtype-64=true&disable-qtype-65=true"${adPolicyLine}
  nameserver:
    - "https://8.8.8.8/dns-query#默认代理&ecs=223.5.5.0/24&ecs-override=true&disable-qtype-64=true&disable-qtype-65=true"
  fallback:
    - "https://1.1.1.1/dns-query#默认代理&disable-qtype-64=true&disable-qtype-65=true"
  fallback-lazy-query: true
  fallback-filter:
    geoip: true
    geoip-code: CN
    ipcidr:
      - 240.0.0.0/4
      - 0.0.0.0/32
  fake-ip-filter:
    - "use-application-dns.net"
    - "mask.icloud.com"
    - "mask-h2.icloud.com"
    - "_dns.resolver.arpa"
    - "+.cn"
${localDomainsFakeIp}    - rule-set:fakeipfilter_cn
    - rule-set:fakeipfilter_cn_regex
    - rule-set:fakeipfilter_noncn
    - rule-set:fakeipfilter_noncn_regex
    - rule-set:private_domain
    - rule-set:cn_domain
    - rule-set:microsoftcn_domain
    - rule-set:applecn_domain
    - rule-set:steamcn_domain

${proxiesSection}proxy-groups:
  # ===== 基础组 =====
  - {name: 默认代理, type: select, include-all: true, proxies: [自动选择, 故障转移], icon: "${ICON_MOFISH}/select.png"}
  - {name: 自动选择, type: url-test, include-all: true, tolerance: 50, interval: 300, lazy: true, url: "https://www.gstatic.com/generate_204", icon: "${ICON_MOFISH}/auto.png"}
  - {name: 故障转移, type: fallback, include-all: true, interval: 300, lazy: true, url: "https://www.gstatic.com/generate_204", icon: "${ICON_MOFISH}/failover.png"}
${adGroupLine}  # ===== 分流组（默认跟随 默认代理，可单独指定节点、直连或拒绝）=====
${groupLines}
  - {name: 漏网之鱼, type: select, include-all: true, proxies: [默认代理, 自动选择, 故障转移, DIRECT, REJECT], icon: "${ICON_MOFISH}/final.png"}
  - {name: GLOBAL, type: select, include-all: true, proxies: ${globalProxies}, icon: "${ICON_MOFISH}/all.png"}

rules:
  - DST-PORT,853,REJECT
${localDomainsRule}${directIpsRules}${beforeQuicRules}  - AND,((RULE-SET,cn!_domain),(DST-PORT,443),(NETWORK,UDP)),REJECT
  - RULE-SET,private_ip,DIRECT,no-resolve
  - RULE-SET,private_domain,DIRECT
  - RULE-SET,fakeipfilter_cn,DIRECT
  - RULE-SET,fakeipfilter_cn_regex,DIRECT
${afterPrivateDomainRules}${adRuleLine}  - RULE-SET,anthropic_domain,Claude
  - IP-CIDR,160.79.104.0/21,Claude,no-resolve
  - IP-CIDR6,2607:6bc0::/32,Claude,no-resolve
  - RULE-SET,openai_domain,ChatGPT
  - RULE-SET,gemini_domain,Gemini
  - RULE-SET,xai_domain,Grok
  - RULE-SET,perplexity_domain,Perplexity
  - RULE-SET,ai_domain,AI
  - RULE-SET,youtube_domain,YouTube
  - RULE-SET,google_domain,Google
  - RULE-SET,github_domain,GitHub
  - RULE-SET,onedrive_domain,OneDrive
  - RULE-SET,microsoftcn_domain,DIRECT
  - RULE-SET,microsoft_domain,Microsoft
  - RULE-SET,applecn_domain,DIRECT
  - RULE-SET,apple_domain,Apple
  - RULE-SET,telegram_domain,Telegram
  - RULE-SET,tiktok_domain,TikTok
  - RULE-SET,x_domain,X
  - RULE-SET,discord_domain,Discord
  - RULE-SET,netflix_domain,Netflix
  - RULE-SET,disney_domain,Disney+
  - RULE-SET,spotify_domain,Spotify
  - RULE-SET,paypal_domain,Wallet
  - RULE-SET,binance_domain,Wallet
  - RULE-SET,okx_domain,Wallet
  - RULE-SET,usd_domain,Wallet
  - RULE-SET,steamcn_domain,DIRECT
  - RULE-SET,steam_domain,Steam
  - RULE-SET,cn!_domain,默认代理
  - DOMAIN-SUFFIX,cn,DIRECT
  - RULE-SET,cn_domain,DIRECT
  - RULE-SET,google_ip,Google
  - RULE-SET,apple_ip,Apple
  - RULE-SET,telegram_ip,Telegram
  - RULE-SET,netflix_ip,Netflix
  - RULE-SET,cn_ip,DIRECT
  - MATCH,漏网之鱼

rule-providers:
${localDomainsProvider}  fakeipfilter_cn: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${ghUrl(ghProxy, `${SELF_FAKEIP_BASE}/fakeipfilter-cn.mrs`)}"}
  fakeipfilter_cn_regex: {type: http, interval: 21600, proxy: 默认代理, behavior: classical, format: text, url: "${ghUrl(ghProxy, `${SELF_FAKEIP_BASE}/fakeipfilter-cn-regex.list`)}"}
  fakeipfilter_noncn: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${ghUrl(ghProxy, `${SELF_FAKEIP_BASE}/fakeipfilter-noncn.mrs`)}"}
  fakeipfilter_noncn_regex: {type: http, interval: 21600, proxy: 默认代理, behavior: classical, format: text, url: "${ghUrl(ghProxy, `${SELF_FAKEIP_BASE}/fakeipfilter-noncn-regex.list`)}"}
${adProviderLine}  private_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/private.mrs"}
  ai_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/category-ai-!cn.mrs"}
  anthropic_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/anthropic.mrs"}
  openai_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/openai.mrs"}
  gemini_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/google-gemini.mrs"}
  xai_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/xai.mrs"}
  perplexity_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/perplexity.mrs"}
  youtube_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/youtube.mrs"}
  google_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/google.mrs"}
  github_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/github.mrs"}
  onedrive_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/onedrive.mrs"}
  microsoftcn_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/microsoft@cn.mrs"}
  microsoft_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/microsoft.mrs"}
  applecn_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/apple@cn.mrs"}
  apple_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/apple.mrs"}
  telegram_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/telegram.mrs"}
  tiktok_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/tiktok.mrs"}
  x_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/x.mrs"}
  discord_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/discord.mrs"}
  netflix_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/netflix.mrs"}
  disney_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/disney.mrs"}
  spotify_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/spotify.mrs"}
  paypal_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/paypal.mrs"}
  binance_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/binance.mrs"}
  okx_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/okx.mrs"}
  usd_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/category-cryptocurrency.mrs"}
  steamcn_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/steam@cn.mrs"}
  steam_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/steam.mrs"}
  cn!_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/geolocation-!cn.mrs"}
  cn_domain: {type: http, interval: 21600, proxy: 默认代理, behavior: domain, format: mrs, url: "${metaBase}/geo/geosite/cn.mrs"}
  google_ip: {type: http, interval: 21600, proxy: 默认代理, behavior: ipcidr, format: mrs, url: "${metaBase}/geo/geoip/google.mrs"}
  apple_ip: {type: http, interval: 21600, proxy: 默认代理, behavior: ipcidr, format: mrs, url: "${metaBase}/geo-lite/geoip/apple.mrs"}
  telegram_ip: {type: http, interval: 21600, proxy: 默认代理, behavior: ipcidr, format: mrs, url: "${metaBase}/geo/geoip/telegram.mrs"}
  netflix_ip: {type: http, interval: 21600, proxy: 默认代理, behavior: ipcidr, format: mrs, url: "${metaBase}/geo/geoip/netflix.mrs"}
  cn_ip: {type: http, interval: 21600, proxy: 默认代理, behavior: ipcidr, format: mrs, url: "${metaBase}/geo/geoip/cn.mrs"}
  private_ip: {type: http, interval: 21600, proxy: 默认代理, behavior: ipcidr, format: mrs, url: "${metaBase}/geo/geoip/private.mrs"}
`;
}

// ============================================================================
// Main
// ============================================================================
const opts = parseArgs(process.argv.slice(2));
const output = opts.core === "sing-box" ? generateSingBox(opts) : generateMihomo(opts);

if (opts.out) {
  const outPath = path.resolve(opts.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, output, "utf8");
  console.log(
    `Generated ${opts.core}/${opts.platform} (ipv6=${opts.ipv6}, adblock=${opts.adblock}) -> ${outPath}`
  );
} else {
  process.stdout.write(output);
}
