#!/usr/bin/env node
// fetch.mjs — 下载 HaGeZi 五档与国内叠加层（AWAvenue-Ads-Rule）上游名单
// 特性：主备双链 + 重试 + 格式/行数下限校验 + 新鲜度告警 + 连续失败红灯（failSince）+ 无变化幂等跳过
// 用法：node scripts/fetch.mjs  （在 adblock 目录执行，需 Node.js 24 LTS）
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const upstreamFile = join(root, "sources", "upstream.txt");
const outDir = join(root, "upstream");
const metaFile = join(outDir, "meta.json");
const FRESH_RATIO = 0.95;      // 新鲜度：较上次 <95% 告警
const STALE_DAYS = 5;          // 连续拉取失败超过该天数时红灯终止
const RETRIES = 3;

const log = (s) => console.log("[fetch] " + s);
const fail = (s) => { console.error("[fetch][错误] " + s); process.exit(1); };
const sha256Short = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const daysSince = (iso) => (iso ? (Date.now() - Date.parse(iso)) / 86400000 : 0);

// 行格式：<名称> @ <主链> [| <备链>] # floor=N [overlay]；floor 必填
function parseUpstream(text) {
  const lists = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(\S+)\s+@\s+(\S+)(?:\s+\|\s+(\S+))?(?:\s+#\s*(.+))?$/);
    if (!m) fail(`upstream.txt 行无法解析：${line}`);
    const metaTokens = (m[4] ?? "").trim().split(/\s+/).filter(Boolean);
    let floor = null;
    let overlay = false;
    for (const tok of metaTokens) {
      const fm = tok.match(/^floor=(\d+)$/);
      if (fm) { floor = Number(fm[1]); continue; }
      if (tok === "overlay") { overlay = true; continue; }
      fail(`upstream.txt 条目 ${m[1]} 含未知标记：${tok}`);
    }
    if (floor === null) fail(`upstream.txt 条目 ${m[1]} 缺少 floor=N 下限声明`);
    lists.push({ name: m[1], urls: [m[2], ...(m[3] ? [m[3]] : [])], floor, overlay });
  }
  if (!lists.length) fail("upstream.txt 无有效条目");
  return lists;
}

async function download(url, floor, overlay) {
  for (let i = 1; i <= RETRIES; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const head = text.trimStart().slice(0, 512);
      if (/^<(?:!doctype|html|head|body)\b/i.test(head)) {
        throw new Error("响应为 HTML 错误页");
      }
      if (overlay) {
        // 叠加层（如 AWAvenue）可能使用 "!Title:" AdGuard 头或 "[Adblock Plus" 头
        if (!text.startsWith("[Adblock Plus") && !/^!\s*Title:/im.test(head)) {
          throw new Error("缺少 ABP/AdGuard 规则头（可能是错误页）");
        }
      } else {
        if (!text.startsWith("[Adblock Plus")) {
          throw new Error("缺少 ABP 头（可能是错误页）");
        }
      }
      const blockLines = text.split(/\r?\n/).filter(l => l.startsWith("||")).length;
      if (blockLines < floor) throw new Error(`|| 行数 ${blockLines} 低于下限 ${floor}`);
      return { text, blockLines };
    } catch (e) {
      log(`第 ${i}/${RETRIES} 次失败 ${url}：${e.message}`);
      if (i === RETRIES) throw e;
      await new Promise(r => setTimeout(r, 3000 * i));
    }
  }
}

const lists = parseUpstream(readFileSync(upstreamFile, "utf8"));
const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, "utf8")) : {};
mkdirSync(outDir, { recursive: true });
let metaChanged = false;
const staleFailures = [];

for (const { name, urls, floor, overlay } of lists) {
  log(`拉取 ${name}${overlay ? " [overlay]" : ""}：${urls[0]}`);
  let got = null;
  const errors = [];
  for (const url of urls) {
    try { got = { url, ...(await download(url, floor, overlay)) }; break; }
    catch (e) { errors.push(`${url} → ${e.message}`); }
  }
  const dest = join(outDir, `${name}.txt`);
  if (!got) {
    if (existsSync(dest)) {
      // 仅在真正失败时记录 failSince，避免低频更新源（如 AWAvenue）因多日无变更被误判过期
      const nowIso = new Date().toISOString();
      const failSince = meta[name]?.failSince ?? nowIso;
      if (!meta[name]?.failSince) {
        meta[name] = { ...(meta[name] ?? {}), failSince };
        metaChanged = true;
      }
      const stale = daysSince(failSince);
      if (stale >= STALE_DAYS) {
        const msg = `${name} 上游已连续拉取失败 ${stale.toFixed(1)} 天（上限 ${STALE_DAYS} 天）`;
        console.log(`::error::${msg}`);
        staleFailures.push(msg);
        continue;
      }
      log(`⚠ 主备均失败，沿用本地旧文件继续构建：${errors.join("; ")}`);
      console.log(`::warning::${name} 上游全部失败，沿用本地缓存`);
      continue;
    }
    fail(`主备均失败且无本地缓存：${errors.join("; ")}`);
  }

  const normalized = got.text.replace(/\r\n/g, "\n");
  const existing = existsSync(dest) ? readFileSync(dest, "utf8").replace(/\r\n/g, "\n") : null;
  const version = ((normalized.match(/^!\s*Version:\s*(.+)$/im) ?? [])[1] ?? "").trim();
  const modified = ((normalized.match(/^!\s*(?:Last modified|Update time):\s*(.+)$/im) ?? [])[1] ?? "").trim();

  if (existing !== null && existing === normalized && meta[name]?.version === version && meta[name]?.modified === modified) {
    if (meta[name]?.failSince) {
      delete meta[name].failSince;
      metaChanged = true;
      log(`${name} 恢复正常且内容无变化（${got.blockLines} 条，版本 ${version || modified || "未知"}），已清除失败标记`);
    } else {
      log(`${name} 无变化（${got.blockLines} 条，版本 ${version || modified || "未知"}），保留缓存与时间戳`);
    }
    continue;
  }

  writeFileSync(dest, normalized);
  const prev = meta[name]?.blockLines;
  if (prev && got.blockLines < prev * FRESH_RATIO) {
    console.log(`::warning::${name} 行数骤降：${prev} → ${got.blockLines}（<95%），请核查上游`);
  }
  meta[name] = {
    url: got.url,
    blockLines: got.blockLines,
    version,
    modified,
    sha256: sha256Short(normalized),
    fetchedAt: new Date().toISOString(),
  };
  metaChanged = true;
  log(`${name} 完成：${got.blockLines} 条 || 规则，上游版本 ${version || modified || "未知"}`);
}

if (metaChanged || !existsSync(metaFile)) {
  writeFileSync(metaFile, JSON.stringify(meta, null, 2) + "\n");
}
if (staleFailures.length) {
  fail(`存在连续失败超期红灯：${staleFailures.join("; ")}`);
}
log("fetch 阶段完成");
