// 浏览器交互检查(Playwright):手机布局、键盘导航、教程切换、下载交互。
// 用法:npm run build && npm run check:browser
// 本地需要 npx playwright install chromium;CI 在 pages.yml 中安装。
import { chromium } from "playwright";
import { staticSiteServer } from "./serve.mjs";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..", "dist");
const server = staticSiteServer({ prefix: "/preview/clarora-web" });

await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

let failures = 0;
const fail = message => { console.error(`✗ ${message}`); failures += 1; };
const pass = message => console.log(`✓ ${message}`);

// 构建元数据:逐平台区分"已发布"与"待发布"的期望,缺失说明 dist 过旧。
let metadata;
try {
  metadata = JSON.parse(await readFile(path.join(root, "release-metadata.json"), "utf8"));
} catch {
  console.error("✗ dist/release-metadata.json 缺失或非法,请先 npm run build");
  process.exit(1);
}
const releasedNames = Object.entries(metadata.platforms)
  .filter(([, p]) => p.status === "released")
  .map(([name]) => name);
const evidence = process.env.CLARORA_BROWSER_EVIDENCE;
const downloads = [];
const handbookChecks = [];
const journeys = [];
let blockedExternalRequests = 0;
const preferredUrl = (platformName, officialUrl, spanish = false) => {
  if (spanish || !officialUrl) return officialUrl;
  const asset = officialUrl.split("/").at(-1);
  return metadata.mirrors?.[platformName]?.find(item => item.asset === asset)?.url ?? officialUrl;
};
const downloadTargets = new Set([
  ...Object.values(metadata.platforms)
    .filter(platform => platform.status === "released")
    .flatMap(platform => [platform.url, platform.installer_url]),
  ...Object.values(metadata.mirrors ?? {}).flat().map(item => item.url),
].filter(Boolean)
  .map(value => {
    const url = new URL(value);
    url.hash = "";
    return url.href;
  }));

const browser = await chromium.launch();
async function newPage(options) {
  const page = await browser.newPage(options);
  // Keep CI independent of external scripts, including configured production analytics.
  await page.context().route("**/*", route => {
    const { href, origin } = new URL(route.request().url());
    if (origin === base) return route.continue();
    if (downloadTargets.has(href)) {
      return route.fulfill({ status: 200, contentType: "text/html", body: "Verified download target" });
    }
    blockedExternalRequests += 1;
    return route.abort("blockedbyclient");
  });
  return page;
}

try {
  const page = await newPage();

  // 1) 下载交互:已发布平台使用元数据解析出的下载地址并新标签打开;
  //    待发布平台指向构建指南。
  await page.goto(base, { waitUntil: "networkidle" });
  if (!(await page.locator(".download-heading").innerText()).includes(`v${metadata.version}`)) {
    fail("首页与下载区桌面版本不一致");
  }
  for (const mode of ["audio", "video"]) {
    const card = page.locator(`#${mode}-learning`);
    const link = card.getByRole("link");
    await link.click();
    await page.waitForURL(`**/guide.html#${mode}`);
    if (!(await page.locator(`#${mode}`).isVisible())) fail(`${mode} 练习入口未打开对应手册章节`);
    await page.goto(base);
  }
  pass("音频与视频练习入口分别直达手册章节");
  const demo = page.locator("#demo");
  for (const mode of ["listen", "video"]) {
    await demo.locator(`#tab-${mode}`).click();
    const player = demo.locator(`#panel-${mode} video`);
    const url = await player.getAttribute("src");
    const response = await page.request.get(new URL(url, base).href);
    if (!response.ok() || !response.headers()["content-type"]?.startsWith("video/mp4")) fail(`${mode} 演示媒体不可读取`);
    if (!(await player.isVisible())) fail(`${mode} 演示切换不可见`);
  }
  const starter = await page.request.get(`${base}/guide.html`);
  if (!(await starter.text()).includes("下载双语字幕 SRT") ||
      !(await page.request.get(`${base}/media/first-listen.srt`)).ok()) fail("入门样例下载缺失");

  const installer = page.locator("[data-windows-installer]");
  const installerUrl = metadata.platforms.windows.installer_url;
  if (installerUrl) {
    const expectedInstaller = preferredUrl("windows", installerUrl, false);
    const [popup] = await Promise.all([page.waitForEvent("popup"), installer.click()]);
    await popup.waitForLoadState();
    if (popup.url() !== expectedInstaller) fail("Windows 安装器入口未指向正确发行文件");
    await popup.close();
    if (expectedInstaller !== installerUrl) {
      const officialInstaller = page.locator("[data-windows-installer-official]");
      if (!(await officialInstaller.isVisible()) || (await officialInstaller.getAttribute("href")) !== installerUrl) {
        fail("Windows 安装器未外露 GitHub 官方链接");
      }
    }
  } else if (await installer.count()) {
    fail("发行缺少 Windows 安装器时仍显示下载入口");
  }
  for (const [name, p] of Object.entries(metadata.platforms)) {
    const link = page.locator(`a[data-download="${name}"]`);
    if (p.status === "released") {
      const official = p.url ?? `https://github.com/a49a/clarora/releases/download/v${metadata.version}/${p.asset_name}`;
      const expected = preferredUrl(name, official, false);
      const href = await link.getAttribute("href");
      if (href !== expected) fail(`${name} 下载链接与元数据不一致:${href}`);
      else pass(`${name} 下载链接指向 ${expected.slice(0, 48)}…`);
      if ((await link.getAttribute("target")) !== "_blank") fail(`${name} 下载链接应在新标签页打开`);
      if (expected !== official) {
        const officialLink = page.locator(`a[data-download-official="${name}"]`);
        if (!(await officialLink.isVisible()) || (await officialLink.getAttribute("href")) !== official) {
          fail(`${name} 未外露 GitHub 官方链接`);
        }
      }
      const badge = await page.locator(`[data-status="${name}"]`).innerText();
      if (!badge.includes(p.version) || (p.family === "rn") !== badge.includes("RN") || badge.includes("GPUI")) fail(`${name} 版本或客户端标记不一致:${badge}`);
      const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
      await popup.waitForLoadState();
      if (popup.url() !== expected) fail(`${name} 实际点击未打开固定来源:${popup.url()}`);
      downloads.push({platform: name, url: popup.url(), version: p.version, tag: p.tag, family: p.family, badge});
      await popup.close();
    } else {
      const href = await link.getAttribute("href");
      if (href?.includes("releases/download/")) fail(`${name} 未发布却渲染了安装包链接`);
      else if (href !== `./guide.html#install-${name}`) fail(`${name} 待发布但未指向对应说明:${href}`);
      else pass(`${name} 按待发布渲染(指向构建指南)`);
    }
  }

  await page.locator("#build-tab-windows").click();
  if (!(await page.locator("#build-command-windows").isVisible())) fail("Windows 构建命令未展开");
  await page.locator("#tab-listen").focus();
  await page.keyboard.press("ArrowRight");
  if (await page.locator("#tab-video").getAttribute("aria-selected") !== "true") fail("演示切换的键盘导航失效");
  else pass("源码命令折叠与演示键盘导航");

  // 3) 键盘导航:Tab 能把焦点带到下载链接,且焦点可见(从首个已发布平台出发)
  const navPlatform = releasedNames[0] ?? "macos";
  await page.locator(`a[data-download="${navPlatform}"]`).focus();
  await page.keyboard.press("Tab");
  const focusedLabel = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  if (!focusedLabel) fail("键盘 Tab 后无聚焦元素(检查平台下载链接序列)");
  else pass(`键盘导航可达:${focusedLabel.slice(0, 20)}`);

  // 4) 手机布局:375px 视口无横向溢出
  const mobile = await newPage({ viewport: { width: 375, height: 720 } });
  await mobile.goto(base, { waitUntil: "networkidle" });
  const overflow = await mobile.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  if (overflow > 1) fail(`手机布局存在 ${overflow}px 横向溢出`);
  else pass("手机布局无横向溢出");

  // Actual handbook navigation, filtering, clipboard, narrow layouts and no-JS.
  const guideErrors = [];
  page.on("pageerror", error => guideErrors.push(error.message));
  page.on("response", response => { if (response.url().startsWith(base) && response.status() >= 400) guideErrors.push(`${response.status()} ${response.url()}`); });
  await page.goto(base);
  await page.locator("[data-guide-entry]").first().click();
  await page.waitForURL("**/guide.html");
  if (!(await page.locator("#quick-start").isVisible()) || !(await page.locator("#writing").isVisible())) fail("完整手册入口或正文不可用");
  else handbookChecks.push("首页入口到完整静态手册");
  await page.locator("#guide-search").fill("重复三次");
  if (!(await page.locator("#video").isVisible()) || !(await page.locator("#writing").isHidden())) fail("手册搜索未定位到视频重复操作");
  if (await page.locator('#guide-search-results a[href="#video-repeat"]').count() !== 1) fail("重复三次未直达视频逐句重复");
  await page.locator('#guide-contents a[href="#reading"]').click();
  if (await page.locator("#guide-search").inputValue() || !(await page.locator("#reading").isVisible())) fail("搜索后的目录跳转未恢复隐藏章节");
  else handbookChecks.push("搜索与目录跳转恢复正文");
  await page.locator("#guide-search").fill("没有这个操作_xyz");
  if (!(await page.locator("#guide-no-results").isVisible())) fail("无搜索结果未反馈");
  await page.locator("#guide-search").press("Escape");
  if (!(await page.locator("#guide-no-results").isHidden()) || await page.locator("#guide-clear").isEnabled()) fail("Escape 未清除搜索");
  else handbookChecks.push("空结果反馈与键盘清除");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator('[data-copy-code="subtitle-example"]').click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  if (!copied.includes("00:00:00,000 --> 00:00:03,000") || !copied.includes("Small steps make a difference.")) fail("SRT 示例复制内容不完整");
  else handbookChecks.push("SRT 示例实际复制");
  await page.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error("clipboard unavailable fixture"); }; });
  await page.locator('[data-copy-code="cards-example"]').click();
  if (!(await page.locator("#guide-copy-status").textContent()).includes("请手动复制") || !(await page.evaluate(() => getSelection().toString())).includes("clear - 清晰的")) fail("复制失败未提供真实手动选择回退");
  else handbookChecks.push("剪贴板不可用的选择回退");
  await mobile.goto(`${base}/guide.html`);
  if (await mobile.locator("#guide-contents").getAttribute("open") !== null) fail("手机目录没有默认收起");
  if (evidence) { await mkdir(evidence, {recursive:true}); await mobile.screenshot({path:path.join(evidence,"guide-mobile-top.png")}); }
  await mobile.locator("#guide-contents summary").click();
  await mobile.locator('#guide-contents a[href="#video"]').click();
  if (!mobile.url().endsWith("#video") || await mobile.locator("#guide-contents").getAttribute("open") !== null) fail("手机目录选择后未进入章节并收起");
  else handbookChecks.push("手机目录展开、选择与收起");
  for (const width of [320, 375, 768, 1440]) {
    await mobile.setViewportSize({width, height:800});
    const extra = await mobile.evaluate(() => document.documentElement.scrollWidth-document.documentElement.clientWidth);
    if (extra > 1) fail(`手册 ${width}px 布局横向溢出 ${extra}px`);
  }
  handbookChecks.push("320/375/768/1440px 响应布局");
  const nested = await newPage();
  await nested.goto(`${base}/preview/clarora-web/guide.html#backup`);
  if (!(await nested.locator("#backup").isVisible()) || await nested.locator("#guide-search").isHidden()) fail("子路径下手册正文或脚本不可用");
  await nested.locator('header a[href="./index.html#download"]').click();
  if (!nested.url().includes("/preview/clarora-web/index.html#download")) fail("手册返回下载区的相对路径错误");
  else handbookChecks.push("项目子路径的手册资源与跨页导航");
  await nested.close();
  const guideNoJs = await newPage({javaScriptEnabled:false,reducedMotion:"reduce",viewport:{width:375,height:800}});
  await guideNoJs.goto(`${base}/guide.html#writing`);
  if (!(await guideNoJs.locator("#writing").isVisible()) || !(await guideNoJs.locator("#reading").isVisible()) || !(await guideNoJs.locator(".guide-search-tools").isHidden())) fail("无JS手册正文或渐进增强失效");
  else handbookChecks.push("无JS正文、目录与深链接可用");
  if (guideErrors.length) fail(`手册脚本／资源错误:${guideErrors.join("; ")}`);
  else handbookChecks.push("无脚本错误或本地资源404");
  if (evidence) {
    await page.goto(`${base}/guide.html`); await page.screenshot({path:path.join(evidence,"guide-desktop.png")});
    await page.locator("#video").screenshot({path:path.join(evidence,"guide-video.png")});
    await mobile.setViewportSize({width:375,height:800}); await mobile.locator("#video").screenshot({path:path.join(evidence,"guide-mobile-video.png")});
    await guideNoJs.locator("#writing").screenshot({path:path.join(evidence,"guide-no-js-writing.png")});
  }
  await guideNoJs.close();
  // Restore the original homepage for the existing download screenshots.
  await page.goto(base); await mobile.goto(base);
  pass(`完整手册 ${handbookChecks.length} 组浏览器检查完成`);
  const noJs = await newPage({javaScriptEnabled: false, reducedMotion: "reduce"});
  noJs.setDefaultTimeout(8000);
  await noJs.goto(base);
  for (const download of downloads) {
    const href = await noJs.locator(`a[data-download="${download.platform}"]`).getAttribute("href");
    const badge = await noJs.locator(`[data-status="${download.platform}"]`).innerText();
    if (href !== download.url || !badge.includes(download.version) || (download.family === "rn") !== badge.includes("RN")) fail(`${download.platform} 无JS版本或来源不一致`);
  }
  // Both languages exercise the full navigation from a download card.
  for (const lang of ["zh", "es"]) {
    const es = lang === "es";
    const files = es ? { home: "index.es.html", guide: "guide.es.html" } : { home: "index.html", guide: "guide.html" };
    const pathBase = `${base}/preview/clarora-web`;
    const trip = await newPage({viewport: {width: 390, height: 844}, reducedMotion: "reduce"});
    trip.setDefaultTimeout(8000);
    const errors = [];
    trip.on("pageerror", error => errors.push(error.message));
    trip.on("response", response => {
      if (response.url().startsWith(base) && !response.ok()) errors.push(`${response.status()} ${response.url()}`);
    });
    for (const [name, platform] of Object.entries(metadata.platforms)) {
      await trip.goto(`${pathBase}/${files.home}`);
      const card = trip.locator(`#download-${name}`);
      const released = platform.status === "released";
      const installHref = `./${files.guide}#install-${name}`;
      if (es && /[\u4e00-\u9fff]/.test(await card.innerText())) fail(`西语 ${name} 卡片残留中文`);
      if (released) {
        const primary = card.locator(".platform-download");
        if (await primary.evaluate(link => getComputedStyle(link).color) !== "rgb(255, 255, 255)") {
          fail(`${lang} ${name} 主下载按钮未使用白色文字`);
        }
        const url = preferredUrl(name, platform.installer_url ?? platform.url, es);
        const [popup] = await Promise.all([trip.waitForEvent("popup"), primary.click()]);
        await popup.waitForLoadState();
        if (popup.url() !== url) fail(`${lang} ${name} 主下载链接错误`);
        await popup.close();
      }
      const installerHelp = card.locator(`a[href="${installHref}"]`);
      await installerHelp.click();
      await trip.waitForURL(`**/${files.guide}#install-${name}`);
      const exercise = name === "android" ? "android" : "desktop";
      if (name === "ios") {
        if (!(await trip.locator("#install-ios").isVisible())) fail(`${lang} iOS 说明不可见`);
        continue;
      }
      const next = trip.locator(`[aria-labelledby="install-${name}"] a[href="#quick-start-${exercise}"]`);
      await next.click();
      await trip.waitForURL(`**#quick-start-${exercise}`);
      const starter = trip.locator(`[aria-labelledby="quick-start-${exercise}"] .starter-downloads`);
      const audio = starter.locator('a[href$=".mp3"]');
      const srt = starter.locator('a[href$=".srt"]');
      const subtitleUrl = new URL(await srt.getAttribute("href"), trip.url()).href;
      const subtitle = await trip.request.get(subtitleUrl);
      const [downloadedAudio] = await Promise.all([trip.waitForEvent("download"), audio.click()]);
      const [downloadedSubtitle] = await Promise.all([trip.waitForEvent("download"), srt.click()]);
      if (await downloadedAudio.failure() || await downloadedSubtitle.failure()) fail(`${lang} 入门素材下载失败`);
      const data = await subtitle.text();
      if (!subtitle.ok() || !data.includes("It turns out it starts at half past nine.")
        || !data.includes(es ? "a las nueve y media" : "九点半")) fail(`${lang} 样例字幕缺少正确的第二句`);
      journeys.push({lang, platform: name, released, exercise, audio: downloadedAudio.suggestedFilename(), subtitle: downloadedSubtitle.suggestedFilename()});
      if (name === "android" && evidence) {
        await trip.locator("#quick-start").screenshot({path:path.join(evidence, `first-practice-${lang}-mobile.png`)});
      }
    }

    const originalViewport = trip.viewportSize();
    await trip.setViewportSize({ width: 375, height: 760 });
    await trip.goto(`${pathBase}/${files.home}#download-windows`);
    await trip.locator("[data-language-switch]").click();
    await trip.waitForURL(`**/${es ? "index.html" : "index.es.html"}#download-windows`);
    await trip.goto(`${pathBase}/${files.guide}`);
    await trip.locator(".guide-troubleshooting-link").click();
    await trip.waitForURL("**#troubleshooting");
    for (const [query, anchor] of [
      ["Firefox", "youtube-windows-login"],
      [es ? "sin imagen" : "只有声音", "windows-video-no-picture"],
      ["Instagram", "video-sources"],
      ["Facebook", "video-sources"],
      [es ? "imagen OCR" : "上传图片", "speaking-add"],
    ]) {
      await trip.locator("#guide-search").fill(query);
      if (await trip.locator(`#guide-search-results a[href="#${anchor}"]`).count() !== 1) fail(`${lang} 无法用 ${query} 搜到 ${anchor}`);
    }
    await trip.setViewportSize(originalViewport);
    await trip.goto(`${pathBase}/${files.guide}#speaking`);

    const search = trip.locator("#guide-search");
    await search.fill(es ? "microfono" : "麦克风");
    const result = trip.locator('#guide-search-results a[href="#mic-no-input"]');
    if (await trip.locator("#guide-search-results a").first().getAttribute("href") !== "#mic-no-input") fail(`${lang} 搜索未优先显示麦克风小节`);
    await result.focus();
    await trip.keyboard.press("Enter");
    await trip.waitForURL("**#mic-no-input");
    const answer = trip.locator("#mic-no-input");
    if (!await answer.evaluate(el => el.parentElement.open && document.activeElement === el)) fail(`${lang} 搜索跳转未展开详细内容或聚焦`);
    await trip.goBack();
    if (!trip.url().endsWith("#speaking") || !await trip.locator("#speaking").isVisible()) fail(`${lang} 搜索后退未恢复章节`);
    await trip.locator("[data-language-switch]").click();
    await trip.waitForURL(`**/${es ? "guide.html" : "guide.es.html"}#speaking`);
    handbookChecks.push(`${lang} 小节搜索、焦点、后退及语言切换`);

    for (const width of [320, 390, 1440]) {
      await trip.setViewportSize({width, height:844});
      for (const file of [files.home, files.guide]) {
        await trip.goto(`${pathBase}/${file}`);
        if (await trip.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1)) {
          fail(`${file} 在 ${width}px 出现横向溢出`);
        }
      }
    }
    await trip.setViewportSize({width:390,height:844});
    await trip.goto(`${pathBase}/${files.home}`);
    const heroAction = await trip.locator(".hero-actions .primary").boundingBox();
    const download = await trip.locator("#download").boundingBox();
    if (!heroAction || heroAction.y + heroAction.height > 844 || !download || download.y > 1000) fail(`${lang} 手机首屏按钮或下载区距离超出预期`);
    await trip.goto(`${pathBase}/${files.home}#build-ios`);
    if (!await trip.locator("#build-command-ios").isVisible() ||
      await trip.locator("#build-command-macos").isVisible()) fail(`${lang} 直接访问 iOS 构建锚点未展开对应说明`);
    if (evidence) await trip.screenshot({path:path.join(evidence, `home-${lang}-mobile.png`)});
    if (errors.length) fail(`${lang} 项目子路径资源或脚本错误:${errors.join(", ")}`);
    await trip.close();

    await noJs.goto(`${pathBase}/${files.home}`);
    await noJs.locator(`#download-ios a[href="./${files.guide}#install-ios"]`).click();
    await noJs.waitForURL("**#install-ios");
    await noJs.locator('[aria-labelledby="install-ios"] a[href$="#build-ios"]').click();
    await noJs.waitForURL("**#build-ios");
    const iosBuild = noJs.locator("details#build-ios");
    const iosSummary = iosBuild.locator("summary");
    if (!await iosSummary.isVisible()) fail(`${lang} 无 JS 时 iOS 构建折叠入口不可见`);
    if (await iosBuild.getAttribute("open") === null) await iosSummary.click();
    if (!await noJs.locator("#build-command-ios").isVisible() ||
      !(await noJs.locator("#build-command-ios").innerText()).includes("npm run ios") ||
      await noJs.locator("#build-command-macos").isVisible()) fail(`${lang} 无 JS 时 iOS 未打开自己的构建命令`);
  }
  pass("中西语下载、静态 iOS 指引、首次练习和手册定位");
  await noJs.goto(base);
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await page.locator("#download").screenshot({ path: path.join(evidence, "downloads-desktop.png") });
    await mobile.locator("#download").screenshot({ path: path.join(evidence, "downloads-mobile.png") });
    await noJs.locator("#download").screenshot({path: path.join(evidence, "downloads-no-js.png")});
    await writeFile(path.join(evidence, "browser-report.json"), JSON.stringify({passed: failures === 0, scope: "local built site; downloads intercepted and external requests blocked", downloads, handbook_checks:handbookChecks, handbook_errors:guideErrors, journeys, mobile_overflow: overflow, blocked_external_requests: blockedExternalRequests}, null, 2) + "\n");
  }
  await noJs.close();

  if (failures > 0) { console.error(`\n${failures} 项浏览器检查未通过`); process.exit(1); }
  console.log("\n浏览器交互检查全部通过");
} finally {
  await browser.close();
  server.close();
}
