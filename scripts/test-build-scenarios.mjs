// 官网构建场景矩阵:在隔离副本中以受控 fixture 驱动真实构建管线,
// 覆盖发布元数据文件、GitHub API、缺包降级、资产改名、自定义 URL、
// 联网失败回退与开发预览。用法:npm run test:build
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SITE_INPUTS as inputs } from "./test-helpers.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
const pass = name => console.log(`✓ ${name}`);
const fail = (name, detail) => { failures += 1; console.error(`✗ ${name}${detail ? `:${detail}` : ""}`); };

async function makeWorkspace() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "clarora-site-"));
  for (const item of inputs) await cp(path.join(repo, item), path.join(dir, item), { recursive: true });
  // Keep the existing single-release schema fixtures independent of the pinned
  // production RN channel. The split-channel builds have their own E2E matrix.
  const metadataFile = path.join(dir, "release-metadata.json");
  const metadata = JSON.parse(await readFile(metadataFile, "utf8"));
  delete metadata.mobile_release;
  metadata.platforms.macos.status = "released";
  metadata.platforms.windows.status = "released";
  await writeFile(metadataFile, JSON.stringify(metadata));
  return dir;
}

function buildMetadataFile(dir, platforms) {
  const file = path.join(dir, "scenario-metadata.json");
  const metadata = {
    version: "9.9.9",
    tag: "v9.9.9",
    source_sha: "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b",
    repository: "https://github.com/a49a/clarora",
    assets_base: "https://github.com/a49a/clarora/releases/download/v9.9.9",
    latest_url: "https://github.com/a49a/clarora/releases/tag/v9.9.9",
    platforms,
  };
  fs.writeFileSync(file, JSON.stringify(metadata));
  return file;
}

const MACOS_RELEASE = { status: "released", arch: "arm64", asset_name: "Clarora-macos-arm64.dmg", url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-macos-arm64.dmg" };

async function buildWithMetadataFile(dir, platforms, env = {}) {
  const file = buildMetadataFile(dir, platforms);
  return spawnSync(process.execPath, ["scripts/build.mjs"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, CLARORA_SKIP_MIRRORS: "1", CLARORA_CF_ANALYTICS_TOKEN: "", CLARORA_UMAMI_WEBSITE_ID: "", CLARORA_UMAMI_SCRIPT_URL: "", ...env, CLARORA_RELEASE_METADATA: file },
  });
}

// GitHub API fixture:子进程内先替换全局 fetch 再调用 buildSite。
const FIXTURE_RUNNER = `
const ALL = [
  { name: "Clarora-macos-arm64.dmg", browser_download_url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-macos-arm64.dmg" },
  { name: "Clarora-windows-x64.zip", browser_download_url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-windows-x64.zip" },
];
const mode = process.env.FIX_ASSETS;
const installer = { name: "Clarora-windows-x64-setup-unsigned.exe", browser_download_url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-windows-x64-setup-unsigned.exe" };
if (mode === "channel" || mode === "bad-source") ALL.push({name: "release-metadata.json", browser_download_url: "https://github.com/a49a/clarora/releases/download/v9.9.9/release-metadata.json"});
if (mode === "mobile") ALL.push({name: "Clarora-android.apk", browser_download_url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-android.apk"});
const assets = mode === "installer-only" ? [ALL[0], installer]
  : mode === "installer-and-zip" ? [...ALL, installer]
  : mode === "macos-only" ? ALL.slice(0, 1) : mode === "windows-only" ? ALL.slice(1) : mode === "none" ? [] : ALL;
const commitsFail = process.env.FIX_COMMITS_FAIL === "1";
const mobileFail = process.env.FIX_MOBILE_FAIL === "1";
globalThis.fetch = async (url, options = {}) => {
  const u = String(url);
  if (u.startsWith("https://api.github.com/")) {
    const headers = options.headers ?? {};
    if (headers.Authorization !== "Bearer fixture-token" || headers.Accept !== "application/vnd.github+json" || !headers["User-Agent"]) {
      throw new Error("GitHub API request missing authorization/accept/user-agent: " + u);
    }
  }
  if (u.endsWith("/release-metadata.json")) {
    if (options.headers?.Authorization) throw new Error("release metadata asset fetch must not send Authorization");
    return {ok: true, json: async () => ({
    version: "9.9.9", tag: "v9.9.9", source_sha: mode === "bad-source" ? "1234567" : "9f8e7d6c5b4a3210fedcba9876543210fedcba98",
    platforms: {ios: {status: "released", channel: "testflight", url: "https://testflight.apple.com/join/AbCd1234"}},
  })};
  }
  if (mobileFail && u.includes("/releases/tags/v0.2.1")) return { ok: false, status: 500, json: async () => ({}) };
  if (u.includes("/releases/latest")) return { ok: true, status: 200, json: async () => ({
    tag_name: "v9.9.9", html_url: "https://github.com/a49a/clarora/releases/tag/v9.9.9",
    draft: false, prerelease: false, assets,
  }) };
  if (u.includes("/commits/v9.9.9") && !commitsFail) return { ok: true, status: 200, json: async () => ({ sha: "9f8e7d6c5b4a3210fedcba9876543210fedcba98" }) };
  return { ok: false, status: 404, json: async () => ({}) };
};
delete process.env.CLARORA_RELEASE_METADATA;
process.env.CLARORA_FETCH_RELEASE = "1";
const { buildSite } = await import("./scripts/build.mjs");
await buildSite();
`;
const ALL_ASSETS = [
  { name: "Clarora-macos-arm64.dmg", browser_download_url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-macos-arm64.dmg" },
  { name: "Clarora-windows-x64.zip", browser_download_url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-windows-x64.zip" },
];

function buildWithApiFixture(dir, mode, commitsFail = false, env = {}) {
  const assets = mode === "macos-only" ? ALL_ASSETS.slice(0, 1) : mode === "windows-only" ? ALL_ASSETS.slice(1) : mode === "none" ? [] : ALL_ASSETS;
  fs.writeFileSync(path.join(dir, "fixture-runner.mjs"), FIXTURE_RUNNER);
  return spawnSync(process.execPath, ["fixture-runner.mjs"], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, FIX_ASSETS: mode, FIX_COMMITS_FAIL: commitsFail ? "1" : "0", CLARORA_GITHUB_TOKEN: "fixture-token", ...env },
  });
}

function checkDist(dir) {
  return spawnSync(process.execPath, ["scripts/check-site.mjs", "--dist"], { cwd: dir, encoding: "utf8" });
}

const distMetadata = dir => JSON.parse(fs.readFileSync(path.join(dir, "dist", "release-metadata.json"), "utf8"));
const distIndex = dir => fs.readFileSync(path.join(dir, "dist", "index.html"), "utf8");

// ── 场景执行 ──
async function main() {
  {
    const dir = await makeWorkspace();
    try {
      const metadata = JSON.parse(await readFile(path.join(repo, "release-metadata.json"), "utf8"));
      await writeFile(path.join(dir, "release-metadata.json"), JSON.stringify(metadata));
      const mac = metadata.platforms.macos;
      const android = metadata.mobile_release.platforms.android;
      const installer = metadata.platforms.windows.installer_url;
      const releases = {
        [metadata.tag]: [mac.url, installer],
        [metadata.mobile_release.tag]: [android.url],
      };
      const mirror = (platform, tag, official, address) => ({
        platform, tag, asset: official.split("/").at(-1), url: address,
      });
      const valid = [
        mirror("macos", metadata.tag, mac.url, "https://mirror.example.test/clarora.dmg"),
        mirror("windows", metadata.tag, installer, "https://mirror.example.test/clarora.exe"),
        mirror("android", metadata.mobile_release.tag, android.url, "https://mirror.example.test/clarora.apk"),
      ];
      const invalid = ["https://mirror.example.test/bad.dmg", "https://mirror.example.test/stale.dmg",
        "http://mirror.example.test/insecure.dmg", "https://mirror.example.test/redirect.dmg"];
      await writeFile(path.join(dir, "download-mirrors.json"), JSON.stringify([
        ...valid, valid[0],
        ...invalid.map((url, index) => mirror("macos", index === 1 ? "v0.0.1" : metadata.tag, mac.url, url)),
      ]));
      const fixture = `
        import assert from "node:assert/strict";
        import { createHash } from "node:crypto";
        const artifact = "same package bytes";
        const tags = ${JSON.stringify(releases)};
        const allowed = ${JSON.stringify(valid.map(entry => entry.url))};
        const attempts = new Map();
        globalThis.fetch = async (url, options) => {
          const href = String(url);
          attempts.set(href, (attempts.get(href) ?? 0) + 1);
          if (href.startsWith("https://api.github.com/repos/a49a/clarora/releases/tags/")) {
            assert.equal(options.headers.Authorization, "Bearer fixture-token");
            assert.equal(options.redirect, "error");
            const tag = href.split("/").at(-1);
            return Response.json({ tag_name: tag, assets: tags[tag].map(official => ({
              browser_download_url: official,
              size: Buffer.byteLength(artifact),
              digest: "sha256:" + createHash("sha256").update(artifact).digest("hex"),
            })) });
          }
          assert.equal(options.headers, undefined);
          if (allowed.includes(href)) return new Response(artifact);
          if (href === ${JSON.stringify(invalid[0])}) return new Response(artifact.toUpperCase());
          if (href === ${JSON.stringify(invalid[3])}) {
            assert.equal(options.redirect, "error");
            throw new Error("redirect fixture");
          }
          throw new Error("unexpected fetch " + href);
        };
        delete process.env.CI;
        delete process.env.CLARORA_FETCH_RELEASE;
        delete process.env.CLARORA_RELEASE_METADATA;
        process.env.CLARORA_GITHUB_TOKEN = "fixture-token";
        const { buildSite } = await import("./scripts/build.mjs");
        await buildSite();
        assert(allowed.every(href => attempts.get(href) === 1));
        assert.equal(attempts.get(${JSON.stringify(invalid[3])}), 1);
      `;
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", fixture], { cwd: dir, encoding: "utf8" });
      if (result.status !== 0) fail("备用下载构建", result.stderr);
      else {
        const check = checkDist(dir);
        const cn = distIndex(dir);
        const es = await readFile(path.join(dir, "dist", "index.es.html"), "utf8");
        const robots = await readFile(path.join(dir, "dist", "robots.txt"), "utf8");
        const sitemap = await readFile(path.join(dir, "dist", "sitemap.xml"), "utf8");
        const promotedPrimary = cn.includes(`data-download="macos" data-download-source="mirror" href="${valid[0].url}"`)
          && cn.includes(`data-download-official="macos" href="${mac.url}"`)
          && cn.includes(`data-windows-installer data-download-source="mirror" href="${valid[1].url}"`)
          && cn.includes(`data-windows-installer-official href="${installer}"`)
          && cn.includes(`data-download="android" data-download-source="mirror" href="${valid[2].url}"`)
          && cn.includes(`data-download-official="android" href="${android.url}"`)
          && cn.includes("（第三方大陆加速镜像）") && cn.includes("<summary>校验信息（SHA-256）</summary>")
          && cn.includes("第三方镜像，并非 GitHub 官方源") && cn.includes("Windows SmartScreen");
        if (check.status === 0 && promotedPrimary
          && valid.every(({ url }) => cn.split(url).length === 2 && !es.includes(url))
          && !es.includes("data-download-official")
          && invalid.every(url => !cn.includes(url)) && cn.includes("SHA-256")
          && robots.includes("Sitemap:") && sitemap.includes("<urlset") && sitemap.includes("guide.es.html")
          && result.stderr.includes("备用文件与发行资产不一致") && !result.stderr.includes("unexpected fetch")) {
          pass("中文主按钮优先大陆加速、外露 GitHub 官方链接、折叠 SHA-256，西语保持官方直链");
        } else fail("大陆加速主链/官方外露/校验折叠未按预期渲染", result.stderr + check.stderr);
      }
      // Verify prefix template mirror expansion matches all released desktop & mobile assets.
      await writeFile(path.join(dir, "download-mirrors.json"), JSON.stringify([{ prefix: "https://prefix.example.test/" }]));
      const winUrl = metadata.platforms.windows.url;
      const prefixExpected = [
        `https://prefix.example.test/${mac.url}`,
        `https://prefix.example.test/${installer}`,
        `https://prefix.example.test/${winUrl}`,
        `https://prefix.example.test/${android.url}`,
      ];
      const prefixFixture = `
        import { createHash } from "node:crypto";
        const artifact = "prefix package bytes";
        const tags = ${JSON.stringify({
          [metadata.tag]: [mac.url, installer, winUrl],
          [metadata.mobile_release.tag]: [android.url],
        })};
        const expected = ${JSON.stringify(prefixExpected)};
        globalThis.fetch = async (url) => {
          const href = String(url);
          if (href.startsWith("https://api.github.com/repos/a49a/clarora/releases/tags/")) {
            const tag = href.split("/").at(-1);
            return Response.json({ tag_name: tag, assets: tags[tag].map(official => ({
              browser_download_url: official,
              size: Buffer.byteLength(artifact),
              digest: "sha256:" + createHash("sha256").update(artifact).digest("hex"),
            })) });
          }
          if (expected.includes(href)) return new Response(artifact);
          throw new Error("unexpected fetch " + href);
        };
        delete process.env.CI;
        delete process.env.CLARORA_FETCH_RELEASE;
        delete process.env.CLARORA_RELEASE_METADATA;
        delete process.env.CLARORA_SKIP_MIRRORS;
        const { buildSite } = await import("./scripts/build.mjs");
        await buildSite();
      `;
      const prefixRun = spawnSync(process.execPath, ["--input-type=module", "-e", prefixFixture], { cwd: dir, encoding: "utf8" });
      if (prefixRun.status !== 0) fail("前缀镜像构建", prefixRun.stderr);
      else {
        const check = checkDist(dir);
        const cn = distIndex(dir);
        const windowsOfficialRow = cn.includes('class="download-official-row"')
          && cn.includes(`data-windows-installer-official href="${installer}"`)
          && cn.includes(`data-download-official="windows" href="${winUrl}"`);
        if (check.status === 0 && windowsOfficialRow && prefixExpected.every(url => cn.includes(url))) {
          pass("前缀模板镜像自动展开 4 个平台资产为主链、保留官方直链并校验 SHA-256");
        } else fail("前缀模板镜像未全部渲染", prefixRun.stderr + check.stderr);
      }
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  // Exercise all static pages deployed by GitHub Pages.
  {
    const dir = await makeWorkspace();
    try {
      const websiteId = "abcd1234-0000-4000-8000-123456789abc";
      const scriptUrl = "https://analytics.example.test/script.js";
      const platforms = {
        macos: MACOS_RELEASE,
        windows: {
          status: "released",
          asset_name: "Clarora-windows-x64.zip",
          url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-windows-x64.zip",
          installer_url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-windows-x64-setup-unsigned.exe",
        },
      };
      const pages = () => ["index.html", "index.es.html", "guide.html", "guide.es.html"]
        .map(file => fs.readFileSync(path.join(dir, "dist", file), "utf8"));
      const disabled = await buildWithMetadataFile(dir, platforms, { CLARORA_UMAMI_SCRIPT_URL: scriptUrl });
      if (disabled.status === 0 && pages().every(page => !/UMAMI_|data-umami-event|data-website-id|analytics-notice/.test(page))) {
        pass("访问统计未启用时，首页与手册不加载统计脚本");
      } else fail("访问统计未启用时仍有统计标记", disabled.stderr);

      const enabled = await buildWithMetadataFile(dir, platforms, {
        CLARORA_UMAMI_WEBSITE_ID: websiteId, CLARORA_UMAMI_SCRIPT_URL: scriptUrl,
      });
      if (enabled.status === 0) {
        const bothPagesTracked = pages().every(page => page.includes('src="' + scriptUrl + '"') &&
          page.includes('data-website-id="' + websiteId + '"') && page.includes('data-exclude-search="true"') &&
          page.includes('data-exclude-hash="true"') && page.includes('data-do-not-track="true"') &&
          page.includes('data-domains="clarora.frostfall.cc"') && page.includes('class="analytics-notice"'));
        const sameEvents = pages().slice(0, 2).every(page =>
          [...page.matchAll(/data-umami-event="([^"]+)"/g)].map(match => match[1]).join(",")
            === "download-macos,download-windows-installer,download-windows");
        if (bothPagesTracked && sameEvents) {
          pass("访问统计启用后，首页、手册与实际下载入口均已接入");
        } else fail("访问统计页面或下载事件配置不完整");
      } else fail("启用访问统计构建失败", enabled.stderr);

      const invalid = await buildWithMetadataFile(dir, platforms, {
        CLARORA_UMAMI_WEBSITE_ID: websiteId, CLARORA_UMAMI_SCRIPT_URL: "javascript:alert(1)",
      });
      if (invalid.status !== 0 && invalid.stderr.includes("CLARORA_UMAMI_SCRIPT_URL")) pass("非法统计脚本地址被拒绝");
      else fail("非法统计脚本地址未被拒绝", invalid.stderr);

      const cfToken = "0123456789ABCDEF0123456789abcdef";
      const cfLower = cfToken.toLowerCase();
      const cfEnabled = await buildWithMetadataFile(dir, platforms, {
        CLARORA_CF_ANALYTICS_TOKEN: cfToken,
        CLARORA_UMAMI_WEBSITE_ID: websiteId,
        CLARORA_UMAMI_SCRIPT_URL: scriptUrl,
      });
      if (cfEnabled.status === 0 && pages().every(page =>
        page.includes('src="https://static.cloudflareinsights.com/beacon.min.js"') &&
        page.includes(`data-cf-beacon='{"token":"${cfLower}"}'`) &&
        page.includes("Cloudflare Web Analytics") &&
        !/data-umami-event|data-website-id/.test(page))) {
        pass("Cloudflare Web Analytics 启用后规范化小写 token、优先于 Umami 且无双重计数");
      } else fail("Cloudflare Web Analytics 配置不完整", cfEnabled.stderr);

      const cfInvalid = await buildWithMetadataFile(dir, platforms, { CLARORA_CF_ANALYTICS_TOKEN: "not-a-valid-token" });
      if (cfInvalid.status !== 0 && cfInvalid.stderr.includes("CLARORA_CF_ANALYTICS_TOKEN")) pass("非法 Cloudflare token 被拒绝");
      else fail("非法 Cloudflare token 未被拒绝", cfInvalid.stderr);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  // Mobile failures are defined in the release plan: missing asset, invalid URL,
  // IPA masquerading as a channel, unavailable channel, and channel success.
  for (const scenario of [
    {name: "Android APK", platforms: {android: {status: "released", asset_name: "Clarora-android.apk", url: "https://example.com/Clarora-android.apk"}}, android: "released", ios: "planned"},
    {name: "TestFlight", platforms: {ios: {status: "released", channel: "testflight", url: "https://testflight.apple.com/join/AbCd1234"}}, android: "planned", ios: "released", label: "加入 TestFlight", spanishLabel: "Unirse a TestFlight"},
    {name: "App Store", platforms: {ios: {status: "released", channel: "app-store", url: "https://apps.apple.com/cn/app/clarora/id123456789"}}, android: "planned", ios: "released", label: "前往 App Store", spanishLabel: "Ir a App Store"},
    {name: "invalid APK URL", platforms: {android: {status: "released", url: "javascript:alert(1)"}}, android: "planned", ios: "planned"},
    {name: "IPA is not a public channel", platforms: {ios: {status: "released", url: "https://example.com/Clarora.ipa"}}, android: "planned", ios: "planned"},
    {name: "channel missing URL", platforms: {ios: {status: "released", channel: "testflight"}}, android: "planned", ios: "planned"},
    {name: "channel not open", platforms: {ios: {status: "planned", channel: "testflight", url: "https://testflight.apple.com/join/AbCd1234"}}, android: "planned", ios: "planned"},
  ]) {
    const dir = await makeWorkspace();
    try {
      const build = await buildWithMetadataFile(dir, {macos: MACOS_RELEASE, ...scenario.platforms});
      const check = checkDist(dir);
      const meta = distMetadata(dir);
      const html = distIndex(dir);
      const spanishHtml = fs.readFileSync(path.join(dir, "dist", "index.es.html"), "utf8");
      const ok = build.status === 0 && check.status === 0 && meta.platforms.android.status === scenario.android
        && meta.platforms.ios.status === scenario.ios && (!scenario.label || (html.includes(scenario.label) && spanishHtml.includes(scenario.spanishLabel)));
      ok ? pass(`Mobile: ${scenario.name}`) : fail(`Mobile: ${scenario.name}`, build.stderr + check.stderr);
    } finally { await rm(dir, {recursive: true, force: true}); }
  }

  // 1. 发布元数据文件:双平台
  {
    const dir = await makeWorkspace();
    const build = await buildWithMetadataFile(dir, { macos: MACOS_RELEASE, windows: { status: "released", arch: "x64", asset_name: "Clarora-windows-x64.zip", url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-windows-x64.zip" } });
    const check = checkDist(dir);
    build.status === 0 && check.status === 0
      ? pass("发布元数据文件:双平台构建 + postbuild 通过")
      : fail("发布元数据文件:双平台", `build=${build.status} check=${check.status} ${build.stderr}${check.stderr}`);
    await rm(dir, { recursive: true, force: true });
  }

  // 2. 发布元数据文件:远端缺 windows 平台
  {
    const dir = await makeWorkspace();
    const build = await buildWithMetadataFile(dir, { macos: MACOS_RELEASE });
    const check = checkDist(dir);
    const windows = distMetadata(dir).platforms.windows;
    const index = distIndex(dir);
    build.status === 0 && check.status === 0 && windows.status === "planned" && !index.includes("Clarora-windows-x64.zip")
      ? pass("发布元数据文件:缺平台降级为待发布,无伪造链接")
      : fail("发布元数据文件:缺平台", `build=${build.status} windows=${windows.status}`);
    await rm(dir, { recursive: true, force: true });
  }

  // 3. 发布元数据文件:released 但缺 URL
  {
    const dir = await makeWorkspace();
    const build = await buildWithMetadataFile(dir, { macos: MACOS_RELEASE, windows: { status: "released", arch: "x64", asset_name: "Clarora-windows-x64.zip" } });
    const check = checkDist(dir);
    distMetadata(dir).platforms.windows.status === "planned" && check.status === 0
      ? pass("发布元数据文件:缺 URL 降级为待发布")
      : fail("发布元数据文件:缺 URL", `status=${distMetadata(dir).platforms.windows.status}`);
    await rm(dir, { recursive: true, force: true });
  }

  // 4. 发布元数据文件:资产改名 + 自定义 HTTPS URL
  {
    const dir = await makeWorkspace();
    const custom = "https://cdn.example.com/v9.9.9/Clarora-macos-arm64.dmg";
    const build = await buildWithMetadataFile(dir, {
      macos: { ...MACOS_RELEASE, url: custom },
      windows: { status: "released", arch: "x64", asset_name: "Clarora-windows-x64-v2.zip", url: "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-windows-x64-v2.zip" },
    });
    const check = checkDist(dir);
    const index = distIndex(dir);
    index.includes(custom) && index.includes("Clarora-windows-x64-v2.zip") && check.status === 0
      ? pass("发布元数据文件:自定义 URL 与改名资产按远端渲染")
      : fail("发布元数据文件:自定义 URL/改名", `check=${check.status}`);
    await rm(dir, { recursive: true, force: true });
  }

  // 5. 发布元数据文件:全部缺包 → 明确失败
  {
    const dir = await makeWorkspace();
    const build = await buildWithMetadataFile(dir, {});
    build.status !== 0
      ? pass("发布元数据文件:零 released 平台明确失败")
      : fail("发布元数据文件:零平台应失败");
    await rm(dir, { recursive: true, force: true });
  }

  // 6~9. GitHub API 路径:双平台/仅 macOS/仅 Windows/联网失败回退
  for (const mode of ["both", "macos-only", "windows-only", "mobile", "channel"]) {
    const dir = await makeWorkspace();
    const build = buildWithApiFixture(dir, mode);
    const check = checkDist(dir);
    const meta = distMetadata(dir);
    const windowsReleased = meta.platforms.windows.status === "released";
    const macosPlanned = meta.platforms.macos.status !== "released";
    const ok = build.status === 0 && check.status === 0
      && (mode !== "mobile" || meta.platforms.android.status === "released")
      && (mode !== "channel" || meta.platforms.ios.channel === "testflight" && meta.platforms.ios.status === "released")
      && (mode === "windows-only" ? macosPlanned && windowsReleased
        : mode === "macos-only" ? meta.platforms.windows.status === "planned"
        : meta.platforms.windows.status === "released");
    ok ? pass(`GitHub API: ${mode} 构建 + postbuild 通过`)
      : fail(`GitHub API: ${mode}`, `build=${build.status} check=${check.status}`);
    await rm(dir, { recursive: true, force: true });
  }
  for (const mode of ["installer-only", "installer-and-zip"]) {
    const dir = await makeWorkspace();
    try {
      const build = buildWithApiFixture(dir, mode);
      const check = checkDist(dir);
      const windows = distMetadata(dir).platforms.windows;
      const zh = distIndex(dir);
      const es = await readFile(path.join(dir, "dist", "index.es.html"), "utf8");
      const installerUrl = "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-windows-x64-setup-unsigned.exe";
      const zipUrl = "https://github.com/a49a/clarora/releases/download/v9.9.9/Clarora-windows-x64.zip";
      const withZip = mode === "installer-and-zip";
      const routes = withZip
        ? windows.installer_url === installerUrl && windows.url === zipUrl
        : !windows.installer_url && windows.url === installerUrl;
      const ok = build.status === 0 && check.status === 0 && windows.status === "released" && routes
        && zh.includes(`href="${installerUrl}"`) && zh.includes("下载安装器")
        && es.includes(`href="${installerUrl}"`) && es.includes("Descargar instalador")
        && zh.includes(`href="${zipUrl}"`) === withZip && es.includes(`href="${zipUrl}"`) === withZip;
      ok ? pass(`GitHub API: ${mode} 构建 + 双语入口通过`)
        : fail(`GitHub API: ${mode}`, `build=${build.status} check=${check.status} windows=${windows.status}`);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
  {
    const dir = await makeWorkspace();
    const local = JSON.parse(await readFile(path.join(dir, "release-metadata.json"), "utf8"));
    const build = buildWithApiFixture(dir, "none", true);
    const meta = distMetadata(dir);
    build.status === 0 && meta.version === local.version && meta.source_sha === local.source_sha
      ? pass(`GitHub API: 拉取失败回退本地元数据(${local.tag})`)
      : fail("GitHub API: 回退", `build=${build.status} version=${meta.version} expected=${local.version} source=${meta.source_sha} expectedSource=${local.source_sha}`);
    await rm(dir, { recursive: true, force: true });
  }

  {
    const dir = await makeWorkspace();
    try {
      const build = buildWithApiFixture(dir, "bad-source");
      build.status !== 0 && build.stderr.includes("发布元数据版本或来源不匹配")
        ? pass("发布元数据 SHA 不匹配时明确失败") : fail("发布元数据 SHA 不匹配未被拦截");
    } finally { await rm(dir, {recursive: true, force: true}); }
  }

  // Mobile metadata request failures must not silently downgrade released
  // Android: local builds warn and fall back to the local snapshot; CI fails.
  {
    const dir = await makeWorkspace();
    try {
      const local = JSON.parse(await readFile(path.join(dir, "release-metadata.json"), "utf8"));
      const repoMetadata = JSON.parse(await readFile(path.join(repo, "release-metadata.json"), "utf8"));
      local.mobile_release = repoMetadata.mobile_release;
      await writeFile(path.join(dir, "release-metadata.json"), JSON.stringify(local));

      const localBuild = buildWithApiFixture(dir, "both", false, { CI: "", FIX_MOBILE_FAIL: "1" });
      const localMeta = distMetadata(dir);
      const localOk = localBuild.status === 0
        && localBuild.stderr.includes("RN 发布读取失败") && localBuild.stderr.includes("使用本地 release-metadata.json")
        && localMeta.platforms.android.status === "released";
      localOk ? pass("移动端元数据失败:本地构建告警并回退本地快照")
        : fail("移动端元数据失败:本地回退", `build=${localBuild.status} stderr=${localBuild.stderr}`);

      const ciBuild = buildWithApiFixture(dir, "both", false, { CI: "true", FIX_MOBILE_FAIL: "1" });
      const ciOk = ciBuild.status !== 0 && ciBuild.stderr.includes("RN 发布读取失败");
      ciOk ? pass("移动端元数据失败:CI 构建明确失败,不静默降级")
        : fail("移动端元数据失败:CI 应失败", `build=${ciBuild.status} stderr=${ciBuild.stderr}`);
    } finally { await rm(dir, { recursive: true, force: true }); }
  }

  // 10. 开发预览:serve.mjs 走正式渲染,页面无令牌残留
  {
    const dir = await makeWorkspace();
    // 用子进程启动 serve,轮询就绪(100ms 间隔,不固定长 sleep);端口随进程派生避免冲突。
    // 显式脱离 CI/联网拉取环境:预览必须确定性使用本地 release-metadata.json,
    // 否则 CI=true 会拉真实最新版本,断言随远端发布漂移。
    const { spawn } = await import("node:child_process");
    const port = 4100 + (process.pid % 800);
    const previewEnv = { ...process.env, PORT: String(port) };
    delete previewEnv.CI;
    delete previewEnv.CLARORA_FETCH_RELEASE;
    delete previewEnv.CLARORA_RELEASE_METADATA;
    const proc = spawn(process.execPath, ["scripts/serve.mjs"], { cwd: dir, stdio: "ignore", env: previewEnv });
    let ready = false;
    for (let i = 0; i < 30 && !ready; i += 1) {
      try { const res = await fetch(`http://127.0.0.1:${port}/`); ready = res.status === 200; } catch { await new Promise(r => setTimeout(r, 100)); }
    }
    if (!ready) {
      fail("开发预览:服务未就绪");
    } else {
      const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
      const expectedVersion = JSON.parse(fs.readFileSync(path.join(dir, "release-metadata.json"), "utf8")).version;
      const noTokens = !html.includes("__MACOS_BADGE__") && !html.includes("__SITE_VERSION__");
      const resources = await Promise.all([
        "/index.es.html", "/guide.html", "/guide.es.html", "/site.js", "/site.es.js", "/guide.js", "/guide.es.js",
        "/media/first-listen.es.srt", "/media/audio-demo.es.vtt",
      ].map(file => fetch(`http://127.0.0.1:${port}${file}`)));
      const spanishHome = await resources[0].text();
      if (noTokens && html.includes(`${expectedVersion} 可下载`) && resources.every(response => response.ok) &&
        spanishHome.includes(`${expectedVersion} Disponible`) && !/可下载|安装包待发布/.test(spanishHome)) {
        pass(`开发预览:四个页面和双语脚本均可访问 (v${expectedVersion})`);
      } else fail("开发预览:双语页面或资源异常");
    }
    proc.kill();
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  if (failures > 0) {
    console.error(`\n${failures} 个场景未通过`);
    process.exit(1);
  }
  console.log("\n官网构建场景矩阵全部通过");
}

main();
