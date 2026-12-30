#!/usr/bin/env node
/**
 * End-to-end verification script (zero external dependencies, Node.js 22.15+/24 LTS):
 *  1. Validates committed public templates/ via validate.mjs
 *  2. Checks zero drift between templates/ and generate.mjs output
 *  3. Smoke-tests every core/platform combination through generate.mjs + validate.mjs
 *  4. Runs real `sing-box check` on standalone configs AND a 2s-ui-assembled sing-box config
 *  5. Runs real `mihomo -t` syntax check (offline-safe if no network, or full check when available)
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const genScript = path.join(root, ".agents", "skills", "proxy-config-gen", "scripts", "generate.mjs");
const valScript = path.join(root, ".agents", "skills", "proxy-config-gen", "scripts", "validate.mjs");

const defaultSingbox = process.platform === "win32" && fs.existsSync(path.join(root, "local", "bin", "sing-box.exe"))
  ? path.join(root, "local", "bin", "sing-box.exe")
  : "sing-box";
const defaultMihomo = process.platform === "win32" && fs.existsSync(path.join(root, "local", "bin", "mihomo.exe"))
  ? path.join(root, "local", "bin", "mihomo.exe")
  : "mihomo";

const singboxBin = process.env.SINGBOX_BIN || defaultSingbox;
const mihomoBin = process.env.MIHOMO_BIN || defaultMihomo;

const log = (msg) => console.log(`[verify] ${msg}`);
const fail = (msg) => {
  console.error(`[verify][FAIL] ${msg}`);
  process.exit(1);
};

function runNode(script, args) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  if (r.status !== 0) {
    fail(`node ${path.basename(script)} ${args.join(" ")} failed:\n${r.stderr || r.stdout}`);
  }
  return r.stdout;
}

function hasBinary(bin, versionArgs) {
  const r = spawnSync(bin, versionArgs, { encoding: "utf8" });
  return !r.error && r.status === 0;
}

/**
 * Simulates 2s-ui `sub/jsonService.go` turning a `subJsonExt` template into a real sing-box config
 * so `sing-box check` can validate the exact runtime output schema!
 * Mirrors 2s-ui with subJsonNoDefGrp enabled (the recommended setting): only the built-in `direct`
 * outbound is injected; `outbound_groups` native `direct`/`block` entries pass through as written;
 * top-level `services` / `ntp` / `certificate` are forwarded.
 */
function assemble2SUISingBox(templateJson) {
  const tpl = JSON.parse(templateJson);
  const dummyNodes = [
    {
      tag: "Node-1",
      type: "vless",
      server: "example.com",
      server_port: 443,
      uuid: "00000000-0000-0000-0000-000000000001",
      flow: "xtls-rprx-vision",
      tls: { enabled: true, server_name: "www.microsoft.com" },
    },
  ];
  const nodeTags = dummyNodes.map((n) => n.tag);
  const outbounds = [{ tag: "direct", type: "direct" }, ...dummyNodes];
  for (const g of tpl.outbound_groups || []) {
    if (g.type === "direct" || g.type === "block") {
      outbounds.push({ ...g });
      continue;
    }
    const expanded = [];
    for (const m of g.outbounds || []) {
      if (m.toLowerCase() === "all") expanded.push(...nodeTags);
      else expanded.push(m);
    }
    outbounds.push({ ...g, outbounds: [...new Set(expanded)] });
  }
  const route = {
    auto_detect_interface: true,
    final: tpl.final || "direct",
    rules: tpl.rules || [],
    rule_set: tpl.rule_set || [],
    default_domain_resolver: tpl.default_domain_resolver,
    ...(tpl.default_http_client ? { default_http_client: tpl.default_http_client } : {}),
  };
  const cfg = {
    log: tpl.log,
    dns: tpl.dns,
    inbounds: tpl.inbounds,
    outbounds,
    route,
    ...(tpl.http_clients ? { http_clients: tpl.http_clients } : {}),
    ...(tpl.services ? { services: tpl.services } : {}),
    ...(tpl.ntp ? { ntp: tpl.ntp } : {}),
    ...(tpl.certificate ? { certificate: tpl.certificate } : {}),
    ...(tpl.experimental ? { experimental: tpl.experimental } : {}),
  };
  return JSON.stringify(cfg, null, 2);
}

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "ruleset-verify-"));
try {
  // 1. Validate committed public templates
  const pubMihomo = path.join(root, "templates", "mihomo", "2s-ui-clash.yaml");
  const pubSingbox = path.join(root, "templates", "sing-box", "2s-ui-singbox.json");
  log("1) Validating committed public templates...");
  runNode(valScript, [pubMihomo, pubSingbox]);

  // 2. Drift check: templates/ MUST match fresh generate.mjs output
  log("2) Checking zero drift between generate.mjs and templates/...");
  const genMihomoPath = path.join(workDir, "pub-mihomo.yaml");
  const genSingboxPath = path.join(workDir, "pub-singbox.json");
  runNode(genScript, ["--core", "mihomo", "--platform", "s-ui", "--local-domains", "example.com", "--out", genMihomoPath]);
  runNode(genScript, ["--core", "sing-box", "--platform", "2s-ui", "--local-domains", "example.com", "--out", genSingboxPath]);

  const norm = (s) => s.replace(/\r\n/g, "\n");
  if (norm(fs.readFileSync(pubMihomo, "utf8")) !== norm(fs.readFileSync(genMihomoPath, "utf8"))) {
    fail("templates/mihomo/2s-ui-clash.yaml drifted from generate.mjs! Run `npm run templates:gen`.");
  }
  if (norm(fs.readFileSync(pubSingbox, "utf8")) !== norm(fs.readFileSync(genSingboxPath, "utf8"))) {
    fail("templates/sing-box/2s-ui-singbox.json drifted from generate.mjs! Run `npm run templates:gen`.");
  }
  log("   Zero drift confirmed ✓");

  // 3. Full platform matrix generation + validate.mjs
  log("3) Generating and validating full platform matrix...");
  const matrix = [
    ["sing-box", "linux", []],
    ["sing-box", "windows", []],
    ["sing-box", "macos", []],
    ["sing-box", "iphone", []],
    ["sing-box", "momo", []],
    ["sing-box", "2s-ui", ["--local-domains", "example.com"]],
    ["sing-box", "linux", ["--ipv6", "ipv4-only", "--adblock", "off"]],
    ["sing-box", "linux", ["--ipv6", "dual-stack", "--adblock", "ultimate"]],
    ["mihomo", "s-ui", ["--local-domains", "example.com"]],
    ["mihomo", "windows", []],
    ["mihomo", "macos", []],
    ["mihomo", "linux", []],
    ["mihomo", "linux", ["--linux-exclude-cn"]],
  ];
  const generatedFiles = [];
  const singboxCheckTargets = [];
  for (let i = 0; i < matrix.length; i++) {
    const [core, platform, extra] = matrix[i];
    const ext = core === "sing-box" ? "json" : "yaml";
    const outPath = path.join(workDir, `${i}-${core}-${platform}.${ext}`);
    runNode(genScript, ["--core", core, "--platform", platform, ...extra, "--out", outPath]);
    generatedFiles.push(outPath);
    if (core === "sing-box" && platform !== "2s-ui") {
      singboxCheckTargets.push(outPath);
    }
  }
  runNode(valScript, generatedFiles);
  log(`   All ${generatedFiles.length} matrix configs passed validate.mjs ✓`);

  // 4. Real `sing-box check` on standalone + 2s-ui-assembled configs
  if (hasBinary(singboxBin, ["version"])) {
    log("4) Running real `sing-box check`...");
    const assembled2sui = path.join(workDir, "assembled-2s-ui.json");
    fs.writeFileSync(assembled2sui, assemble2SUISingBox(fs.readFileSync(pubSingbox, "utf8")), "utf8");
    const targets = [assembled2sui, ...singboxCheckTargets];
    for (const t of targets) {
      let content = fs.readFileSync(t, "utf8");
      const checkFile = path.join(workDir, `check-${path.basename(t)}`);
      // Replace placeholder node credentials & /etc/sing-box paths with syntactically valid check values
      content = content
        .replaceAll("/etc/sing-box/", `${workDir.replace(/\\/g, "/")}/`)
        .replaceAll('"YOUR_UUID"', '"00000000-0000-0000-0000-000000000001"')
        .replaceAll('"YOUR_PUBLIC_KEY"', '"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"')
        .replaceAll('"YOUR_SHORT_ID"', '"0123456789abcdef"');
      if (process.platform !== "linux") {
        // `auto_redirect: true` is Linux-only in sing-box; strip only during cross-OS check on Windows/macOS
        content = content.replace(/"auto_redirect":\s*true/g, '"auto_redirect": false');
      }
      fs.writeFileSync(checkFile, content, "utf8");
      const r = spawnSync(singboxBin, ["check", "-c", checkFile], { encoding: "utf8" });
      if (r.status !== 0) {
        fail(`sing-box check failed on ${path.basename(t)}:\n${r.stderr || r.stdout}`);
      }
    }
    log(`   All ${targets.length} sing-box configs passed \`sing-box check\` ✓`);
  } else {
    log(`   WARN: sing-box binary (${singboxBin}) not found, skipping \`sing-box check\``);
  }

  // 5. Real `mihomo -t` check on 2s-ui-clash.yaml (with dummy proxy) + standalone mihomo configs
  if (hasBinary(mihomoBin, ["-v"])) {
    if (process.env.MIHOMO_SKIP_ONLINE === "1") {
      log("5) mihomo binary available (MIHOMO_SKIP_ONLINE=1, skipping `mihomo -t`) ✓");
    } else {
      log("5) Running real `mihomo -t`...");
      const mihomoDir = path.join(workDir, "mihomo-home");
      fs.mkdirSync(mihomoDir, { recursive: true });
      const testYaml = path.join(workDir, "assembled-2s-ui-clash.yaml");
      const dummyProxy = `proxies:\n  - {name: Node-1, type: ss, server: example.com, port: 443, cipher: aes-128-gcm, password: test}\n\n`;
      fs.writeFileSync(testYaml, dummyProxy + fs.readFileSync(pubMihomo, "utf8"), "utf8");
      const mihomoTargets = [testYaml];
      for (const f of generatedFiles) {
        if (f.endsWith(".yaml") && !f.includes("-s-ui.")) {
          const checkYaml = path.join(workDir, `check-${path.basename(f)}`);
          const rawYaml = fs.readFileSync(f, "utf8")
            .replaceAll("YOUR_UUID", "00000000-0000-0000-0000-000000000001")
            .replaceAll("YOUR_PUBLIC_KEY", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")
            .replaceAll("YOUR_SHORT_ID", "0123456789abcdef");
          fs.writeFileSync(checkYaml, rawYaml, "utf8");
          mihomoTargets.push(checkYaml);
        }
      }
      for (const t of mihomoTargets) {
        const r = spawnSync(mihomoBin, ["-t", "-d", mihomoDir, "-f", t], { encoding: "utf8", timeout: 120000 });
        if (r.status !== 0) {
          fail(`mihomo -t failed on ${path.basename(t)}:\n${r.stderr || r.stdout}`);
        }
      }
      log(`   All ${mihomoTargets.length} mihomo configs passed \`mihomo -t\` ✓`);
    }
  } else {
    log(`   WARN: mihomo binary (${mihomoBin}) not found`);
  }

  log("ALL VERIFICATION CHECKS PASSED ✓");
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
