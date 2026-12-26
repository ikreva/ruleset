#!/usr/bin/env node
/**
 * 合并手写段与上游类别，产出 sing-box (json/srs) 与 mihomo (mrs + regex.list + 兼容全量 .list)。
 *
 * 用法：
 *   node scripts/build.mjs
 *   SINGBOX_BIN=... MIHOMO_BIN=... node scripts/build.mjs
 *
 * 产物：
 *   - dist/fakeipfilter-{cn,noncn}.json        sing-box source（透明可审计）
 *   - dist/fakeipfilter-{cn,noncn}.srs         sing-box 二进制规则集（若 sing-box 可用则直接编译）
 *   - dist/fakeipfilter-{cn,noncn}.mrs         mihomo 纯域名二进制 Trie（5B 高性能主集，若 mihomo 可用则直接编译）
 *   - dist/fakeipfilter-{cn,noncn}-regex.list  mihomo 极简正则伴随集（4 条 / 7 条，配合 .mrs 使用）
 *   - dist/fakeipfilter-{cn,noncn}.list        mihomo 兼容全量 classical text（单文件向后兼容）
 *
 * 硬不变量：
 * 1. 纯前缀通配 `*.x`（rest 不含 `*`）直接落入 trie `domain_suffix`，绝不退化为正则；
 * 2. 仅中间/复合通配进入 `domain_regex`，且强制两端锚定 `^...$`，防止子串误杀导致海外域名泄露；
 * 3. `fakeipfilter-cn` 与 `fakeipfilter-noncn` 严格互斥（`noncn` 自动扣除已由 `cn` 覆盖的域与后缀）；
 * 4. 后缀包含剪枝（`pruneBySuffix`）自动清除被更短后缀覆盖的子域与子后缀冗余。
 */
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(ROOT, "sources");
const UP = join(ROOT, "upstream");
const DIST = join(ROOT, "dist");
const FIELDS = ["domain", "domain_suffix", "domain_keyword", "domain_regex", "ip_cidr"];

// 按顺序构建：先构建 fakeipfilter-cn，再在 fakeipfilter-noncn 中扣除 cn 已覆盖条目
const TARGETS = [
  ["fakeipfilter-cn", [
    ["manual", "fakeipfilter-cn"],
    ["upstream", "connectivity-check-cn"],
    ["upstream", "ntp-cn"],
  ]],
  ["fakeipfilter-noncn", [
    ["manual", "fakeipfilter-noncn"],
    ["upstream", "connectivity-check"],
    ["upstream", "ntp"],
    ["upstream", "stun"],
    ["upstream", "ookla-speedtest"],
    ["upstream", "public-tracker"],
  ]],
];

const SINGLE_LABEL_OK = new Set(["localhost"]);
const UPSTREAM_MIN_LINES = 5;
const LINE_RE = /^[a-z0-9.*+_-]+$/;

const cmpCodepoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (arr) => [...new Set(arr)].sort(cmpCodepoint);
const stripLeadingDots = (s) => s.replace(/^\.+/, "");
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function splitOnce(str, sep) {
  const idx = str.indexOf(sep);
  return idx === -1 ? [str, ""] : [str.slice(0, idx), str.slice(idx + sep.length)];
}

function stripComment(raw) {
  const idx = raw.indexOf("#");
  return (idx === -1 ? raw : raw.slice(0, idx)).trim();
}

function emptyAcc() {
  return Object.fromEntries(FIELDS.map((k) => [k, []]));
}

function nonEmptyFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v && v.length > 0) out[k] = v;
  }
  return out;
}

/** 含中间/多层 `*` 的通配行转两端锚定正则：`^...$`，避免 MatchString 子串误杀。 */
function starToRegex(line) {
  const segs = line.split(".");
  const pat = segs.map((s) => (s === "*" ? "[^.]+" : escapeRegex(s))).join("\\.");
  return "^" + pat + "$";
}

/** `+.x.*.y` 转两端锚定正则：前缀可选 `(.+\.)?`，`*` → `[^.]+`，尾部强制 `$`。 */
function plusStarToRegex(rest) {
  const segs = rest.split(".");
  const pat = segs.map((s) => (s === "*" ? "[^.]+" : escapeRegex(s))).join("\\.");
  return "^(.+\\.)?" + pat + "$";
}

/** 按 mihomo `+.x` 语义落条目：裸域（apex）+ 前导点后缀（子域），双保险。 */
function addDomain(acc, domain) {
  acc.domain.push(domain);
  acc.domain_suffix.push("." + domain);
}

/** 统一分发 `+.x`、`*.x`、复合通配与裸域。 */
function addPatternLine(acc, line, { bareIsSuffix }) {
  if (line.startsWith("*.") && !line.slice(2).includes("*")) {
    acc.domain_suffix.push("." + line.slice(2));
  } else if (line.startsWith("+.") && !line.slice(2).includes("*")) {
    addDomain(acc, line.slice(2));
  } else if (line.includes("*")) {
    if (line.startsWith("+.")) {
      acc.domain_regex.push(plusStarToRegex(line.slice(2)));
    } else {
      acc.domain_regex.push(starToRegex(line));
    }
  } else if (bareIsSuffix) {
    addDomain(acc, line);
  } else {
    acc.domain.push(line);
  }
}

function parseManual(filePath) {
  const acc = emptyAcc();
  const text = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  for (const raw of text.split(/\r?\n/)) {
    const rawClean = stripComment(raw);
    if (!rawClean) continue;
    const line = rawClean.toLowerCase();
    const upper = line.toUpperCase();
    if (upper.startsWith("DOMAIN-SUFFIX,")) {
      addDomain(acc, splitOnce(line, ",")[1].trim());
    } else if (upper.startsWith("DOMAIN-KEYWORD,")) {
      acc.domain_keyword.push(splitOnce(line, ",")[1].trim());
    } else if (upper.startsWith("DOMAIN-REGEX,")) {
      acc.domain_regex.push(splitOnce(rawClean, ",")[1].trim());
    } else if (upper.startsWith("IP-CIDR,")) {
      acc.ip_cidr.push(line.split(",")[1].trim());
    } else if (rawClean.startsWith("^")) {
      acc.domain_regex.push(rawClean);
    } else {
      addPatternLine(acc, line, { bareIsSuffix: false });
    }
  }
  return acc;
}

function loadExcludes() {
  const p = join(SRC, "connectivity-exclude.list");
  if (!existsSync(p)) return new Set();
  const acc = new Set();
  const text = readFileSync(p, "utf8").replace(/^\uFEFF/, "");
  for (const raw of text.split(/\r?\n/)) {
    const line = stripComment(raw).toLowerCase();
    if (!line) continue;
    acc.add(line.startsWith("+.") ? line.slice(2) : line);
  }
  return acc;
}

function applyExclude(merged, excludes) {
  if (excludes.size === 0) return merged;
  const excludeList = [...excludes];
  const labels = new Set(excludeList.flatMap((e) => e.split(".")));
  const samples = excludeList.flatMap((e) => [e, "www." + e, "a.b." + e]);
  const out = {};

  for (const [k, vals] of Object.entries(merged)) {
    if (k === "ip_cidr") {
      out[k] = vals;
    } else if (k === "domain_keyword") {
      out[k] = vals.filter((v) => !labels.has(v));
    } else if (k === "domain_regex") {
      const kept = [];
      for (const pat of vals) {
        let re;
        try {
          re = new RegExp(pat);
        } catch {
          kept.push(pat);
          continue;
        }
        if (!samples.some((s) => re.test(s))) {
          kept.push(pat);
        }
      }
      out[k] = kept;
    } else if (k === "domain_suffix") {
      out[k] = vals.filter(
        (v) => !excludeList.some((e) => stripLeadingDots(v) === e || v.endsWith("." + e) || e.endsWith(v))
      );
    } else {
      out[k] = vals.filter((v) => !excludeList.some((e) => v === e || v.endsWith("." + e)));
    }
  }
  return nonEmptyFields(out);
}

/** 从通用上游类别中自动提取 `.cn` 域名与后缀归入 `fakeipfilter-cn`，防止国内站点落入 `!cn`。 */
function extractCnEntries(part) {
  if (!part) return {};
  return nonEmptyFields({
    domain: (part.domain ?? []).filter((d) => d.endsWith(".cn")),
    domain_suffix: (part.domain_suffix ?? []).filter((s) => s.endsWith(".cn")),
  });
}

/** 从 `!cn` 中扣除已被 `cn` 覆盖的 `domain` 与 `domain_suffix`（含正则覆盖），保证两名单互斥。 */
function subtractCn(notcn, cn) {
  const cnDomains = new Set(cn.domain ?? []);
  const cnSuffixes = new Set(cn.domain_suffix ?? []);
  const cnSuffixList = [...cnSuffixes];
  const cnRegexes = (cn.domain_regex ?? []).map((p) => new RegExp(p));

  const inCnRegex = (d) => cnRegexes.some((r) => r.test(d));
  const inCnDomain = (d) =>
    cnDomains.has(d) || cnSuffixList.some((s) => d.endsWith(s)) || inCnRegex(d);
  const inCnSuffix = (s) => {
    const apex = stripLeadingDots(s);
    return (
      cnSuffixes.has(s) ||
      cnSuffixList.some((cs) => s.endsWith(cs)) ||
      cnDomains.has(apex) ||
      (inCnRegex(apex) && inCnRegex("ci." + apex))
    );
  };

  const out = {};
  for (const [k, v] of Object.entries(notcn)) {
    out[k] = [...v];
  }
  let dropped = 0;
  if (out.domain) {
    const kept = out.domain.filter((d) => !inCnDomain(d));
    dropped += out.domain.length - kept.length;
    out.domain = kept;
  }
  if (out.domain_suffix) {
    const kept = out.domain_suffix.filter((s) => !inCnSuffix(s));
    dropped += out.domain_suffix.length - kept.length;
    out.domain_suffix = kept;
  }
  return [nonEmptyFields(out), dropped];
}

/** 后缀包含剪枝：剔除已被自身更短 `domain_suffix` 覆盖的子后缀与子域（保留 apex 自身）。 */
function pruneBySuffix(merged) {
  const sfxs = [...(merged.domain_suffix ?? [])];
  if (sfxs.length === 0) return [merged, 0];
  const sfxSet = new Set(sfxs);
  const sfxUnique = [...sfxSet];
  const keptSfxs = sfxs.filter((s) => !sfxUnique.some((o) => s !== o && s.endsWith(o)));
  let dropped = sfxs.length - keptSfxs.length;

  const doms = [...(merged.domain ?? [])];
  const keptDoms = doms.filter((d) => !keptSfxs.some((s) => d.endsWith(s)));
  dropped += doms.length - keptDoms.length;

  const out = {};
  for (const [k, v] of Object.entries(merged)) {
    out[k] = [...v];
  }
  out.domain_suffix = keptSfxs;
  out.domain = keptDoms;
  return [nonEmptyFields(out), dropped];
}

function loadUpstreamList(tag) {
  const p = join(UP, `${tag}.list`);
  if (!existsSync(p)) return null;
  const buf = readFileSync(p);
  const text = new TextDecoder("utf-8", { fatal: false })
    .decode(buf)
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const head = text.slice(0, 2000).toLowerCase();
  if (head.includes("<!doctype") || head.includes("<html")) {
    console.log(`::error:: upstream ${tag} 内容疑似 HTML 错误页，已跳过`);
    return null;
  }
  const acc = emptyAcc();
  let nLines = 0;
  for (const raw of text.split("\n")) {
    const line = stripComment(raw).toLowerCase();
    if (!line) continue;
    if (!LINE_RE.test(line)) {
      console.log(`::warning:: upstream ${tag} 非法行已跳过：${JSON.stringify(line.slice(0, 40))}`);
      continue;
    }
    nLines++;
    addPatternLine(acc, line, { bareIsSuffix: true });
  }
  if (nLines < UPSTREAM_MIN_LINES) {
    console.log(`::error:: upstream ${tag} 仅 ${nLines} 有效行（下限 ${UPSTREAM_MIN_LINES}），疑似损坏，已跳过`);
    return null;
  }
  return acc;
}

function mergeParts(parts) {
  const out = emptyAcc();
  const seen = Object.fromEntries(FIELDS.map((k) => [k, new Set()]));
  for (const part of parts) {
    if (!part) continue;
    for (const k of FIELDS) {
      for (const v of part[k] ?? []) {
        if (!seen[k].has(v)) {
          seen[k].add(v);
          out[k].push(v);
        }
      }
    }
  }
  return out;
}

function normalize(merged) {
  const out = {};
  for (const k of FIELDS) {
    let vals = sortedUnique(merged[k] ?? []);
    if (k === "domain") {
      vals = vals.filter((v) => v.includes(".") || SINGLE_LABEL_OK.has(v));
    } else if (k === "domain_suffix") {
      vals = vals.filter((v) => v.includes("."));
    } else if (k === "domain_regex") {
      for (const pat of vals) {
        if (!(pat.startsWith("^") && pat.endsWith("$"))) {
          throw new Error(`domain_regex 必须以 ^ 开头并以 $ 结尾，防止子串误杀：${JSON.stringify(pat)}`);
        }
      }
    }
    if (vals.length > 0) out[k] = vals;
  }
  return out;
}

/** 确定性去冗余：已被本产物两端锚定 domain_regex 覆盖的精确/后缀条目剔除。 */
function optimizeByRegex(merged) {
  const patterns = merged.domain_regex ?? [];
  if (patterns.length === 0) return [merged, 0];
  const compiled = patterns.map((p) => new RegExp(p));
  const covered = (d) => compiled.some((c) => c.test(d));

  const out = {};
  for (const [k, v] of Object.entries(merged)) {
    out[k] = [...v];
  }
  let dropped = 0;

  const doms = [];
  for (const d of out.domain ?? []) {
    if (covered(d)) {
      dropped++;
      continue;
    }
    doms.push(d);
  }
  out.domain = doms;

  const sfx = [];
  for (const s of out.domain_suffix ?? []) {
    const apex = stripLeadingDots(s);
    if (covered(apex) && covered("ci." + apex)) {
      dropped++;
      continue;
    }
    sfx.push(s);
  }
  out.domain_suffix = sfx;

  return [nonEmptyFields(out), dropped];
}

/** 兼容全量 classical `.list`（单文件含 domain/suffix/regex）。 */
function toClashList(merged) {
  const lines = ["# 自动生成于 build.mjs，勿手改；修改请编辑 sources/*.manual.list"];
  const suffixes = [...new Set((merged.domain_suffix ?? []).map(stripLeadingDots))];
  const suffixCovered = (d) => suffixes.some((s) => d === s || d.endsWith("." + s));

  for (const d of merged.domain ?? []) {
    if (!suffixCovered(d)) lines.push(`DOMAIN,${d}`);
  }
  for (const s of merged.domain_suffix ?? []) {
    lines.push(`DOMAIN-SUFFIX,${stripLeadingDots(s)}`);
  }
  for (const k of merged.domain_keyword ?? []) {
    lines.push(`DOMAIN-KEYWORD,${k}`);
  }
  for (const r of merged.domain_regex ?? []) {
    lines.push(`DOMAIN-REGEX,${r}`);
  }
  for (const i of merged.ip_cidr ?? []) {
    lines.push(`IP-CIDR,${i},no-resolve`);
  }
  return lines.join("\n") + "\n";
}

/**
 * 生成 `mihomo convert-ruleset domain text` 输入（精确保持 apex 与子域语义）：
 * - `domain_suffix` `.x` 且 apex `x` 也在 `domain` → `+.x`（匹配 apex + 任意子域）；
 * - `domain_suffix` `.x` 但 apex `x` 不在 `domain` → `.x`（仅匹配子域，严格对齐 `*.x`）；
 * - 其余 `domain` → `x`（仅精确匹配）。
 */
function toMrsDomainText(merged) {
  const domSet = new Set(merged.domain ?? []);
  const lines = [];
  const coveredApex = new Set();
  for (const s of merged.domain_suffix ?? []) {
    const apex = stripLeadingDots(s);
    if (domSet.has(apex)) {
      lines.push(`+.${apex}`);
      coveredApex.add(apex);
    } else {
      lines.push(s);
    }
  }
  for (const d of merged.domain ?? []) {
    if (!coveredApex.has(d)) {
      lines.push(d);
    }
  }
  return sortedUnique(lines).join("\n") + "\n";
}

/** 5B 极简正则伴随集（仅含 DOMAIN-REGEX，配合二进制 `.mrs` 主集使用）。 */
function toRegexClashList(merged) {
  const lines = ["# 自动生成于 build.mjs（5B 极简正则伴随集，配合同名 .mrs 使用），勿手改"];
  for (const r of merged.domain_regex ?? []) {
    lines.push(`DOMAIN-REGEX,${r}`);
  }
  return lines.join("\n") + "\n";
}

function isExecutableFile(p) {
  try {
    if (!statSync(p).isFile()) return false;
    if (process.platform !== "win32") accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function which(cmd) {
  const dirs = (process.env.PATH || "").split(delimiter).filter(Boolean);
  const exts = process.platform === "win32"
    ? ["", ...(process.env.PATHEXT || ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)]
    : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = join(dir, cmd + ext);
      if (isExecutableFile(full)) return full;
    }
  }
  return null;
}

function resolveBin(envName, cmd) {
  const custom = process.env[envName]?.trim();
  return custom || which(cmd);
}

function runChecked(bin, args, { discardStdout = false } = {}) {
  const r = spawnSync(bin, args, {
    stdio: discardStdout ? ["ignore", "ignore", "pipe"] : ["ignore", "inherit", "pipe"],
    encoding: "utf8",
  });
  if (r.error) {
    throw new Error(`无法启动 ${bin}：${r.error.message}`);
  }
  if (r.status !== 0) {
    throw new Error(`${bin} ${args.join(" ")} 失败（exit ${r.status}）：${(r.stderr || "").trim()}`);
  }
}

function compileBinary(name, merged) {
  const singbox = resolveBin("SINGBOX_BIN", "sing-box");
  if (singbox) {
    const jsonPath = join(DIST, `${name}.json`);
    const srsPath = join(DIST, `${name}.srs`);
    runChecked(singbox, ["rule-set", "format", jsonPath], { discardStdout: true });
    runChecked(singbox, ["rule-set", "compile", jsonPath, "-o", srsPath]);
  } else {
    console.log(`  [提示] 未找到 sing-box，跳过 ${name}.srs 编译（可用 SINGBOX_BIN 指定）`);
  }

  const mihomo = resolveBin("MIHOMO_BIN", "mihomo");
  if (mihomo) {
    const mrsPath = join(DIST, `${name}.mrs`);
    const td = mkdtempSync(join(tmpdir(), "fakeipfilter-mrs-"));
    try {
      const txtPath = join(td, `${name}.domain.txt`);
      writeFileSync(txtPath, toMrsDomainText(merged), "utf8");
      runChecked(mihomo, ["convert-ruleset", "domain", "text", txtPath, mrsPath]);
    } finally {
      rmSync(td, { recursive: true, force: true });
    }
  } else {
    console.log(`  [提示] 未找到 mihomo，跳过 ${name}.mrs 编译（可用 MIHOMO_BIN 指定）`);
  }
}

function main() {
  mkdirSync(DIST, { recursive: true });
  const excludes = loadExcludes();
  const upstreamCache = new Map();

  function getUpstream(key) {
    if (!upstreamCache.has(key)) {
      upstreamCache.set(key, loadUpstreamList(key));
    }
    return upstreamCache.get(key);
  }

  const built = {};
  for (const [name, spec] of TARGETS) {
    const parts = [];
    for (const [kind, key] of spec) {
      if (kind === "manual") {
        const p = join(SRC, `${key}.manual.list`);
        if (existsSync(p)) {
          parts.push(parseManual(p));
        } else {
          console.log(`::warning:: manual 段缺失：${p}`);
        }
      } else {
        const up = getUpstream(key);
        if (up === null) {
          console.log(`::warning:: upstream ${key} 缺失或校验失败，本次跳过`);
        } else {
          parts.push(up);
        }
      }
    }

    if (name === "fakeipfilter-cn") {
      // 自动将 !cn 上游（如 public-tracker / stun / ntp 等）中的 .cn 条目归类到 cn
      let autoCnCount = 0;
      for (const [tName, tSpec] of TARGETS) {
        if (tName === name) continue;
        for (const [kind, key] of tSpec) {
          if (kind === "upstream") {
            const cnExtra = extractCnEntries(getUpstream(key));
            if (Object.keys(cnExtra).length > 0) {
              autoCnCount += (cnExtra.domain ?? []).length;
              parts.push(cnExtra);
            }
          }
        }
      }
      if (autoCnCount > 0) {
        console.log(`  -> 自动归类上游 .cn 域名到 ${name}：${autoCnCount} 条`);
      }
    }

    let merged = normalize(applyExclude(mergeParts(parts), excludes));
    if (name === "fakeipfilter-noncn" && built["fakeipfilter-cn"]) {
      let subDropped = 0;
      [merged, subDropped] = subtractCn(merged, built["fakeipfilter-cn"]);
      if (subDropped > 0) {
        console.log(`  -> 与 fakeipfilter-cn 互斥去重：从 noncn 扣除 ${subDropped} 条`);
      }
    }

    let sfxDropped = 0;
    [merged, sfxDropped] = pruneBySuffix(merged);
    if (sfxDropped > 0) {
      console.log(`  -> 后缀包含剪枝：剔除 ${sfxDropped} 条`);
    }

    let rxDropped = 0;
    [merged, rxDropped] = optimizeByRegex(merged);
    if (rxDropped > 0) {
      console.log(`  -> regex 覆盖去冗余：剔除 ${rxDropped} 条`);
    }

    built[name] = merged;
    writeFileSync(
      join(DIST, `${name}.json`),
      JSON.stringify({ version: 3, rules: [merged] }, null, 2) + "\n",
      "utf8",
    );
    writeFileSync(join(DIST, `${name}.list`), toClashList(merged), "utf8");
    writeFileSync(join(DIST, `${name}-regex.list`), toRegexClashList(merged), "utf8");
    compileBinary(name, merged);

    const stats = Object.entries(merged).map(([k, v]) => `${k}=${v.length}`).join(", ");
    console.log(`${name}: ${stats}`);
  }
}

main();
