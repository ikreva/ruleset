#!/usr/bin/env node
/**
 * Zero-dependency validator for sing-box 1.14+ (.json), 2s-ui JSON templates, and Mihomo (.yaml/.yml) templates.
 */
import fs from "node:fs";
import path from "node:path";

function is2SUI(cfg) {
  return !Array.isArray(cfg.outbounds) && !cfg.route && Array.isArray(cfg.outbound_groups) && Array.isArray(cfg.rules);
}

function isAdblockTag(tag) {
  return typeof tag === "string" && /^hagezi[-_]/.test(tag);
}

function ruleSetHasAdblock(ruleSet) {
  if (Array.isArray(ruleSet)) return ruleSet.some(isAdblockTag);
  return isAdblockTag(ruleSet);
}

function commonSingBoxChecks(cfg, errors, opts = {}) {
  const { groupTags, outboundTags, dnsTags, httpTags, inboundTags, rsTags, ruleSets, dnsRules, routeRules } = opts;

  for (const ib of cfg.inbounds || []) {
    if (ib.type === "tun" && "stack" in ib) {
      errors.push(`tun inbound "${ib.tag}" uses deprecated "stack" field (removed in 1.15)`);
    }
  }

  for (const rs of ruleSets || []) {
    if ((rs.type === "inline" || !rs.type) && !Array.isArray(rs.rules)) {
      errors.push(`inline rule_set "${rs.tag}" missing rules array`);
    }
    if (rs.type === "inline" && Array.isArray(rs.tag)) {
      errors.push(`inline rule_set "${rs.tag}" does not support multiple tags`);
    }
    if (rs.type === "remote") {
      if (!rs.url) {
        errors.push(`remote rule_set "${rs.tag}" missing url`);
      }
      if (Array.isArray(rs.tag) && rs.type === "remote" && !String(rs.url || "").includes("{tag}")) {
        errors.push(`remote rule_set with multiple tags must include {tag} placeholder in url`);
      }
      if (rs.url) {
        const tags = Array.isArray(rs.tag) ? rs.tag : [rs.tag];
        const geosite = tags.filter((t) => String(t).startsWith("geosite-"));
        const geoip = tags.filter((t) => String(t).startsWith("geoip-"));
        if (geosite.length && geoip.length) {
          errors.push(`remote rule_set mixes geosite-* and geoip-* tags in one entry: ${tags.join(",")}`);
        }
        if (geosite.length && !/MetaCubeX\/meta-rules-dat\/sing\/geo\/geosite\//.test(rs.url)) {
          errors.push(`geosite rule_set must use MetaCubeX/meta-rules-dat sing geosite source: ${geosite.join(",")}`);
        }
        if (geoip.length && !/MetaCubeX\/meta-rules-dat\/sing\/(geo|geo-lite)\/geoip\//.test(rs.url)) {
          errors.push(`geoip rule_set must use MetaCubeX/meta-rules-dat sing geoip source: ${geoip.join(",")}`);
        }
      }
    }
  }

  for (const s of dnsTags ? cfg.dns?.servers || [] : []) {
    if (s.detour && !outboundTags.has(s.detour)) {
      errors.push(`dns server "${s.tag}" references missing detour "${s.detour}"`);
    }
  }
  for (const h of cfg.http_clients || []) {
    if (h.detour && !outboundTags.has(h.detour)) {
      errors.push(`http_client "${h.tag}" references missing detour "${h.detour}"`);
    }
  }
  if (cfg.default_http_client && !httpTags.has(cfg.default_http_client)) {
    errors.push(`default_http_client missing "${cfg.default_http_client}"`);
  }
  if (cfg.route?.default_http_client && !httpTags.has(cfg.route.default_http_client)) {
    errors.push(`route.default_http_client missing "${cfg.route.default_http_client}"`);
  }
  if (cfg.route?.final && !outboundTags.has(cfg.route.final)) {
    errors.push(`route.final missing "${cfg.route.final}"`);
  }
  if (cfg.final && !opts.is2sui && !outboundTags.has(cfg.final)) {
    errors.push(`final missing "${cfg.final}"`);
  }
  if (cfg.final && opts.is2sui && !outboundTags.has(cfg.final)) {
    errors.push(`final missing "${cfg.final}"`);
  }

  function checkRuleList(rules, kind) {
    for (const r of rules || []) {
      if (kind === "dns.rules" && "strategy" in r) {
        errors.push(`dns.rules uses deprecated rule-level "strategy" field`);
      }
      if (r.server && !dnsTags.has(r.server)) errors.push(`${kind} references missing dns server "${r.server}"`);
      if (r.outbound && !outboundTags.has(r.outbound))
        errors.push(`${kind} references missing outbound "${r.outbound}"`);
      if (r.inbound && !inboundTags.has(r.inbound)) errors.push(`${kind} references missing inbound "${r.inbound}"`);
      if (r.preferred_by) {
        for (const p of r.preferred_by) {
          if (!outboundTags.has(p)) errors.push(`${kind} preferred_by missing outbound "${p}"`);
        }
      }
      if (r.rule_set) {
        for (const rs of Array.isArray(r.rule_set) ? r.rule_set : [r.rule_set]) {
          if (!rsTags.has(rs)) errors.push(`${kind} references missing rule_set "${rs}"`);
        }
      }
      if (r.rules) checkRuleList(r.rules, kind);
    }
  }
  checkRuleList(dnsRules, "dns.rules");
  checkRuleList(routeRules, "route.rules");

  const hasHttpsSvcbReject = (dnsRules || []).some(
    (r) =>
      r.action === "reject" &&
      Array.isArray(r.query_type) &&
      r.query_type.includes("HTTPS") &&
      r.query_type.includes("SVCB")
  );
  if (!hasHttpsSvcbReject) errors.push("dns.rules missing HTTPS/SVCB reject rule");

  const hasCanaryNxdomain = (dnsRules || []).some((r) => {
    if (r.action !== "predefined" || r.rcode !== "NXDOMAIN") return false;
    const domains = Array.isArray(r.domain) ? r.domain : r.domain ? [r.domain] : [];
    return domains.includes("use-application-dns.net") && domains.includes("mask.icloud.com");
  });
  if (!hasCanaryNxdomain) {
    errors.push("dns.rules missing DoH canary NXDOMAIN (use-application-dns.net / mask.icloud.com / DDR)");
  }

  const idxCnFilter = (dnsRules || []).findIndex((r) => JSON.stringify(r.rule_set || "").includes("fakeipfilter-cn"));
  const idxNotCnFilter = (dnsRules || []).findIndex(
    (r) => r.rule_set === "fakeipfilter-noncn" && r.server === "google"
  );
  const idxAd = (dnsRules || []).findIndex((r) => ruleSetHasAdblock(r.rule_set));
  const idxGeoCn = (dnsRules || []).findIndex((r) => JSON.stringify(r.rule_set || "").includes("geosite-cn"));

  if (idxCnFilter === -1 || idxNotCnFilter === -1) {
    errors.push("dns.rules missing fakeipfilter-cn or fakeipfilter-noncn");
  } else if (!(idxCnFilter < idxNotCnFilter)) {
    errors.push(
      `dns.rules order error: fakeipfilter-cn (${idxCnFilter}) must precede fakeipfilter-noncn (${idxNotCnFilter})`
    );
  }
  if (idxAd !== -1) {
    if (!(idxNotCnFilter < idxAd && idxAd < idxGeoCn)) {
      errors.push(`dns.rules adblock order error: noncn=${idxNotCnFilter}, ad=${idxAd}, cn=${idxGeoCn}`);
    }
  }

  const findRuleSetIdx = (tag) => (routeRules || []).findIndex((r) => r.rule_set === tag);
  const idxRouteFakeipCn = (routeRules || []).findIndex(
    (r) => r.rule_set === "fakeipfilter-cn" && r.outbound === "🎯 直接连接"
  );
  const idxRouteMs = findRuleSetIdx("geosite-microsoft");
  const idxRouteApple = findRuleSetIdx("geosite-apple");
  if (idxRouteFakeipCn === -1) {
    errors.push('route.rules missing { rule_set: "fakeipfilter-cn", outbound: "🎯 直接连接" } (Windows NCSI / domestic fakeipfilter alignment)');
  } else {
    if (idxRouteMs !== -1 && idxRouteFakeipCn > idxRouteMs) {
      errors.push(`route.rules order error: "fakeipfilter-cn" (${idxRouteFakeipCn}) must precede "geosite-microsoft" (${idxRouteMs})`);
    }
    if (idxRouteApple !== -1 && idxRouteFakeipCn > idxRouteApple) {
      errors.push(`route.rules order error: "fakeipfilter-cn" (${idxRouteFakeipCn}) must precede "geosite-apple" (${idxRouteApple})`);
    }
  }

  const ntpToClaude = (routeRules || []).some(
    (r) => r.rule_set === "geosite-category-ntp" && typeof r.outbound === "string" && /claude/i.test(r.outbound)
  );
  if (ntpToClaude) {
    errors.push('route.rules must NOT route "geosite-category-ntp" to Claude');
  }

  const orderPairs = [
    ["geosite-anthropic", "geosite-category-ai-!cn"],
    ["geosite-category-ai-!cn", "geosite-x"],
    ["geosite-microsoft@cn", "geosite-microsoft"],
    ["geosite-apple@cn", "geosite-apple"],
    ["geosite-steam@cn", "geosite-steam"],
  ];
  for (const [before, after] of orderPairs) {
    const i1 = findRuleSetIdx(before);
    const i2 = findRuleSetIdx(after);
    if (i1 !== -1 && i2 !== -1 && i1 > i2) {
      errors.push(`route.rules order error: "${before}" (${i1}) must precede "${after}" (${i2})`);
    }
  }

  return { idxAd, routeRules };
}

function validateSingBox(filePath, raw) {
  const errors = [];
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch (e) {
    return [`Invalid JSON: ${e.message}`];
  }

  if (is2SUI(cfg)) return validateSingBox2SUI(cfg, raw);

  const outbounds = cfg.outbounds || [];
  const dnsServers = cfg.dns?.servers || [];
  const httpClients = cfg.http_clients || [];
  const inbounds = cfg.inbounds || [];
  const ruleSets = cfg.route?.rule_set || [];

  const outboundTags = new Set(outbounds.map((o) => o.tag));
  const dnsTags = new Set(dnsServers.map((s) => s.tag));
  const httpTags = new Set(httpClients.map((h) => h.tag));
  const inboundTags = new Set(inbounds.map((i) => i.tag));
  const rsTags = new Set();
  for (const rs of ruleSets) {
    for (const t of Array.isArray(rs.tag) ? rs.tag : [rs.tag]) rsTags.add(t);
  }

  const clashUiUrl = cfg.experimental?.clash_api?.external_ui_download_url || "";
  if (/zashboard/i.test(clashUiUrl)) {
    errors.push(`clash_api.external_ui_download_url uses Zashboard (dropped sing-box support); use Yacd-meta`);
  }
  for (const ob of outbounds) {
    if (ob.type === "dns") errors.push(`outbound "${ob.tag}" uses removed legacy "dns" outbound type`);
    if (ob.outbounds) {
      for (const ref of ob.outbounds) {
        if (ref === ob.tag) errors.push(`outbound "${ob.tag}" references itself`);
        if (!outboundTags.has(ref)) errors.push(`outbound "${ob.tag}" references missing outbound "${ref}"`);
      }
      if (ob.type === "selector" && ob.tag !== "🚀 默认代理") {
        if (!ob.outbounds.includes("🎯 直接连接")) errors.push(`selector "${ob.tag}" missing "🎯 直接连接"`);
        if (!ob.outbounds.includes("🚫 禁止连接")) errors.push(`selector "${ob.tag}" missing "🚫 禁止连接"`);
      }
    }
    if (ob.domain_resolver && !dnsTags.has(ob.domain_resolver)) {
      errors.push(`outbound "${ob.tag}" references missing domain_resolver "${ob.domain_resolver}"`);
    }
  }

  commonSingBoxChecks(cfg, errors, {
    outboundTags,
    dnsTags,
    httpTags,
    inboundTags,
    rsTags,
    ruleSets,
    dnsRules: cfg.dns?.rules || [],
    routeRules: cfg.route?.rules || [],
  });

  return errors;
}

function validateSingBox2SUI(cfg, raw) {
  const errors = [];
  const rawLines = raw.split(/\r?\n/);
  if (rawLines.some((l) => /^\s{4,}\{\s*$/.test(l))) {
    errors.push(
      "2s-ui template formatting must keep array-item objects on one line (compact user format; do not fully expand JSON)"
    );
  }

  const dnsServers = cfg.dns?.servers || [];
  const httpClients = cfg.http_clients || [];
  const inbounds = cfg.inbounds || [];
  const ruleSets = cfg.rule_set || [];
  const dnsTags = new Set(dnsServers.map((s) => s.tag));
  const httpTags = new Set(httpClients.map((h) => h.tag));
  const inboundTags = new Set(inbounds.map((i) => i.tag));
  const rsTags = new Set();
  for (const rs of ruleSets) {
    for (const t of Array.isArray(rs.tag) ? rs.tag : [rs.tag]) rsTags.add(t);
  }

  // Top-level sing-box 1.14 blocks forwarded by 2s-ui: services / ntp / certificate.
  const services = Array.isArray(cfg.services) ? cfg.services : [];
  const apiSvc = services.find((s) => s && s.type === "api");
  if (!apiSvc) {
    errors.push("2s-ui template missing top-level services api (official sing-box-dashboard)");
  } else {
    if (!apiSvc.listen || !apiSvc.listen_port) {
      errors.push("2s-ui services api needs listen (host only) + listen_port, not listen: host:port");
    }
    if (!apiSvc.dashboard || apiSvc.dashboard.enabled !== true) {
      errors.push("2s-ui services api missing enabled dashboard (official sing-box-dashboard)");
    } else {
      if (apiSvc.dashboard.http_client && !httpTags.has(apiSvc.dashboard.http_client)) {
        errors.push(`2s-ui services api dashboard references missing http_client "${apiSvc.dashboard.http_client}"`);
      }
      if (/zashboard/i.test(apiSvc.dashboard.download_url || "")) {
        errors.push("2s-ui services api dashboard uses Zashboard (dropped sing-box support); use sing-box-dashboard");
      }
      if (!/sing-box-dashboard/i.test(apiSvc.dashboard.download_url || "")) {
        errors.push("2s-ui services api dashboard must use official SagerNet/sing-box-dashboard");
      }
    }
  }
  // experimental.clash_api uses Yacd-meta (Clash API dashboard), separate from the services API official dashboard.
  const clashApi = cfg.experimental?.clash_api;
  if (!clashApi || !clashApi.external_controller || !clashApi.external_ui) {
    errors.push(
      "2s-ui template missing experimental.clash_api (Yacd-meta dashboard on 9095; 2s-ui forwards experimental)"
    );
  } else {
    if (!/yacd-meta/i.test(clashApi.external_ui_download_url || "")) {
      errors.push(
        "2s-ui experimental.clash_api.external_ui_download_url must use Yacd-meta (not Zashboard; sing-box dropped Zashboard support)"
      );
    }
    if (!clashApi.external_ui_download_detour) {
      errors.push('2s-ui experimental.clash_api should set external_ui_download_detour "🚀 默认代理"');
    }
    if (apiSvc && apiSvc.dashboard && apiSvc.dashboard.path && apiSvc.dashboard.path === clashApi.external_ui) {
      errors.push("2s-ui services dashboard.path must differ from experimental.clash_api.external_ui (UI dir collision)");
    }
    if (apiSvc && apiSvc.listen_port && String(apiSvc.listen_port) === String(clashApi.external_controller).split(":").pop()) {
      errors.push("2s-ui services api listen_port must differ from experimental.clash_api port");
    }
  }
  if (!cfg.ntp || cfg.ntp.enabled !== true) {
    errors.push("2s-ui template missing enabled top-level ntp block");
  }
  if (!cfg.certificate || !cfg.certificate.store) {
    errors.push("2s-ui template missing top-level certificate.store (e.g. chrome)");
  }
  const cacheFile = cfg.experimental?.cache_file;
  if (!cacheFile) {
    errors.push("2s-ui template missing experimental.cache_file");
  } else if (cacheFile.store_fakeip !== true || cacheFile.store_dns !== true) {
    errors.push("2s-ui experimental.cache_file should enable both store_fakeip and store_dns");
  }

  const tunIn = (cfg.inbounds || []).find((ib) => ib.type === "tun");
  if (!tunIn || tunIn.strict_route !== true) {
    errors.push("2s-ui template tun-in should set strict_route: true");
  }
  const groups = cfg.outbound_groups || [];
  const groupTags = new Set(groups.map((g) => g.tag));
  // subJsonNoDefGrp-compatible: only `direct` is always injected; the template must not rely on proxy/auto.
  const builtinMembers = new Set(["direct", "block"]);
  const reservedForGroup = new Set(["proxy", "auto", "direct", "all"]);
  const outboundTags = new Set([...groupTags, "direct"]);

  if (groupTags.size !== groups.length) errors.push("outbound_groups contains duplicate tags");
  const directGroup = groups.find((g) => g.tag === "🎯 直接连接");
  if (!directGroup) errors.push('2s-ui template missing "🎯 直接连接" group');
  else if (directGroup.type !== "direct") {
    errors.push(`2s-ui "🎯 直接连接" must use native type "direct", got "${directGroup.type}"`);
  }
  const blockGroup = groups.find((g) => g.tag === "🚫 禁止连接");
  if (!blockGroup) errors.push('2s-ui template missing "🚫 禁止连接" group');
  else if (blockGroup.type !== "block") {
    errors.push(`2s-ui "🚫 禁止连接" must use native type "block", got "${blockGroup.type}"`);
  }

  const adGroup = groups.find((g) => g.tag === "🛡️ 广告拦截");
  if (adGroup) {
    const members = Array.isArray(adGroup.outbounds) ? adGroup.outbounds : [];
    const effectiveDefault = adGroup.default || members[0];
    if (effectiveDefault === "🎯 直接连接") {
      errors.push('2s-ui "🛡️ 广告拦截" must NOT default to "🎯 直接连接" (causes AliDNS leak); must default to "🚫 禁止连接"');
    } else if (effectiveDefault !== "🚫 禁止连接") {
      errors.push(`2s-ui "🛡️ 广告拦截" must default to "🚫 禁止连接" (got "${effectiveDefault || ""}")`);
    }
    for (const req of ["🚫 禁止连接", "🚀 默认代理", "🎯 直接连接", "all"]) {
      if (!members.includes(req)) {
        errors.push(`2s-ui "🛡️ 广告拦截" missing required outbound "${req}"`);
      }
    }
  }

  const membersMap = new Map();
  for (const g of groups) {
    if (!g.tag || typeof g.tag !== "string") errors.push("outbound group missing tag");
    if (reservedForGroup.has(g.tag)) errors.push(`outbound_groups: tag "${g.tag}" is reserved by 2s-ui`);
    if (g.type === "direct") {
      for (const bad of ["detour", "override_address", "override_port", "proxy_protocol"]) {
        if (bad in g) errors.push(`outbound_groups direct "${g.tag}" must not set "${bad}" (rejected by sing-box 1.14)`);
      }
      if ("outbounds" in g || "filter" in g) {
        errors.push(`outbound_groups direct "${g.tag}" must not set outbounds/filter`);
      }
      if (g.domain_resolver !== undefined) {
        const dr = g.domain_resolver;
        if (typeof dr !== "string" && (typeof dr !== "object" || dr === null || Array.isArray(dr))) {
          errors.push(`outbound_groups direct "${g.tag}" domain_resolver must be a dns server tag or object`);
        } else {
          const server = typeof dr === "string" ? dr : dr.server;
          if (!server || !dnsTags.has(server)) {
            errors.push(`outbound_groups direct "${g.tag}" domain_resolver references missing dns server "${server || ""}"`);
          }
        }
      }
      membersMap.set(g.tag, []);
      continue;
    }
    if (g.type === "block") {
      if ("outbounds" in g || "filter" in g) {
        errors.push(`outbound_groups block "${g.tag}" must not set outbounds/filter`);
      }
      const extra = Object.keys(g).filter((k) => k !== "type" && k !== "tag");
      if (extra.length) errors.push(`outbound_groups block "${g.tag}" has unsupported fields: ${extra.join(",")}`);
      membersMap.set(g.tag, []);
      continue;
    }
    if (g.type !== "selector" && g.type !== "urltest") {
      errors.push(`outbound group "${g.tag}" has invalid type "${g.type}"`);
    }
    const members = Array.isArray(g.outbounds) ? g.outbounds : [];
    if (!members.length && !g.filter) {
      errors.push(`outbound group "${g.tag}" needs outbounds, a filter, or both`);
    }
    for (const m of members) {
      if (m === "proxy" || m === "auto") {
        errors.push(`outbound group "${g.tag}" references built-in "${m}"; template must work with subJsonNoDefGrp enabled`);
      } else if (!groupTags.has(m) && !builtinMembers.has(m) && m.toLowerCase() !== "all") {
        errors.push(`outbound group "${g.tag}" references missing member "${m}"`);
      }
    }
    if (g.default && !members.includes(g.default) && !members.some((m) => m.toLowerCase() === "all") && !g.filter) {
      errors.push(`outbound group "${g.tag}" default "${g.default}" is not a member`);
    }
    membersMap.set(g.tag, members);
  }

  // Detect group cycles.
  const visiting = new Set();
  const done = new Set();
  const visit = (tag) => {
    if (visiting.has(tag)) {
      errors.push(`outbound group "${tag}" contains itself`);
      return;
    }
    if (done.has(tag) || !membersMap.has(tag)) return;
    visiting.add(tag);
    for (const m of membersMap.get(tag) || []) {
      if (membersMap.has(m)) visit(m);
    }
    visiting.delete(tag);
    done.add(tag);
  };
  for (const tag of groupTags) visit(tag);

  const routeRules = cfg.rules || [];
  const refs = [];
  for (const g of groups) {
    for (const m of Array.isArray(g.outbounds) ? g.outbounds : []) refs.push({ where: `group "${g.tag}"`, ref: m });
  }
  const collectRuleRefs = (rules, kind) => {
    for (const r of rules || []) {
      if (typeof r.outbound === "string") refs.push({ where: kind, ref: r.outbound });
      if (r.rules) collectRuleRefs(r.rules, kind);
    }
  };
  collectRuleRefs(routeRules, "rules");
  if (typeof cfg.final === "string") refs.push({ where: "final", ref: cfg.final });
  for (const { where, ref } of refs) {
    if (ref === "proxy" || ref === "auto") {
      errors.push(`${where} references built-in "${ref}"; template must work with subJsonNoDefGrp enabled`);
      outboundTags.add(ref);
    }
    if (ref === "block") outboundTags.add("block");
  }
  if (clashApi?.external_ui_download_detour && !outboundTags.has(clashApi.external_ui_download_detour)) {
    errors.push(
      `2s-ui experimental.clash_api.external_ui_download_detour references missing outbound "${clashApi.external_ui_download_detour}"`
    );
  }

  if (cfg.default_http_client && !httpTags.has(cfg.default_http_client)) {
    errors.push(`default_http_client missing "${cfg.default_http_client}"`);
  }
  if (cfg.final && !outboundTags.has(cfg.final)) errors.push(`final missing "${cfg.final}"`);

  commonSingBoxChecks(cfg, errors, {
    outboundTags,
    dnsTags,
    httpTags,
    inboundTags,
    rsTags,
    ruleSets,
    dnsRules: cfg.dns?.rules || [],
    routeRules,
    is2sui: true,
  });

  // 2s-ui route adblock is a route-layer selector; cannot also hard-reject in DNS.
  const hasDnsAdblock = (cfg.dns?.rules || []).some(
    (r) => ruleSetHasAdblock(r.rule_set) && r.action === "predefined" && r.rcode === "NXDOMAIN"
  );
  const hasRouteAdblock = routeRules.some((r) => ruleSetHasAdblock(r.rule_set));
  if (hasDnsAdblock && hasRouteAdblock) {
    errors.push("2s-ui adblock mutual-exclusion violation: DNS NXDOMAIN and route selector both active");
  }

  return errors;
}

function validateMihomo(filePath, raw) {
  const errors = [];
  const lines = raw.split(/\r?\n/);
  const codeLines = lines.filter((l) => !/^\s*#/.test(l) && l.trim() !== "");

  // No emojis in non-comment lines (Mihomo uses PNG icons)
  const emojiRe = /[\p{Extended_Pictographic}]/u;
  for (const l of codeLines) {
    if (emojiRe.test(l)) errors.push(`Mihomo config contains emoji in non-comment line: ${l.trim()}`);
  }
  // No YAML anchors (S-UI compatibility)
  if (codeLines.some((l) => /(?:^|\s)&[A-Za-z0-9_-]+|<<:/.test(l))) {
    errors.push("Mihomo config contains YAML anchors (& / <<:), unsafe for S-UI");
  }

  // Main nameserver must keep 8.8.8.8 + ECS; 1.1.1.1 is allowed only as independent fallback.
  const nsBlock = raw.match(/\n  nameserver:\n([\s\S]*?)\n  [a-z-]+:/);
  const fbBlock = raw.match(/\n  fallback:\n([\s\S]*?)\n  [a-z-]+:/);
  if (nsBlock && nsBlock[1].includes("1.1.1.1")) {
    errors.push("Mihomo nameserver must not use 1.1.1.1 (breaks ECS domestic detection)");
  }
  if (!nsBlock || !nsBlock[1].includes("8.8.8.8") || !nsBlock[1].includes("ecs=")) {
    errors.push("Mihomo nameserver must keep 8.8.8.8#默认代理 with ECS");
  }
  if (!fbBlock || !fbBlock[1].includes("1.1.1.1")) {
    errors.push("Mihomo fallback should use independent 1.1.1.1#默认代理");
  }
  if (!/^\s*fallback-lazy-query:\s*true/m.test(raw)) {
    errors.push("Mihomo fallback-lazy-query should be true");
  }
  if (!/override-destination:\s*true/.test(raw)) {
    errors.push("Mihomo sniffer.override-destination should be true");
  }
  if (!/force-dns-mapping:\s*true/.test(raw)) {
    errors.push("Mihomo sniffer.force-dns-mapping should be true");
  }
  if (!/use-application-dns\.net["']?\s*:\s*["']?rcode:\/\/name_error/.test(raw)) {
    errors.push("Mihomo nameserver-policy missing DoH canary rcode://name_error");
  }

  const groups = new Set();
  const groupRefs = [];
  const providers = new Set();
  let adGroupInfo = null;
  let section = "";

  for (const l of lines) {
    if (/^[a-z-]+:/.test(l)) section = l.split(":")[0];
    if (section === "proxy-groups") {
      const nm = l.match(/name:\s*([^,}]+)/);
      if (nm) {
        const gName = nm[1].trim();
        groups.add(gName);
        if (gName === "广告拦截") {
          const pm = l.match(/proxies:\s*\[([^\]]+)\]/);
          adGroupInfo = {
            proxies: pm ? pm[1].split(",").map((s) => s.trim()).filter(Boolean) : [],
            includeAll: /include-all:\s*true\b/.test(l),
          };
        }
      }
      const pm = l.match(/proxies:\s*\[([^\]]+)\]/);
      if (pm) groupRefs.push(...pm[1].split(",").map((s) => s.trim()));
    }
    if (section === "rule-providers") {
      const km = l.match(/^\s{2}([A-Za-z0-9_!-]+):/);
      if (km) providers.add(km[1]);
      const pm = l.match(/proxy:\s*([^,}]+)/);
      if (pm && !["DIRECT", "REJECT"].includes(pm[1].trim()) && !groups.has(pm[1].trim())) {
        errors.push(`rule-provider bad proxy: ${pm[1].trim()}`);
      }
    }
  }

  if (adGroupInfo) {
    if (adGroupInfo.proxies[0] !== "PASS") {
      errors.push(`Mihomo "广告拦截" default (first proxy) must be PASS (got "${adGroupInfo.proxies[0] || ""}")`);
    }
    if (!adGroupInfo.proxies.includes("REJECT")) {
      errors.push('Mihomo "广告拦截" must include REJECT');
    }
    if (!adGroupInfo.includeAll && !(adGroupInfo.proxies.includes("默认代理") && adGroupInfo.proxies.includes("DIRECT"))) {
      errors.push('Mihomo "广告拦截" must set include-all: true (or include full outbounds)');
    }
  }

  const builtins = new Set(["DIRECT", "REJECT", "PASS", "COMPATIBLE"]);
  for (const r of groupRefs) {
    if (!groups.has(r) && !builtins.has(r)) errors.push(`proxy-groups references missing group "${r}"`);
  }

  let hasRouteAdblock = false;
  let hasFakeipCnDirect = false;
  let hasFakeipCnRegexDirect = false;
  let hasNtpToClaude = false;
  const ruleOrder = [];
  const noResolveForbidden = new Set(["google_ip", "apple_ip", "telegram_ip", "netflix_ip", "cn_ip"]);
  for (const l of lines) {
    const rm = l.match(/^\s*-\s*RULE-SET,([^,]+),([^,\s]+)(,no-resolve)?/);
    if (rm) {
      if (!providers.has(rm[1])) errors.push(`rules references missing rule-provider "${rm[1]}"`);
      if (!groups.has(rm[2]) && !builtins.has(rm[2])) errors.push(`rules references missing group "${rm[2]}"`);
      if (isAdblockTag(rm[1])) hasRouteAdblock = true;
      if (rm[1] === "fakeipfilter_cn" && rm[2] === "DIRECT") hasFakeipCnDirect = true;
      if (rm[1] === "fakeipfilter_cn_regex" && rm[2] === "DIRECT") hasFakeipCnRegexDirect = true;
      if (rm[1] === "ntp_domain" && /claude/i.test(rm[2])) hasNtpToClaude = true;
      if (rm[1] === "private_ip" && !rm[3]) errors.push(`rules: private_ip must include no-resolve`);
      if (noResolveForbidden.has(rm[1]) && rm[3]) {
        errors.push(`rules: "${rm[1]}" must NOT use no-resolve (breaks proxy-DNS IP resolution)`);
      }
      ruleOrder.push(rm[1]);
    }
    const mm = l.match(/^\s*-\s*MATCH,([^\s]+)/);
    if (mm && !groups.has(mm[1]) && !builtins.has(mm[1])) errors.push(`MATCH references missing group "${mm[1]}"`);
    if (l.includes("AND,")) {
      for (const m of l.matchAll(/RULE-SET,([^),]+)/g)) {
        if (!providers.has(m[1])) errors.push(`AND rule references missing provider "${m[1]}"`);
      }
    }
  }

  if (!hasFakeipCnDirect) {
    errors.push("rules missing RULE-SET,fakeipfilter_cn,DIRECT (Windows NCSI / domestic fakeipfilter alignment)");
  }
  if (!hasFakeipCnRegexDirect) {
    errors.push("rules missing RULE-SET,fakeipfilter_cn_regex,DIRECT (Windows NCSI / domestic fakeipfilter alignment)");
  }
  if (hasNtpToClaude) {
    errors.push("rules must NOT route ntp_domain to Claude");
  }

  // Rule ordering invariants: fakeipfilter_cn(+regex) < microsoft/apple, AI < X, @cn < parent
  for (const [before, after] of [
    ["fakeipfilter_cn", "microsoft_domain"],
    ["fakeipfilter_cn", "apple_domain"],
    ["fakeipfilter_cn_regex", "microsoft_domain"],
    ["fakeipfilter_cn_regex", "apple_domain"],
    ["ai_domain", "x_domain"],
    ["microsoftcn_domain", "microsoft_domain"],
    ["applecn_domain", "apple_domain"],
    ["steamcn_domain", "steam_domain"],
  ]) {
    const i1 = ruleOrder.indexOf(before);
    const i2 = ruleOrder.indexOf(after);
    if (i1 !== -1 && i2 !== -1 && i1 > i2) {
      errors.push(`rules order error: "${before}" must precede "${after}"`);
    }
  }

  // Verify HTTPS/SVCB blocking (disable-qtype-64/65) and DoT 853 blocking
  if (!raw.includes("disable-qtype-64=true") || !raw.includes("disable-qtype-65=true")) {
    errors.push("dns upstreams missing disable-qtype-64=true / disable-qtype-65=true (HTTPS/SVCB leak risk)");
  }
  if (!codeLines.some((l) => /^\s*-\s*DST-PORT,853,REJECT\b/.test(l))) {
    errors.push("rules missing DST-PORT,853,REJECT (DoT bypass / DNS leak risk)");
  }

  const hasDnsAdblock = /"rule-set:hagezi[^"]*":\s*\n\s*-\s*"rcode:\/\//.test(raw);
  for (const l of codeLines) {
    const rsm = l.match(/rule-set:([A-Za-z0-9_!,-]+)/);
    if (rsm) {
      for (const p of rsm[1].split(",")) {
        if (!providers.has(p)) errors.push(`dns references missing rule-provider "${p}"`);
      }
    }
    const gm = l.match(/#([^&"]+)/);
    if (gm && l.includes("dns-query") && !gm[1].includes("=")) {
      if (!groups.has(gm[1])) errors.push(`dns upstream references missing group "${gm[1]}"`);
    }
  }

  // Mutual exclusion for adblock: canary rcode does not count as DNS adblock.
  if (hasDnsAdblock && hasRouteAdblock) {
    errors.push("Adblock mutual-exclusion violation: both DNS rcode:// and route-layer adblock rule are active");
  }

  // 5B fakeipfilter pairing & declared nameserver-policy order check
  // (2s-ui preserves YAML map key order, so declaration order is authoritative)
  const req5b = ["fakeipfilter_cn", "fakeipfilter_cn_regex", "fakeipfilter_noncn", "fakeipfilter_noncn_regex"];
  for (const k of req5b) {
    if (!providers.has(k)) errors.push(`missing 5B fakeipfilter provider "${k}"`);
    const count = raw.split(k).length - 1;
    if (count < 3) errors.push(`5B provider "${k}" referenced ${count} times (expected >=3)`);
  }

  const policyKeys = [];
  let inPolicy = false;
  let policyBaseIndent = -1;
  let policyKeyIndent = -1;
  for (const l of lines) {
    if (!inPolicy) {
      const m = l.match(/^(\s*)nameserver-policy:\s*(?:#.*)?$/);
      if (m) {
        inPolicy = true;
        policyBaseIndent = m[1].length;
      }
      continue;
    }
    if (/^\s*(?:#.*)?$/.test(l)) continue;
    const indent = l.match(/^(\s*)/)[1].length;
    if (indent <= policyBaseIndent) break;
    if (policyKeyIndent === -1) policyKeyIndent = indent;
    if (indent === policyKeyIndent) {
      const km =
        l.match(/^\s*"([^"]+)"\s*:/) ||
        l.match(/^\s*'([^']+)'\s*:/) ||
        l.match(/^\s*(rule-set:[^:\s]+)\s*:/) ||
        l.match(/^\s*([^:\s][^:]*?)\s*:/);
      if (km) policyKeys.push(km[1].trim());
    }
  }

  const hasPolicyRuleSet = (key, token) =>
    key.startsWith("rule-set:") &&
    key
      .slice("rule-set:".length)
      .split(",")
      .map((s) => s.trim())
      .includes(token);

  const idxPolicyCn = policyKeys.findIndex((k) => hasPolicyRuleSet(k, "fakeipfilter_cn"));
  const idxPolicyNotCn = policyKeys.findIndex((k) => hasPolicyRuleSet(k, "fakeipfilter_noncn"));
  if (idxPolicyCn === -1 || idxPolicyNotCn === -1 || idxPolicyCn >= idxPolicyNotCn) {
    errors.push("nameserver-policy must list fakeipfilter_cn(+regex) before fakeipfilter_noncn(+regex)");
  }

  if (providers.has("local_domains")) {
    const idxPolicyLocal = policyKeys.findIndex((k) => hasPolicyRuleSet(k, "local_domains"));
    if (idxPolicyLocal === -1) {
      errors.push("nameserver-policy missing local_domains despite local_domains provider being defined");
    } else if (idxPolicyNotCn !== -1 && idxPolicyLocal >= idxPolicyNotCn) {
      errors.push("nameserver-policy must list local_domains before fakeipfilter_noncn");
    }
  }

  if (!codeLines.some((l) => l.trim() === "fallback:") || !codeLines.some((l) => l.trim() === "fallback-filter:")) {
    errors.push("missing fallback / fallback-filter");
  }

  return errors;
}

const files = process.argv.slice(2);
if (!files.length) {
  console.error("Usage: node validate.mjs <config-file> [...]");
  process.exit(1);
}

let failed = 0;
for (const f of files) {
  const full = path.resolve(f);
  const raw = fs.readFileSync(full, "utf8");
  const ext = path.extname(full).toLowerCase();
  const errs = ext === ".json" ? validateSingBox(full, raw) : validateMihomo(full, raw);
  if (errs.length) {
    failed++;
    console.error(`FAIL ${f}:\n  - ${errs.join("\n  - ")}`);
  } else {
    console.log(`OK   ${f} -> ALL VALID`);
  }
}
process.exit(failed ? 1 : 0);
