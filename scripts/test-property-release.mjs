// Deterministic property checks for historical release-resolution and validation
// fixes. Each case drives the real build pipeline (scripts/build.mjs), the real
// dist checker (scripts/check-site.mjs) and the real preview server
// (scripts/serve.mjs). No mocked site runtime; only the GitHub API is stubbed
// for the fetch-path case, exactly like test-release-routing.mjs.
//
// Reproducible seed: CLARORA_PROPERTY_SEED (default 20261202). On failure the
// offending case is printed as JSON so it can be replayed with that seed.
import { spawnSync, spawn } from "node:child_process";
import { cp, mkdtemp, readFile, writeFile, rm, mkdir } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const inputs = ["index.html", "index.es.html", "guide.html", "guide.es.html", "guide-meta.json",
  "guide.css", "guide.js", "guide.es.js", "styles.css", "site.js", "site.es.js", "config.js",
  "clarora-logo.svg", "favicon.svg", "favicon.png", "apple-touch-icon.png", "media",
  "release-metadata.json", "download-mirrors.json", "package.json", "scripts"];
const seed = Number(process.env.CLARORA_PROPERTY_SEED ?? 20261202);
const tmpRoot = await mkdtemp(path.join(os.tmpdir(), "clarora-property-release-"));
let failures = 0;
let passed = 0;
const fail = (name, detail) => {
  failures += 1;
  console.error(`✗ ${name}${detail ? `: ${detail}` : ""}`);
};
const pass = name => { passed += 1; console.log(`✓ ${name}`); };

// ── deterministic generator ──────────────────────────────────────────────
function mulberry32(a) {
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = mulberry32(seed);
const pick = list => list[Math.floor(random() * list.length)];

const validHttps = value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
};
const iosChannel = entry => {
  if (!validHttps(entry?.url)) return false;
  const url = new URL(entry.url);
  return (entry.channel === "testflight" && url.hostname === "testflight.apple.com" && /^\/join\/[A-Za-z0-9]+$/.test(url.pathname))
    || (entry.channel === "app-store" && url.hostname === "apps.apple.com" && /\/id[0-9]+$/.test(url.pathname));
};
const escapeHtml = value => String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;")
  .replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const assets = {
  macos: "Clarora-macos-arm64.dmg",
  windows: "Clarora-windows-x64.zip",
  android: "Clarora-android.apk",
};
const windowsInstallerName = "Clarora-windows-x64-setup-unsigned.exe";
const fixedUrl = (tag, name) => `https://github.com/a49a/clarora/releases/download/${tag}/${name}`;
const windowsInstallerUrl = tag => fixedUrl(tag, windowsInstallerName);

function desktopEntry(platform, kind, tag) {
  const asset = assets[platform];
  const url = fixedUrl(tag, asset);
  switch (kind) {
    case "fixed": return { status: "released", asset_name: asset, url };
    case "custom": return { status: "released", asset_name: asset, url: `https://cdn.example.test/${tag}/${asset}` };
    case "noasset": return { status: "released", url };
    case "missing": return { status: "released" };
    case "http": return { status: "released", asset_name: asset, url: url.replace("https:", "http:") };
    case "js": return { status: "released", asset_name: asset, url: "javascript:alert(1)" };
    case "creds": return { status: "released", asset_name: asset, url: url.replace("https://", "https://user:pass@") };
    case "planned": return { status: "planned", asset_name: asset, url };
    case "absent": return undefined;
    default: throw new Error("unknown desktop kind " + kind);
  }
}
function windowsEntry(kind, tag) {
  const zip = assets.windows;
  const zipUrl = fixedUrl(tag, zip);
  const exeUrl = windowsInstallerUrl(tag);
  switch (kind) {
    case "installer": return { status: "released", asset_name: zip, url: zipUrl, installer_url: exeUrl };
    case "installer-wrong-tag": return { status: "released", asset_name: zip, url: zipUrl, installer_url: windowsInstallerUrl("v0.0.1") };
    case "installer-same-url": return { status: "released", asset_name: zip, url: zipUrl, installer_url: zipUrl };
    case "exe-only": return { status: "released", asset_name: windowsInstallerName, url: exeUrl };
    case "renamed": return { status: "released", asset_name: "Clarora-windows-x64-v2.zip", url: fixedUrl(tag, "Clarora-windows-x64-v2.zip") };
    default: return desktopEntry("windows", kind, tag);
  }
}
function iosEntry(kind, tag) {
  switch (kind) {
    case "testflight": return { status: "released", channel: "testflight", url: "https://testflight.apple.com/join/AbCd1234" };
    case "appstore": return { status: "released", channel: "app-store", url: "https://apps.apple.com/us/app/clarora/id123456789" };
    case "ipa": return { status: "released", url: fixedUrl(tag, "Clarora-ios-unsigned.ipa") };
    case "wrong-host": return { status: "released", channel: "testflight", url: fixedUrl(tag, "Clarora-ios-unsigned.ipa") };
    case "missing": return { status: "released" };
    case "planned": return { status: "planned", url: "https://testflight.apple.com/join/AbCd1234" };
    case "absent": return undefined;
    default: throw new Error("unknown ios kind " + kind);
  }
}

const macosKinds = ["fixed", "custom", "noasset", "missing", "http", "js", "creds", "planned", "absent"];
const windowsKinds = ["fixed", "installer", "installer-wrong-tag", "installer-same-url", "exe-only", "renamed",
  "missing", "http", "js", "creds", "planned", "absent"];
const androidKinds = ["fixed", "custom", "noasset", "missing", "http", "js", "creds", "planned", "absent"];
const iosKinds = ["testflight", "appstore", "ipa", "wrong-host", "missing", "planned", "absent"];

function makeCase(label, kinds, extra = {}) {
  const tag = extra.tag ?? "v9.9.9";
  return {
    label,
    seed,
    tag,
    version: tag.slice(1),
    source_sha: extra.source_sha ?? "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
    assets_base: extra.assets_base,
    latest_url: extra.latest_url,
    kinds: { macos: kinds.macos ?? "absent", windows: kinds.windows ?? "absent",
      android: kinds.android ?? "absent", ios: kinds.ios ?? "absent" },
    entries: {
      macos: desktopEntry("macos", kinds.macos ?? "absent", tag),
      windows: windowsEntry(kinds.windows ?? "absent", tag),
      android: desktopEntry("android", kinds.android ?? "absent", tag),
      ios: iosEntry(kinds.ios ?? "absent", tag),
    },
  };
}

function expectedResolution(spec) {
  const expected = {};
  for (const name of ["macos", "windows", "android", "ios"]) {
    const entry = spec.entries[name];
    const released = Boolean(entry && entry.status === "released" && validHttps(entry.url)
      && (name !== "ios" || iosChannel(entry)));
    const assetName = released ? (entry.asset_name || entry.url.split("/").pop()) : undefined;
    const record = {
      status: released ? "released" : "planned",
      family: name === "android" || name === "ios" ? "rn" : "main",
      version: spec.version,
      tag: spec.tag,
      source_sha: spec.source_sha,
    };
    if (released) {
      record.url = entry.url;
      record.asset_name = assetName;
      if (name === "ios") record.channel = entry.channel;
      if (name === "windows") {
        record.installer_url = entry.installer_url === windowsInstallerUrl(spec.tag) && entry.installer_url !== entry.url
          ? entry.installer_url : undefined;
      }
    }
    expected[name] = record;
  }
  return expected;
}

// ── workspace helpers ────────────────────────────────────────────────────
let workspaceCounter = 0;
async function makeWorkspace(stripMobile = true) {
  const dir = path.join(tmpRoot, "w" + (workspaceCounter += 1));
  await mkdir(dir, { recursive: true });
  for (const item of inputs) await cp(path.join(repo, item), path.join(dir, item), { recursive: true });
  if (stripMobile) {
    // Release-resolution fixtures drive the main release for every platform;
    // the pinned RN channel is exercised by test-release-routing.mjs and the
    // validation control keeps the real default metadata untouched.
    const metadataFile = path.join(dir, "release-metadata.json");
    const metadata = JSON.parse(await readFile(metadataFile, "utf8"));
    delete metadata.mobile_release;
    await writeFile(metadataFile, JSON.stringify(metadata));
  }
  return dir;
}
async function writeScenarioMetadata(dir, spec, file = "scenario.json") {
  const target = path.join(dir, file);
  const metadata = {
    version: spec.version,
    tag: spec.tag,
    source_sha: spec.source_sha,
    repository: "https://github.com/a49a/clarora",
    platforms: Object.fromEntries(Object.entries(spec.entries)
      .filter(([, entry]) => entry !== undefined)
      .map(([name, entry]) => [name, entry])),
  };
  if (spec.assets_base !== undefined) metadata.assets_base = spec.assets_base;
  if (spec.latest_url !== undefined) metadata.latest_url = spec.latest_url;
  await writeFile(target, JSON.stringify(metadata));
  return target;
}
// Every child gets a clean release/analytics environment: a developer's Umami
// secrets or CI fetch switch must never leak into a fixture build.
function childEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of ["CI", "CLARORA_FETCH_RELEASE", "CLARORA_RELEASE_METADATA",
    "CLARORA_UMAMI_WEBSITE_ID", "CLARORA_UMAMI_SCRIPT_URL"]) delete env[key];
  return Object.assign(env, overrides);
}
function runBuild(dir, metadataFile) {
  return spawnSync(process.execPath, ["scripts/build.mjs"],
    { cwd: dir, env: childEnv({ CLARORA_RELEASE_METADATA: metadataFile }), encoding: "utf8" });
}
function checkDist(dir) {
  return spawnSync(process.execPath, ["scripts/check-site.mjs", "--dist"],
    { cwd: dir, env: childEnv(), encoding: "utf8" });
}
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const port = probe.address().port;
      probe.close(() => resolve(port));
    });
  });
}
function stopChild(proc) {
  return new Promise(resolve => {
    if (!proc || proc.exitCode !== null) return resolve();
    const timer = setTimeout(() => proc.kill("SIGKILL"), 5000);
    proc.once("exit", () => { clearTimeout(timer); resolve(); });
    proc.kill("SIGTERM");
  });
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function distMetadata(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "dist", "release-metadata.json"), "utf8"));
}
function distIndex(dir) {
  return fs.readFileSync(path.join(dir, "dist", "index.html"), "utf8");
}
function distConfig(dir) {
  const source = fs.readFileSync(path.join(dir, "dist", "config.js"), "utf8");
  const match = source.match(/window\.CLARORA_SITE = (\{[\s\S]*\});/);
  if (!match) throw new Error("dist/config.js is not a CLARORA_SITE assignment");
  return JSON.parse(match[1]);
}
function card(html, name) {
  return html.split(`id="download-${name}">`)[1]?.split("</article>")[0] ?? "";
}
function normalized(value) {
  const record = {
    status: value.status,
    family: value.family,
    version: value.version,
    tag: value.tag,
    source_sha: value.source_sha,
  };
  // Planned entries inherit asset_name/requirements from the local fallback;
  // the property only constrains the resolved download surface.
  if (value.status === "released") {
    if (value.url !== undefined) record.url = value.url;
    if (value.asset_name !== undefined) record.asset_name = value.asset_name;
    if (value.installer_url !== undefined) record.installer_url = value.installer_url;
    if (value.channel !== undefined) record.channel = value.channel;
  }
  return record;
}

// ── generated release-resolution matrix ─────────────────────────────────
async function releaseMatrix() {
  const cases = [
    makeCase("all-valid", { macos: "fixed", windows: "fixed", android: "fixed", ios: "testflight" }),
    makeCase("zero-released", { macos: "planned", windows: "missing", android: "js", ios: "ipa" }),
    makeCase("macos-only", { macos: "fixed" }),
    makeCase("windows-installer-only", { windows: "installer" }),
    makeCase("windows-exe-only", { windows: "exe-only" }),
    makeCase("android-only", { android: "fixed" }),
    makeCase("ios-testflight-only", { ios: "testflight" }),
    makeCase("ios-appstore-only", { ios: "appstore" }),
    makeCase("custom-base", { macos: "custom", windows: "fixed", android: "custom", ios: "testflight" },
      { assets_base: "https://cdn.example.test/releases/download/v9.9.9", latest_url: "https://example.test/releases/v9.9.9" }),
  ];
  // Generated combinations: keep macOS usable in most cases so successful
  // resolution is exercised, while still sampling every invalid/degrade kind.
  for (let index = 0; index < 20; index += 1) {
    const macos = index % 6 === 0 ? pick(macosKinds) : pick(["fixed", "custom", "noasset"]);
    cases.push(makeCase(`generated-${index}`, {
      macos,
      windows: pick(windowsKinds),
      android: pick(androidKinds),
      ios: pick(iosKinds),
    }));
  }

  for (const spec of cases) {
    const dir = await makeWorkspace();
    try {
      const metadataFile = await writeScenarioMetadata(dir, spec);
      const build = runBuild(dir, metadataFile);
      const expected = expectedResolution(spec);
      const released = Object.values(expected).filter(entry => entry.status === "released");
      if (released.length === 0) {
        if (build.status === 0) throw new Error("build accepted a release set with nowhere to download");
        if (!build.stderr.includes("没有任何 released 平台")) throw new Error("missing zero-release failure: " + build.stderr);
        pass(`release matrix: ${spec.label} (zero released fails closed)`);
        continue;
      }
      if (build.status !== 0) throw new Error("build failed: " + (build.stderr || build.stdout));
      const check = checkDist(dir);
      if (check.status !== 0) throw new Error("check-site --dist failed: " + (check.stdout + check.stderr));
      const actual = distMetadata(dir);
      for (const name of Object.keys(expected)) {
        const want = normalized(expected[name]);
        const got = normalized(actual.platforms[name]);
        if (JSON.stringify(want) !== JSON.stringify(got)) {
          throw new Error(`${name} resolved ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
        }
      }
      const expectedBase = spec.assets_base ?? fixedUrl(spec.tag, "").replace(/\/$/, "");
      if (actual.assets_base !== expectedBase) throw new Error(`assets_base ${actual.assets_base} != ${expectedBase}`);
      const expectedLatest = spec.latest_url ?? `https://github.com/a49a/clarora/releases/tag/${spec.tag}`;
      if (actual.latest_url !== expectedLatest) throw new Error(`latest_url ${actual.latest_url} != ${expectedLatest}`);
      if (actual.version !== spec.version || actual.tag !== spec.tag || actual.source_sha !== spec.source_sha) {
        throw new Error("resolved identity drifted from the selected release");
      }
      const html = distIndex(dir);
      if (/releases\/latest\/download\//.test(html)) throw new Error("rendered a latest download link");
      if (!html.includes(escapeHtml(expectedLatest))) throw new Error("version-details link missing from rendered page");
      for (const [name, entry] of Object.entries(expected)) {
        const section = card(html, name);
        if (entry.status === "released") {
          const version = `${entry.version}${entry.family === "rn" ? " RN" : ""}`;
          const badge = name === "ios" ? "渠道已开放" : "可下载";
          if (!section.includes(`${version} ${badge}`)) throw new Error(`${name} is missing its released badge`);
          const primary = entry.installer_url ?? entry.url;
          if (!section.includes(`href="${escapeHtml(primary)}"`)) throw new Error(`${name} primary link is not the resolved URL`);
          if (name === "windows" && entry.installer_url) {
            if (!section.includes(`data-windows-installer href="${escapeHtml(entry.installer_url)}"`)) {
              throw new Error("windows installer entry missing");
            }
            if (!section.includes(`data-download="windows" href="${escapeHtml(entry.url)}"`)) {
              throw new Error("windows portable ZIP sibling missing");
            }
          }
        } else {
          if (!section.includes(`data-download="${name}" href="./guide.html#install-${name}"`)) {
            throw new Error(`${name} planned card does not point at its install guide`);
          }
          if (/releases\/download\//.test(section)) throw new Error(`${name} planned card exposes a package link`);
        }
      }
      const config = distConfig(dir);
      for (const name of Object.keys(expected)) {
        const entry = expected[name];
        const rendered = config.downloads[name];
        if (entry.status === "released") {
          const want = { url: entry.url, version: entry.version, tag: entry.tag, family: entry.family };
          if (entry.channel) want.channel = entry.channel;
          if (JSON.stringify(rendered) !== JSON.stringify(want)) {
            throw new Error(`config.js ${name} = ${JSON.stringify(rendered)}, expected ${JSON.stringify(want)}`);
          }
        } else if (rendered !== null) {
          throw new Error(`config.js ${name} should be null for planned platforms`);
        }
      }
      pass(`release matrix: ${spec.label}`);
    } catch (error) {
      fail("release matrix: " + spec.label, error.message + "\ncase=" + JSON.stringify(spec));
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}

// ── fetch path: assets_base/latest_url/source_sha must follow the release ─
async function fetchPath() {
  const tags = ["v0.4.0", "v1.2.3", "v9.9.9", "v10.0.0"];
  const sha = "9f8e7d6c5b4a3210fedcba9876543210fedcba98";
  for (const tag of tags) {
    const dir = await makeWorkspace();
    try {
      const runner = `
        const tag = ${JSON.stringify(tag)};
        const repoUrl = "https://github.com/a49a/clarora";
        const sha = ${JSON.stringify(sha)};
        const asset = name => ({ name, browser_download_url: repoUrl + "/releases/download/" + tag + "/" + name });
        const assets = [asset("Clarora-macos-arm64.dmg"), asset("Clarora-windows-x64.zip")];
        globalThis.fetch = async input => {
          const href = String(input);
          if (href.includes("/releases/latest")) return Response.json({
            tag_name: tag, name: "Clarora " + tag, html_url: repoUrl + "/releases/tag/" + tag,
            draft: false, prerelease: false, target_commitish: "master", assets,
          });
          if (href.includes("/commits/" + tag)) return Response.json({ sha });
          return new Response("{}", { status: 404 });
        };
        delete process.env.CLARORA_RELEASE_METADATA;
        delete process.env.CI;
        process.env.CLARORA_FETCH_RELEASE = "1";
        const { buildSite } = await import("./scripts/build.mjs");
        await buildSite();
      `;
      await writeFile(path.join(dir, "fetch-fixture.mjs"), runner);
      const build = spawnSync(process.execPath, ["fetch-fixture.mjs"], { cwd: dir, encoding: "utf8", env: childEnv() });
      if (build.status !== 0) throw new Error("fetch build failed: " + (build.stderr || build.stdout));
      const check = checkDist(dir);
      if (check.status !== 0) throw new Error("fetch postbuild failed: " + (check.stdout + check.stderr));
      const meta = distMetadata(dir);
      const version = tag.slice(1);
      const assetsBase = `https://github.com/a49a/clarora/releases/download/${tag}`;
      const latestUrl = `https://github.com/a49a/clarora/releases/tag/${tag}`;
      if (meta.version !== version || meta.tag !== tag) throw new Error(`identity ${meta.version}/${meta.tag} != ${version}/${tag}`);
      if (meta.source_sha !== sha) throw new Error(`source_sha must come from the tag commit, got ${meta.source_sha}`);
      if (meta.assets_base !== assetsBase) throw new Error(`assets_base ${meta.assets_base} != ${assetsBase}`);
      if (meta.latest_url !== latestUrl) throw new Error(`latest_url ${meta.latest_url} != ${latestUrl}`);
      if (!meta.latest_url.includes("/releases/tag/")) throw new Error("latest_url is missing the /tag/ segment");
      const html = distIndex(dir);
      if (!html.includes(`${version} 可下载`) || !html.includes(latestUrl)) throw new Error("rendered release link drifted from fetched metadata");
      if (/releases\/latest\/download\//.test(html)) throw new Error("fetched release rendered a latest download link");
      pass(`fetch path: ${tag} updates assets_base/latest_url/source_sha`);
    } catch (error) {
      fail("fetch path: " + tag, error.message);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}

// ── dev preview must serve the production render (no tokens) ─────────────
async function launchPreview(dir, metadataFile) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const port = await freePort();
    const proc = spawn(process.execPath, ["scripts/serve.mjs"],
      { cwd: dir, stdio: ["ignore", "ignore", "pipe"], env: childEnv({ PORT: String(port), CLARORA_RELEASE_METADATA: metadataFile }) });
    let stderr = "";
    proc.stderr.on("data", chunk => { stderr += chunk; });
    let ready = false;
    for (let poll = 0; poll < 60 && !ready && proc.exitCode === null; poll += 1) {
      try { ready = (await fetch(`http://127.0.0.1:${port}/`)).status === 200; }
      catch { await sleep(100); }
    }
    if (ready) return { proc, port };
    await stopChild(proc);
    if (attempt === 1) throw new Error("preview server did not start: " + stderr);
  }
  throw new Error("preview server did not start");
}
async function previewPipeline() {
  const versions = ["7.7.7", "8.8.8"];
  for (const version of versions) {
    const dir = await makeWorkspace();
    let proc;
    try {
      const tag = "v" + version;
      const spec = makeCase("preview", { macos: "fixed", windows: "fixed", android: "planned", ios: "absent" }, { tag });
      const metadataFile = await writeScenarioMetadata(dir, spec);
      const started = await launchPreview(dir, metadataFile);
      proc = started.proc;
      const files = ["index.html", "index.es.html", "guide.html", "guide.es.html"];
      const pages = await Promise.all(files.map(file => fetch(`http://127.0.0.1:${started.port}/${file}`)));
      if (!pages.every(response => response.ok)) throw new Error("preview did not serve every page");
      const bodies = await Promise.all(pages.map(response => response.text()));
      for (const [index, body] of bodies.entries()) {
        if (/__[A-Z_]+__/.test(body)) throw new Error(`${files[index]} still contains a build token`);
        if (!body.includes(`v${version}`)) throw new Error(`${files[index]} does not show the preview release`);
      }
      if (!bodies[0].includes(`${version} 可下载`) || !bodies[1].includes(`${version} Disponible`)) {
        throw new Error("preview download badges do not match the generated release");
      }
      pass(`preview pipeline: v${version} renders without tokens`);
    } catch (error) {
      fail("preview pipeline: v" + version, error.message);
    } finally {
      await stopChild(proc);
      await rm(dir, { recursive: true, force: true });
    }
  }
}

// ── validation must fail closed for corrupt source and corrupt dist ──────
async function validationMatrix() {
  const sourceMutations = [
    { name: "missing anchor", file: "index.html", expect: "站内锚点失效",
      mutate: source => source.replace("</body>", '<a href="#property-missing">x</a></body>') },
    { name: "duplicate id", file: "guide.html", expect: "重复 id",
      mutate: source => source.replace('<section class="guide-chapter" id="install"',
        '<span id="quick-start"></span><section class="guide-chapter" id="install"') },
    { name: "missing local asset", file: "guide.html", expect: "本地资源不存在",
      mutate: source => source.replaceAll("./media/first-listen.mp3", "./media/property-missing.mp3") },
    { name: "stale credential claim", file: "index.html", expect: "凭证表述过时",
      mutate: source => source.replace("</body>", "<p>凭证只存本机应用数据库</p></body>") },
    { name: "metadata assets_base", file: "release-metadata.json", expect: "assets_base",
      mutate: source => { const meta = JSON.parse(source); meta.assets_base = "https://github.com/a49a/clarora/releases/download/v0.0.1"; return JSON.stringify(meta); } },
    { name: "guide reviewed date", file: "guide-meta.json", expect: "reviewed 日期非法",
      mutate: source => { const meta = JSON.parse(source); meta.reviewed = "not-a-date"; return JSON.stringify(meta); } },
    { name: "guide version", file: "guide-meta.json", expect: "guide-meta version 非法",
      mutate: source => { const meta = JSON.parse(source); meta.version = "latest"; return JSON.stringify(meta); } },
  ];

  {
    // Keep the repository's real default metadata (including the pinned RN
    // channel) so the control proves the shipped source passes as-is.
    const dir = await makeWorkspace(false);
    try {
      const clean = spawnSync(process.execPath, ["scripts/check-site.mjs"],
        { cwd: dir, env: childEnv(), encoding: "utf8" });
      if (clean.status !== 0) throw new Error("clean source check failed: " + (clean.stdout + clean.stderr));
      pass("validation: clean source passes (control)");
    } catch (error) {
      fail("validation: clean source control", error.message);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  for (const mutation of sourceMutations) {
    const dir = await makeWorkspace(false);
    try {
      const file = path.join(dir, mutation.file);
      const original = await readFile(file, "utf8");
      const mutated = mutation.mutate(original);
      if (mutated === original) throw new Error("mutation did not apply");
      await writeFile(file, mutated);
      const result = spawnSync(process.execPath, ["scripts/check-site.mjs"],
        { cwd: dir, env: childEnv(), encoding: "utf8" });
      if (result.status === 0) throw new Error("checker exited zero");
      if (!(result.stderr + result.stdout).includes(mutation.expect)) {
        throw new Error(`expected "${mutation.expect}" in output, got: ${result.stderr || result.stdout}`);
      }
      pass(`validation: ${mutation.name} fails closed`);
    } catch (error) {
      fail("validation: " + mutation.name, error.message);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  const distMutations = [
    { name: "dist latest link", file: "dist/index.html", expect: "固定版本",
      mutate: source => source.replace("https://github.com/a49a/clarora/releases/download/v9.9.9/",
        "https://github.com/a49a/clarora/releases/latest/download/") },
    { name: "dist unfilled token", file: "dist/index.html", expect: "未填充令牌",
      mutate: source => source.replace("v9.9.9", "__SITE_VERSION__") },
  ];
  for (const mutation of distMutations) {
    const dir = await makeWorkspace();
    try {
      const spec = makeCase("dist-control", { macos: "fixed", windows: "fixed" });
      const metadataFile = await writeScenarioMetadata(dir, spec);
      const build = runBuild(dir, metadataFile);
      if (build.status !== 0) throw new Error("control build failed: " + (build.stderr || build.stdout));
      const clean = checkDist(dir);
      if (clean.status !== 0) throw new Error("clean dist check failed: " + (clean.stdout + clean.stderr));
      const file = path.join(dir, mutation.file);
      const original = await readFile(file, "utf8");
      const mutated = mutation.mutate(original);
      if (mutated === original) throw new Error("mutation did not apply");
      await writeFile(file, mutated);
      const result = checkDist(dir);
      if (result.status === 0) throw new Error("checker exited zero");
      if (!(result.stderr + result.stdout).includes(mutation.expect)) {
        throw new Error(`expected "${mutation.expect}" in output, got: ${result.stderr || result.stdout}`);
      }
      pass(`validation: ${mutation.name} fails closed`);
    } catch (error) {
      fail("validation: " + mutation.name, error.message);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  {
    const dir = await makeWorkspace();
    try {
      const spec = makeCase("dist-meta", { macos: "fixed", windows: "fixed" });
      const metadataFile = await writeScenarioMetadata(dir, spec);
      const build = runBuild(dir, metadataFile);
      if (build.status !== 0) throw new Error("control build failed: " + (build.stderr || build.stdout));
      await rm(path.join(dir, "dist", "release-metadata.json"));
      const result = checkDist(dir);
      if (result.status === 0) throw new Error("checker exited zero");
      if (!(result.stderr + result.stdout).includes("dist 缺少 release-metadata.json")) {
        throw new Error("missing dist metadata was not reported: " + (result.stderr || result.stdout));
      }
      pass("validation: missing dist release-metadata fails closed");
    } catch (error) {
      fail("validation: missing dist release-metadata", error.message);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
}

// ── source policy invariants (docs links, credential wording) ────────────
async function sourcePolicies() {
  const pages = ["index.html", "index.es.html", "guide.html", "guide.es.html"];
  try {
    for (const page of pages) {
      const source = await readFile(path.join(repo, page), "utf8");
      const badBranch = source.match(/https:\/\/github\.com\/a49a\/clarora\/(?:blob|tree)\/(master|main)(?:\/|")/);
      if (badBranch) throw new Error(`${page} links a platform doc through ${badBranch[1]} instead of HEAD`);
      const stale = /凭证只存本机应用数据库|凭证仅保存在本机应用数据库|凭证在 macOS \/ Windows 保存在系统凭证保险库/.test(source);
      if (stale) throw new Error(`${page} still asserts the superseded storage claim`);
    }
    pass("source policies: platform docs use HEAD and no stale credential claim");
  } catch (error) {
    fail("source policies", error.message);
  }
}

async function main() {
  console.log(`Property release matrix: seed=${seed}, tmp=${tmpRoot}`);
  await sourcePolicies();
  await releaseMatrix();
  await fetchPath();
  await previewPipeline();
  await validationMatrix();
  console.log(`\n${passed} property cases passed, ${failures} failed`);
  if (failures > 0) process.exitCode = 1;
}

try {
  await main();
} finally {
  await rm(tmpRoot, { recursive: true, force: true });
}
