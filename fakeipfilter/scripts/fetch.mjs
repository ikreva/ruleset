#!/usr/bin/env node
/**
 * 下载并校验上游类别 .list（输入校验 + 重试 + 连续失败红灯 + 无变化幂等跳过）。
 *
 * 用法：node scripts/fetch.mjs
 * 零依赖（Node.js 24 LTS ESM），CI / 本地均直接运行。
 *
 * 行为语义（失败模式分级）：
 * - 每类别最多重试 RETRY 次，间隔 RETRY_WAIT 秒（双链容灾：GitHub Raw → jsDelivr）；
 * - 输入校验：HTML 错误页特征 / 空文件 / 有效行数下限 / 行语法白名单，并做 BOM/CRLF 归一；
 * - 幂等与新鲜度（防"上游静默坏 N 天无人察觉"，同时避免内容无变更时每日产生噪音提交）：
 *   * 内容无变化时跳过写入 .list 与 meta.json（若此前有 failSince 则清除）；
 *   * 行数较上次成功骤降 >DROP_RATIO → 视为异常：保留旧文件，exit 1；
 *   * 下载失败 → 保留旧文件继续构建（best-effort），记录 failSince 并 ::warning；
 *   * 同一类别连续失败 ≥STALE_DAYS 天（按 failSince 计算）→ exit 1 红灯；
 * - 内容有变化时覆盖 upstream/{tag}.list 并更新 upstream/meta.json（提交回仓库供审计）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const UP = join(ROOT, "upstream");
const META = join(UP, "meta.json");

// 双链容灾：raw 失败依次尝试 jsDelivr 镜像（同分支同路径）
const MIRRORS = [
  (name) => `https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/${name}.list`,
  (name) => `https://cdn.jsdelivr.net/gh/MetaCubeX/meta-rules-dat@meta/geo/geosite/${name}.list`,
];
const RETRY = 3;
const RETRY_WAIT = 5;    // 秒
const TIMEOUT = 60;      // 秒
const MIN_LINES = 5;     // 有效行数下限（connectivity-check-cn 仅 9 行，5 足够保守）
const DROP_RATIO = 0.5;  // 行数低于上一版的该比例视为骤降
const STALE_DAYS = 3;    // 同一类别连续失败天数上限

// [上游类别名, 本地标记]
const UPSTREAMS = [
  ["connectivity-check", "connectivity-check"],
  ["connectivity-check@cn", "connectivity-check-cn"],
  ["category-ntp", "ntp"],
  ["category-ntp-cn", "ntp-cn"],
  ["category-stun", "stun"],
  // 注：v2fly 的 speedtest 类别与 ookla-speedtest 内容完全相同（2026-11-23 实测
  // 交集 20/20），按「已覆盖不重复引入」原则不接入；若日后分化再评估
  ["ookla-speedtest", "ookla-speedtest"],
  ["category-public-tracker", "public-tracker"],
];

const LINE_RE = /^[a-z0-9.*+_-]+$/; // .list 行语法白名单（小写化后）

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function todayUTCISO() {
  return new Date().toISOString().slice(0, 10);
}

function daysSince(iso) {
  if (!iso) return 0;
  // 兼容纯日期 YYYY-MM-DD 与完整 ISO 时间戳
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const [y1, m1, d1] = todayUTCISO().split("-").map(Number);
    const [y2, m2, d2] = iso.split("-").map(Number);
    return Math.round((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y2, m2 - 1, d2)) / 86400000);
  }
  return (Date.now() - Date.parse(iso)) / 86400000;
}

function loadMeta() {
  if (existsSync(META)) {
    return JSON.parse(readFileSync(META, "utf8"));
  }
  return {};
}

function saveMeta(meta) {
  writeFileSync(META, JSON.stringify(meta, null, 2) + "\n", "utf8");
}

async function fetchUpstream(name) {
  const urls = MIRRORS.map((fn) => fn(name));
  for (const url of urls) {
    for (let attempt = 1; attempt <= RETRY; attempt++) {
      try {
        const resp = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT * 1000) });
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        }
        const buf = await resp.arrayBuffer();
        return new TextDecoder("utf-8", { fatal: false }).decode(buf);
      } catch (exc) {
        const msg = exc instanceof Error ? exc.message : String(exc);
        console.log(`  第 ${attempt}/${RETRY} 次下载失败 ${url}：${msg}`);
        if (attempt < RETRY) {
          await sleep(RETRY_WAIT * 1000);
        }
      }
    }
  }
  return null;
}

/** 归一（BOM + CRLF）+ 输入校验，返回 { err, lines, normalized }；err 为 null 表示通过。 */
function validate(text) {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const head = normalized.slice(0, 2000).toLowerCase();
  if (head.includes("<!doctype") || head.includes("<html")) {
    return { err: "内容疑似 HTML 错误页", lines: 0, normalized };
  }
  let n = 0;
  for (const raw of normalized.split("\n")) {
    const hashIdx = raw.indexOf("#");
    const line = (hashIdx === -1 ? raw : raw.slice(0, hashIdx)).trim().toLowerCase();
    if (!line) continue;
    if (!LINE_RE.test(line)) {
      return { err: `行语法非法：${JSON.stringify(line.slice(0, 40))}`, lines: n, normalized };
    }
    n++;
  }
  if (n < MIN_LINES) {
    return { err: `有效行数 ${n} < 下限 ${MIN_LINES}`, lines: n, normalized };
  }
  return { err: null, lines: n, normalized };
}

async function main() {
  mkdirSync(UP, { recursive: true });
  const meta = loadMeta();
  let metaChanged = false;
  let hardFail = false;

  for (const [name, tag] of UPSTREAMS) {
    const prev = meta[tag] ?? {};
    const dest = join(UP, `${tag}.list`);
    const text = await fetchUpstream(name);
    if (text === null) {
      if (!existsSync(dest)) {
        console.log(`::error:: upstream ${name} 下载失败且本地无缓存，中止`);
        hardFail = true;
        continue;
      }
      const failSince = prev.failSince ?? new Date().toISOString();
      if (!prev.failSince) {
        meta[tag] = { ...prev, failSince };
        metaChanged = true;
      }
      const stale = daysSince(failSince);
      if (stale >= STALE_DAYS) {
        // 保留旧文件，但必须让人看见：红灯终止，防静默降级无限延续
        console.log(`::error:: upstream ${name} 已连续失败 ${stale.toFixed(1)} 天（上限 ${STALE_DAYS} 天），中止（红灯告警）`);
        hardFail = true;
      } else {
        console.log(`::warning:: upstream ${name} 下载失败，本次沿用旧文件（best-effort）`);
      }
      continue;
    }

    const { err, lines: n, normalized } = validate(text);
    if (err !== null) {
      console.log(`::error:: upstream ${name} 校验失败（${err}），保留旧文件`);
      hardFail = true;
      continue;
    }

    if (prev.lines !== undefined && n < prev.lines * DROP_RATIO) {
      console.log(`::error:: upstream ${name} 行数骤降：${prev.lines} -> ${n}（>50%），中止更新，保留旧文件`);
      hardFail = true;
      continue;
    }

    const existing = existsSync(dest) ? readFileSync(dest, "utf8").replace(/\r\n/g, "\n") : null;
    if (existing !== null && existing === normalized && prev.lines === n) {
      if (prev.failSince) {
        const next = { ...prev };
        delete next.failSince;
        meta[tag] = next;
        metaChanged = true;
        console.log(`OK  ${tag}  ${n} 条（恢复正常，无变更，已清除失败标记）`);
      } else {
        console.log(`SKIP ${tag}  ${n} 条（无变化，保留缓存与时间戳）`);
      }
      continue;
    }

    writeFileSync(dest, normalized, "utf8");
    meta[tag] = { date: todayUTCISO(), lines: n };
    metaChanged = true;
    console.log(`OK  ${tag}  ${n} 条`);
  }

  if (metaChanged || !existsSync(META)) {
    saveMeta(meta);
  }
  if (hardFail) {
    process.exit(1);
  }
}

await main();
