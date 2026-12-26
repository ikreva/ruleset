#!/usr/bin/env node
/**
 * CI 语义断言：全层产物（JSON / SRS / 兼容 .list / 5B .mrs + -regex.list）与结构不变量全对称守门。
 *
 * 关键对齐：
 * - 正则匹配使用 `RegExp.prototype.test`（对齐 Python `re.search`、Go `regexp.MatchString` 与 mihomo `regexp2.MatchString`）；
 * - 校验每条 `domain_regex` 必须以 `^` 开头、以 `$` 结尾且不含逗号；
 * - 校验 `fakeipfilter-cn` 与 `fakeipfilter-noncn` 的 `domain` / `domain_suffix` 严格互斥；
 * - 校验后缀剪枝后无自包含冗余；
 * - 校验 `noncn` 不得包含任何 `.cn` 域名或后缀；
 * - JSON、SRS 反编译读回、classical `.list` 三层对称跑单集断言 + 联合优先级断言；
 * - 5B 产物 `.mrs`（Node 24 内置 `zstdDecompressSync` 解压 + 魔数/版本/behavior/精确条数校验）+ `-regex.list` 完整核验。
 */
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";

const DIST = join(fileURLToPath(new URL("..", import.meta.url)), "dist");

const cmpCodepoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const stripLeadingDots = (s) => s.replace(/^\.+/, "");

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

function loadFromRules(rules) {
  const acc = {
    domain: new Set(),
    domain_suffix: new Set(),
    domain_keyword: new Set(),
    domain_regex: [],
  };
  for (const r of rules) {
    for (const k of ["domain", "domain_suffix", "domain_keyword"]) {
      for (const v of r[k] ?? []) acc[k].add(v);
    }
    for (const p of r.domain_regex ?? []) acc.domain_regex.push(p);
  }
  acc.suffixList = [...acc.domain_suffix];
  acc.keywordList = [...acc.domain_keyword];
  acc.regex = acc.domain_regex.map((p) => new RegExp(p));
  return acc;
}

function load(name) {
  const parsed = JSON.parse(readFileSync(join(DIST, `${name}.json`), "utf8"));
  return loadFromRules(parsed.rules);
}

function hit(sets, domain) {
  if (sets.domain.has(domain)) return true;
  if (sets.suffixList.some((s) => domain.endsWith(s))) return true;
  if (sets.keywordList.some((k) => domain.includes(k))) return true;
  return sets.regex.some((p) => p.test(domain));
}

const cn = load("fakeipfilter-cn");
const notcn = load("fakeipfilter-noncn");

// ---- 结构不变量 1：全部 domain_regex 必须两端锚定 ^...$ 且不含逗号（防 classical .list 逗号截断）----
for (const [name, sets] of [["fakeipfilter-cn", cn], ["fakeipfilter-noncn", notcn]]) {
  const badRegex = sets.domain_regex.filter(
    (p) => !(p.startsWith("^") && p.endsWith("$")) || p.includes(",")
  );
  if (badRegex.length > 0) {
    console.log(`ASSERT FAILED (${name}): 非法 domain_regex（未 ^...$ 锚定或含逗号）：${JSON.stringify(badRegex)}`);
    process.exit(1);
  }
}

// ---- 结构不变量 2：cn 与 noncn 的 domain / domain_suffix 严格互斥 ----
const dupDomains = [...cn.domain].filter((d) => notcn.domain.has(d)).sort(cmpCodepoint);
const dupSuffixes = [...cn.domain_suffix].filter((s) => notcn.domain_suffix.has(s)).sort(cmpCodepoint);
if (dupDomains.length > 0 || dupSuffixes.length > 0) {
  console.log(`ASSERT FAILED: cn 与 noncn 存在重叠：domains=${JSON.stringify(dupDomains)}, suffixes=${JSON.stringify(dupSuffixes)}`);
  process.exit(1);
}

// ---- 结构不变量 3：后缀剪枝后无自包含冗余 ----
for (const [name, sets] of [["fakeipfilter-cn", cn], ["fakeipfilter-noncn", notcn]]) {
  const subDup = [...sets.domain].filter((d) => sets.suffixList.some((s) => d.endsWith(s)));
  const sfxDup = sets.suffixList.filter((s) => sets.suffixList.some((o) => s !== o && s.endsWith(o)));
  if (subDup.length > 0 || sfxDup.length > 0) {
    console.log(`ASSERT FAILED (${name}): 存在后缀冗余：sub=${JSON.stringify(subDup.slice(0, 5))}, sfx=${JSON.stringify(sfxDup.slice(0, 5))}`);
    process.exit(1);
  }
}

// ---- 结构不变量 4：noncn 不得包含任何 .cn 域名或后缀 ----
const leakedCnDom = [...notcn.domain].filter((d) => d.endsWith(".cn")).sort(cmpCodepoint);
const leakedCnSfx = [...notcn.domain_suffix].filter((s) => s.endsWith(".cn")).sort(cmpCodepoint);
if (leakedCnDom.length > 0 || leakedCnSfx.length > 0) {
  console.log(`ASSERT FAILED (fakeipfilter-noncn): 存在漏归类到 noncn 的 .cn 条目：domains=${JSON.stringify(leakedCnDom.slice(0, 5))}, suffixes=${JSON.stringify(leakedCnSfx.slice(0, 5))}`);
  process.exit(1);
}

console.log(`ok structural invariants: regex anchored (cn=${cn.domain_regex.length}, noncn=${notcn.domain_regex.length}), disjoint, suffix-pruned & zero .cn in noncn`);

// [域名, 名单, 期望是否命中]
const CASES = [
  // ---- 重症：本地/国内连网检测（归 cn，防断代理误报无网络；且不入 !cn）----
  ["captive.apple.com",           cn,    true],
  ["captive.apple.com",           notcn, false],
  ["dns.msftncsi.com",            cn,    true],
  ["dns.msftncsi.com",            notcn, false],
  ["www.msftconnecttest.com",     cn,    true],
  ["www.msftconnecttest.com",     notcn, false],
  ["connect.rom.miui.com",        cn,    true],
  ["connect.rom.miui.com",        notcn, false],
  // ---- 重症：海外连网检测 ----
  ["detectportal.firefox.com",    notcn, true],
  ["networkcheck.kde.org",        notcn, true],
  // ---- 重症：NTP 校时 ----
  ["time.windows.com",            notcn, true],
  ["time.apple.com",              notcn, true],
  ["time.android.com",            notcn, true],
  ["time.edu.cn",                 cn,    true],
  ["ntp.aliyun.com",              cn,    true],
  ["time1.cloud.tencent.com",     cn,    true],
  ["2.cn.pool.ntp.org",           cn,    true],
  ["europe.pool.ntp.org",         notcn, true],
  // ---- 重症：STUN / NAT 探测 ----
  ["stun.l.google.com",           notcn, true],
  ["stun.cloudflare.com",         notcn, true],
  ["stun.qq.cn",                  cn,    true],
  ["stun.qq.com",                 cn,    true],
  ["stun.chat.bilibili.com",      cn,    true],
  ["stun.miwifi.com",             cn,    true],
  ["stun.hitv.com",               cn,    true],
  ["stunning.example.com",        notcn, false],
  // ---- 重症：国内路由器管理域 / 国内 NTP / 内网穿透 ----
  ["miwifi.com",                  cn,    true],
  ["tplogin.cn",                  cn,    true],
  ["routerlogin.net",             cn,    true],
  ["time.pool.aliyun.com",        cn,    true],
  ["ntp.sjtu.edu.cn",             cn,    true],
  ["ntp.tuna.tsinghua.edu.cn",    cn,    true],
  ["nas.ddnsto.com",              cn,    true],
  ["abc.fnos.net",                cn,    true],
  // ---- 海外 P2P 组网 / 串流 ----
  ["my.zerotier.com",             notcn, true],
  ["host.parsec.app",             notcn, true],
  ["a.parsecgaming.com",          notcn, true],
  // ---- 重症：游戏主机 NAT / 平台联机 ----
  ["battle.net",                  notcn, true],
  ["patch.steamcontent.com",      notcn, true],
  ["a.srv.nintendo.net",          notcn, true],
  ["stun.playstation.net",        notcn, true],
  ["xbox.ipv6.microsoft.com",     notcn, true],
  // ---- 重症：运营商号码认证 / 一键登录 ----
  ["id6.me",                      cn,    true],
  ["cmpassport.com",              cn,    true],
  ["enrichgw.10010.com",          cn,    true],
  // ---- 重症：本地/路由管理域（走 trie domain_suffix）----
  ["localhost",                   cn,    true],
  ["printer.lan",                 cn,    true],
  ["nas.local",                   cn,    true],
  ["router.home.arpa",            cn,    true],
  ["router.asus.com",             cn,    true],
  ["printer.internal",            cn,    true],
  ["camera.home",                 cn,    true],
  ["pdc._msdcs.corp.local",       cn,    true],
  // ---- 正则防泄露反例：绝不可被 .lan/.home/.direct/.corp/.local/.test 误杀 ----
  ["www.langchain.com",           cn,    false],
  ["www.langchain.com",           notcn, false],
  ["www.homedepot.com",           cn,    false],
  ["www.homedepot.com",           notcn, false],
  ["www.directv.com",             cn,    false],
  ["www.directv.com",             notcn, false],
  ["www.corporate.com",           cn,    false],
  ["www.testing.com",             cn,    false],
  ["www.localhost.com",           cn,    false],
  ["www.example.com",             cn,    false],
  // ---- 重症：远程访问 / DDNS ----
  ["myhost.ts.net",               notcn, true],
  ["mesh.tailscale.com",          notcn, true],
  ["abc.quickconnect.to",         notcn, true],
  ["myvps.duckdns.org",           notcn, true],
  ["myhost.ddns.net",             notcn, true],
  ["nas.hopto.org",               notcn, true],
  // ---- 轻症优化：测速 / BT UDP tracker / A-GPS / 音乐 ----
  ["speedtest.net",               notcn, true],
  ["tracker.opentrackr.org",      notcn, true],
  ["exodus.desync.com",           notcn, true],
  ["open.tracker.cl",             notcn, true],
  ["bt.3dmgame.com",              cn,    true],
  ["bt.3dmgame.com",              notcn, false],
  ["bt.ali213.net",               cn,    true],
  ["bt.ali213.net",               notcn, false],
  ["btfile.sdo.com",              cn,    true],
  ["btfile.sdo.com",              notcn, false],
  ["tracker.loligirl.cn",         cn,    true],
  ["tracker.loligirl.cn",         notcn, false],
  ["supl.google.com",             notcn, true],
  ["xtra1.gpsonextra.net",        notcn, true],
  ["music.163.com",               cn,    true],
  // ---- 流媒体 CDN 与历史误收反例：必须保留 Fake-IP ----
  ["ipv4-c001-lax001-ix.1.oca.nflxvideo.net", notcn, false],
  ["vod-ftc-na-west-1.media.dssott.com",      notcn, false],
  ["proxy.golang.org",                        notcn, false],
  ["a.xiami.com",                             cn,    false],
  ["static.126.net",                          cn,    false],
  // ---- 大厂覆盖反例：路由大厂必须走 Fake-IP ----
  ["www.baidu.com",               cn,    false],
  ["www.baidu.com",               notcn, false],
  ["github.com",                  cn,    false],
  ["github.com",                  notcn, false],
  ["youtube.com",                 notcn, false],
  ["netflix.com",                 notcn, false],
  ["openai.com",                  notcn, false],
  ["anthropic.com",               notcn, false],
  ["bilibili.com",                cn,    false],
  ["bilibili.com",                notcn, false],
  // ---- 两用域过滤证据：gstatic 系必须被 connectivity-exclude 剔除 ----
  ["www.gstatic.com",             cn,    false],
  ["www.gstatic.com",             notcn, false],
  ["connectivitycheck.gstatic.com", cn,  false],
  ["connectivitycheck.gstatic.com", notcn, false],
  // ---- 纪律固化反例：永不收 ----
  ["dnsleaktest.com",             notcn, false],
  ["browserleaks.com",            notcn, false],
  ["ipleak.net",                  notcn, false],
  ["store.steampowered.com",      notcn, false],
  ["epicgames.com",               notcn, false],
  ["dns.google",                  notcn, false],
];

const COMBINED_CASES = [
  ["dns.msftncsi.com", "cn"],
  ["www.msftconnecttest.com", "cn"],
  ["captive.apple.com", "cn"],
  ["connect.rom.miui.com", "cn"],
  ["ntp.aliyun.com", "cn"],
  ["2.cn.pool.ntp.org", "cn"],
  ["printer.lan", "cn"],
  ["stun.qq.cn", "cn"],
  ["stun.qq.com", "cn"],
  ["stun.chat.bilibili.com", "cn"],
  ["stun.miwifi.com", "cn"],
  ["stun.hitv.com", "cn"],
  ["my.zerotier.com", "!cn"],
  ["host.parsec.app", "!cn"],
  ["bt.3dmgame.com", "cn"],
  ["tracker.loligirl.cn", "cn"],
  ["stun.l.google.com", "!cn"],
  ["europe.pool.ntp.org", "!cn"],
  ["time.windows.com", "!cn"],
  ["a.srv.nintendo.net", "!cn"],
  ["www.langchain.com", "fakeip"],
  ["www.homedepot.com", "fakeip"],
  ["www.directv.com", "fakeip"],
  ["ipv4-c001-lax001-ix.1.oca.nflxvideo.net", "fakeip"],
  ["vod-ftc-na-west-1.media.dssott.com", "fakeip"],
  ["proxy.golang.org", "fakeip"],
  ["www.gstatic.com", "fakeip"],
  ["dnsleaktest.com", "fakeip"],
];

function routeCombined(cnSets, notcnSets, matcher, domain) {
  if (matcher(cnSets, domain)) return "cn";
  if (matcher(notcnSets, domain)) return "!cn";
  return "fakeip";
}

function checkCombined(label, cnSets, notcnSets, matcher) {
  const bad = COMBINED_CASES
    .map(([d, exp]) => [d, exp, routeCombined(cnSets, notcnSets, matcher, d)])
    .filter(([, exp, got]) => got !== exp);
  if (bad.length > 0) {
    console.log(`ASSERT FAILED (combined ${label}):`, JSON.stringify(bad));
    process.exit(1);
  }
  console.log(`ok combined (${label}): ${COMBINED_CASES.length} 条联合优先级探针全通过`);
}

// 1. JSON 层
{
  const failed = CASES
    .filter(([d, target, expect]) => hit(target, d) !== expect)
    .map(([d, , expect]) => [d, expect]);
  if (failed.length > 0) {
    console.log("ASSERT FAILED (json):", JSON.stringify(failed));
    process.exit(1);
  }
  console.log(`ok json: ${CASES.length} 条单集断言全通过`);
  checkCombined("json", cn, notcn, hit);
}

// 2. SRS 反编译读回层（单集 + 联合优先级）
{
  const singbox = resolveBin("SINGBOX_BIN", "sing-box");
  if (!singbox) {
    console.log("WARN: 未找到 sing-box，跳过 srs 读回断言");
  } else {
    const srsLoaded = {};
    for (const name of ["fakeipfilter-cn", "fakeipfilter-noncn"]) {
      const srs = join(DIST, `${name}.srs`);
      if (!existsSync(srs)) {
        console.log(`ASSERT FAILED: ${name}.srs 不存在`);
        process.exit(1);
      }
      const td = mkdtempSync(join(tmpdir(), "fakeipfilter-assert-"));
      let back;
      try {
        const out = join(td, "readback.json");
        const r = spawnSync(singbox, ["rule-set", "decompile", srs, "-o", out], {
          encoding: "utf8",
        });
        if (r.error || r.status !== 0) {
          const detail = r.error ? r.error.message : (r.stderr || r.stdout || "").slice(0, 300);
          console.log(`ASSERT FAILED: ${name}.srs 反编译失败：${detail}`);
          process.exit(1);
        }
        back = loadFromRules(JSON.parse(readFileSync(out, "utf8")).rules);
        srsLoaded[name] = back;
      } finally {
        rmSync(td, { recursive: true, force: true });
      }
      const targetRef = name === "fakeipfilter-cn" ? cn : notcn;
      const cases = CASES.filter(([, tgt]) => tgt === targetRef);
      const failedBack = cases
        .filter(([d, , exp]) => hit(back, d) !== exp)
        .map(([d, , exp]) => [d, exp]);
      if (failedBack.length > 0) {
        console.log(`ASSERT FAILED: ${name} srs 读回语义断言失败：${JSON.stringify(failedBack)}`);
        process.exit(1);
      }
      console.log(`ok ${name}: srs 读回单集断言通过（${cases.length} 条探针）`);
    }
    checkCombined("srs", srsLoaded["fakeipfilter-cn"], srsLoaded["fakeipfilter-noncn"], hit);
  }
}

// 3. 兼容全量 classical `.list` 层（单集 + 联合优先级）
function loadClassical(filePath) {
  const dom = new Set();
  const sfx = new Set();
  const kw = new Set();
  const rex = [];
  for (const raw of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const hashIdx = raw.indexOf("#");
    const line = (hashIdx === -1 ? raw : raw.slice(0, hashIdx)).trim();
    if (!line) continue;
    const parts = line.split(",");
    const t = parts[0].trim().toUpperCase();
    if (t === "DOMAIN") {
      dom.add(parts[1].trim().toLowerCase());
    } else if (t === "DOMAIN-SUFFIX") {
      sfx.add(parts[1].trim().toLowerCase());
    } else if (t === "DOMAIN-KEYWORD") {
      kw.add(parts[1].trim().toLowerCase());
    } else if (t === "DOMAIN-REGEX") {
      rex.push(new RegExp(line.slice(line.indexOf(",") + 1).trim()));
    }
  }
  return { domain: dom, suffixList: [...sfx], keywordList: [...kw], regex: rex };
}

function hitClassical(c, d) {
  return (
    c.domain.has(d) ||
    c.suffixList.some((s) => d === s || d.endsWith("." + s)) ||
    c.keywordList.some((k) => d.includes(k)) ||
    c.regex.some((p) => p.test(d))
  );
}

{
  const clLoaded = {};
  for (const name of ["fakeipfilter-cn", "fakeipfilter-noncn"]) {
    const cl = loadClassical(join(DIST, `${name}.list`));
    clLoaded[name] = cl;
    const targetRef = name === "fakeipfilter-cn" ? cn : notcn;
    const cases = CASES.filter(([, tgt]) => tgt === targetRef);
    const failedCl = cases
      .filter(([d, , exp]) => hitClassical(cl, d) !== exp)
      .map(([d, , exp]) => [d, exp]);
    if (failedCl.length > 0) {
      console.log(`ASSERT FAILED: ${name} classical .list 语义断言失败：${JSON.stringify(failedCl)}`);
      process.exit(1);
    }
    console.log(`ok ${name}: classical .list 单集断言通过（${cases.length} 条探针）`);
  }
  checkCombined("classical .list", clLoaded["fakeipfilter-cn"], clLoaded["fakeipfilter-noncn"], hitClassical);
}

// 4. 5B 产物核验（.mrs 非空 + Node 24 内置 Zstd 解压/魔数/版本/behavior/条数校验 + -regex.list 纯 DOMAIN-REGEX 且条数与 JSON 一致）
for (const [name, sets] of [["fakeipfilter-cn", cn], ["fakeipfilter-noncn", notcn]]) {
  const mrsPath = join(DIST, `${name}.mrs`);
  const rxListPath = join(DIST, `${name}-regex.list`);
  if (!existsSync(mrsPath) || statSync(mrsPath).size < 32) {
    console.log(`ASSERT FAILED: ${name}.mrs 缺失或异常过小`);
    process.exit(1);
  }
  const mrsBuf = readFileSync(mrsPath);
  let raw;
  try {
    raw = zstdDecompressSync(mrsBuf);
  } catch (exc) {
    const msg = exc instanceof Error ? exc.message : String(exc);
    console.log(`ASSERT FAILED: ${name}.mrs Zstd 解压失败：${msg}`);
    process.exit(1);
  }
  if (raw.length < 13) {
    console.log(`ASSERT FAILED: ${name}.mrs 解压后长度异常过短（${raw.length}B）`);
    process.exit(1);
  }
  const magic = raw.subarray(0, 3).toString("ascii");
  const version = raw[3];
  const behavior = raw[4]; // 0 = domain, 1 = ipcidr
  const mrsCount = Number(raw.readBigUInt64BE(5));
  const coveredApex = new Set(
    [...sets.domain_suffix].map(stripLeadingDots).filter((a) => sets.domain.has(a))
  );
  const uncoveredDomains = [...sets.domain].filter((d) => !coveredApex.has(d)).length;
  const expectedMrs = sets.domain_suffix.size + uncoveredDomains;
  if (magic !== "MRS" || version < 1 || behavior !== 0 || mrsCount !== expectedMrs) {
    console.log(
      `ASSERT FAILED: ${name}.mrs 头校验失败：magic=${JSON.stringify(magic)} v=${version} behavior=${behavior} count=${mrsCount} expected=${expectedMrs}`
    );
    process.exit(1);
  }

  if (!existsSync(rxListPath)) {
    console.log(`ASSERT FAILED: ${name}-regex.list 缺失`);
    process.exit(1);
  }
  const rxLines = readFileSync(rxListPath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (!rxLines.every((l) => l.startsWith("DOMAIN-REGEX,^") && l.endsWith("$"))) {
    console.log(`ASSERT FAILED: ${name}-regex.list 含非锚定或非 DOMAIN-REGEX 行：${JSON.stringify(rxLines)}`);
    process.exit(1);
  }
  if (rxLines.length !== sets.domain_regex.length) {
    console.log(`ASSERT FAILED: ${name}-regex.list 条数(${rxLines.length}) != JSON regex 条数(${sets.domain_regex.length})`);
    process.exit(1);
  }
  console.log(`ok ${name}: 5B 产物就绪（${name}.mrs=${mrsBuf.length}B [MRS v${version}, count=${mrsCount}], ${name}-regex.list=${rxLines.length} 条正则）`);
}
