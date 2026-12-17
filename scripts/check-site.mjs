// 官网静态检查:元数据 schema、源码令牌、锚点、凭证表述与(构建后的)
// dist 渲染结果。npm run check 检查源码;构建后再跑可同时校验 dist 渲染。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
let failures = 0;
const fail = (message) => { console.error(`✗ ${message}`); failures += 1; };
const pass = (message) => console.log(`✓ ${message}`);
const read = file => fs.readFileSync(path.join(root, file), "utf8");

// 0) 交互脚本语法检查(保留原有 node --check)
for (const script of ["site.js", "site.es.js", "guide.js", "guide.es.js"]) {
  const result = spawnSync(process.execPath, ["--check", path.join(root, script)], { encoding: "utf8" });
  if (result.status !== 0) fail(`${script} 语法错误:${result.stderr}`);
  else pass(`${script} 语法正常`);
}

// 1) 发布元数据:唯一下载信息来源
const metadata = JSON.parse(read("release-metadata.json"));
if (!/^\d+\.\d+\.\d+$/.test(metadata.version)) fail(`元数据版本非法:${metadata.version}`);
if (metadata.tag !== `v${metadata.version}`) fail(`tag(${metadata.tag}) 与 version(${metadata.version}) 不一致`);
if (!/^[0-9a-f]{7,40}$/.test(metadata.source_sha ?? "")) fail("source_sha 缺失或非法");
const releasedPlatforms = Object.entries(metadata.platforms).filter(([, p]) => p.status === "released");
for (const [name, p] of Object.entries(metadata.platforms)) {
  if (p.status !== "released") continue;
  if (name !== "ios" && !p.asset_name?.startsWith("Clarora-")) fail(`${name} asset_name 非法:${p.asset_name}`);
  if (metadata.assets_base !== `https://github.com/a49a/clarora/releases/download/v${metadata.version}`) {
    fail("assets_base 必须指向与版本一致的固定下载目录");
  }
}
releasedPlatforms.length && pass(`元数据版本 ${metadata.tag},released 平台:${releasedPlatforms.map(([n]) => n).join(", ")}`);

// 1b) 手册核对信息:手册必须明确适用于哪个版本,而不是只写一个孤立日期
const guide = JSON.parse(read("guide-meta.json"));
if (!/^\d+\.\d+\.\d+$/.test(guide.version ?? "")) fail(`guide-meta version 非法:${guide.version}`);
if (!/^\d{4}-\d{2}-\d{2}$/.test(guide.reviewed ?? "")) fail(`guide-meta reviewed 日期非法:${guide.reviewed}`);
const homes = ["index.html", "index.es.html"];
const guides = ["guide.html", "guide.es.html"];
for (const file of guides) {
  const source = read(file);
  if (!source.includes("__GUIDE_VERSION__") || !source.includes("__GUIDE_REVIEWED__")) {
    fail(`${file} 缺少 guide-meta 构建令牌`);
  }
  if (!source.includes("__MOBILE_VERSION__")) fail(`${file} 缺少移动端版本构建令牌`);
}
pass(`手册核对于 v${guide.version} (${guide.reviewed})`);

const html = read("index.html");
for (const file of homes) {
  const source = read(file);
  for (const name of Object.keys(metadata.platforms)) {
    const prefix = name.toUpperCase();
    if (!source.includes(`__${prefix}_BADGE__`) || !source.includes(`__${prefix}_ACTIONS__`)) {
      fail(`${file} 的 ${name} 下载卡片缺少构建令牌`);
    }
  }
  if (!source.includes("__SITE_VERSION__") || !source.includes("__LATEST_URL__")) fail(`${file} 缺少版本或发行链接令牌`);
}
pass("双语下载卡片由同一发布元数据生成");

// 3) 锚点:站内 href="#..." 必须可解析
const anchors = new Set([...html.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
let internalLinks = 0;
for (const match of html.matchAll(/href="#([^"]+)"/g)) {
  internalLinks += 1;
  if (!anchors.has(match[1])) fail(`站内锚点失效:#${match[1]}`);
}
internalLinks && pass(`站内锚点 ${internalLinks} 个全部可解析`);

// The handbook is a real static page; verify relative links and fragments in
// both source and deployable output, including a project-subpath deployment.
function checkPages(prefix = "") {
  for (const file of ["index.html", "index.es.html", "guide.html", "guide.es.html"]) {
    const source = read(path.join(prefix, file));
    const ids = [...source.matchAll(/id="([^"]+)"/g)].map(match => match[1]);
    if (new Set(ids).size !== ids.length) fail(`${prefix}${file} 包含重复 id`);
    for (const match of source.matchAll(/(?:href|src|poster)="([^"]+)"/g)) {
      const href = match[1];
      if (/^(?:https?:|mailto:|data:|__)/.test(href)) continue;
      const target = new URL(href, `https://local.test/${file}`);
      const destination = target.pathname === "/" ? "index.html" : target.pathname.slice(1);
      const absolute = path.join(root, prefix, destination);
      if (!fs.existsSync(absolute)) fail(`${prefix}${file} 本地资源不存在:${href}`);
      else if (target.hash && destination.endsWith(".html")) {
        const body = fs.readFileSync(absolute, "utf8");
        if (![...body.matchAll(/id="([^"]+)"/g)].some(m => m[1] === target.hash.slice(1))) fail(`${prefix}${file} 跨页锚点不存在:${href}`);
      }
    }
  }
  pass(`${prefix || "源码/"}首页与完整手册的资源、目录和跨页锚点已检查`);
}
checkPages();

// 4a) 自备与客户端能力说明: 首页与手册必须明确区分用户自备和客户端提供。
for (const [file, phrases] of [
  ["index.html", ["id=\"bring-your-own\"", "学习资料自己上传", "翻译与 AI 模型自备", "云端存储自备", "Clarora 客户端提供"]],
  ["index.es.html", ["id=\"bring-your-own\"", "Tus materiales de estudio", "Tu modelo de traducción e IA", "Tu almacenamiento en la nube", "Lo que ofrece el cliente Clarora"]],
  ["guide.html", ["id=\"bring-your-own\"", "开始前：分清「你自备」与「Clarora 提供」", "需要你自备", "Clarora 客户端提供"]],
  ["guide.es.html", ["id=\"bring-your-own\"", "Antes de empezar: qué aportas tú y qué ofrece Clarora", "Lo que debes aportar", "Lo que ofrece el cliente Clarora"]],
]) {
  const source = read(file);
  for (const phrase of phrases) {
    if (!source.includes(phrase)) fail(`${file} 缺少自备/能力说明:${phrase}`);
  }
}
pass("双语首页与手册均说明了用户自备项与客户端能力");

// 4) Storage differs by client/version. Avoid an absolute cross-platform claim.
if (/凭证只存本机应用数据库|凭证仅保存在本机应用数据库|凭证在 macOS \/ Windows 保存在系统凭证保险库/.test(html)) {
  fail("凭证表述过时:请说明客户端、版本及可选系统凭证库模式");
}
pass("凭证说明未保留过时的统一存储断言");

// 5) 构建产物渲染校验(--dist 时):无 JS 状态、固定链接、版本一致。
//    比较基准是构建写入 dist/release-metadata.json 的解析结果;
//    缺失说明 dist 由旧构建产生,元数据错位正是要拦下的问题。
const checkDist = process.argv.includes("--dist");
const distIndex = path.join(root, "dist", "index.html");
const distMetaFile = path.join(root, "dist", "release-metadata.json");
if (checkDist && !fs.existsSync(distIndex)) {
  fail("dist/index.html 缺失,请先运行 npm run build");
} else if (checkDist) {
  let distMeta;
  if (fs.existsSync(distMetaFile)) {
    distMeta = JSON.parse(read(path.join("dist", "release-metadata.json")));
    if (distMeta.tag !== `v${distMeta.version}`) fail(`dist 元数据 tag(${distMeta.tag}) 与 version(${distMeta.version}) 不一致`);
    if (!/^[0-9a-f]{7,40}$/.test(distMeta.source_sha ?? "")) fail("dist 元数据 source_sha 缺失或非法");
  } else {
    fail("dist 缺少 release-metadata.json(构建产物过旧,无法核对渲染基准)");
    distMeta = metadata;
  }
  const rendered = read(path.join("dist", "index.html"));
  const shareImage = rendered.match(/property="og:image" content="https:\/\/clarora\.frostfall\.cc\/([^"]+)"/);
  if (!shareImage || !fs.existsSync(path.join(root, "dist", shareImage[1]))) fail("首页分享图缺失");
  const shareImageUrl = "https://clarora.frostfall.cc/media/clarora-share.jpg";
  const metaContent = (page, attr, name) =>
    new RegExp(`<meta\\s+${attr}=["']${name}["']\\s+content="([^"]*)"`).exec(page)?.[1];
  const alternateHref = (page, hreflang) =>
    new RegExp(`<link[^>]+hreflang="${hreflang}"[^>]+href="([^"]+)"`).exec(page)?.[1];
  for (const [file, suffix] of [["index.html", ""], ["index.es.html", "index.es.html"], ["guide.html", "guide.html"], ["guide.es.html", "guide.es.html"]]) {
    const page = read("dist/" + file);
    const canonical = `https://clarora.frostfall.cc/${suffix}`;
    if (!new RegExp('<link\\s+rel="canonical"\\s+href="([^"]+)"').exec(page)?.includes(canonical)
      || !new RegExp('<meta\\s+property="og:url"\\s+content="([^"]+)"').exec(page)?.includes(canonical)
      || page.includes("https://a49a.github.io/clarora-web/")) fail(`${file} 的主域名元数据不一致`);
    const spanish = file.includes(".es.");
    const locale = spanish ? "es_ES" : "zh_CN";
    const alternateLocale = spanish ? "zh_CN" : "es_ES";
    const guidePage = file.includes("guide");
    const zhHref = `https://clarora.frostfall.cc/${guidePage ? "guide.html" : ""}`;
    const esHref = `https://clarora.frostfall.cc/${guidePage ? "guide.es.html" : "index.es.html"}`;
    const metaOk = metaContent(page, "property", "og:site_name") === "Clarora"
      && metaContent(page, "property", "og:locale") === locale
      && metaContent(page, "property", "og:locale:alternate") === alternateLocale
      && metaContent(page, "property", "og:image") === shareImageUrl
      && metaContent(page, "property", "og:image:width") === "1200"
      && metaContent(page, "property", "og:image:height") === "630"
      && Boolean(metaContent(page, "property", "og:image:alt"))
      && Boolean(metaContent(page, "property", "og:title"))
      && Boolean(metaContent(page, "property", "og:description"))
      && metaContent(page, "name", "twitter:card") === "summary_large_image"
      && Boolean(metaContent(page, "name", "twitter:title"))
      && Boolean(metaContent(page, "name", "twitter:description"))
      && metaContent(page, "name", "twitter:image") === shareImageUrl
      && alternateHref(page, "zh-CN") === zhHref
      && alternateHref(page, "es") === esHref
      && alternateHref(page, "x-default") === zhHref;
    if (!metaOk) fail(`${file} 的 Open Graph / Twitter / hreflang 元数据不完整`);
  }
  const sitemap = read(path.join("dist", "sitemap.xml"));
  if (!sitemap.includes('xmlns:xhtml="http://www.w3.org/1999/xhtml"')
    || !sitemap.includes("<lastmod>") || !sitemap.includes('hreflang="x-default"')) {
    fail("sitemap.xml 缺少 lastmod 或语言替代链接");
  }
  checkPages("dist/");
  for (const file of guides) {
    const handbook = read(path.join("dist", file));
    if (/__[A-Z_]+__/.test(handbook) || !handbook.includes(`v${distMeta.version}`)
      || !handbook.includes(`v${guide.version}`) || !handbook.includes(guide.reviewed)) {
      fail(`${file} 未使用本次构建的版本或核对信息`);
    }
    if (distMeta.mobile_release?.version && !handbook.includes(`Android RN v${distMeta.mobile_release.version}`)) {
      fail(`${file} 未使用移动端发布版本 v${distMeta.mobile_release.version}`);
    }
  }

  const escapeUrl = url => url?.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const preferredUrl = (platformName, officialUrl, spanish) => {
    if (spanish || !officialUrl) return officialUrl;
    const asset = officialUrl.split("/").at(-1);
    return distMeta.mirrors?.[platformName]?.find(item => item.asset === asset)?.url ?? officialUrl;
  };
  for (const [name, p] of Object.entries(distMeta.platforms)) {
    if (p.family !== (name === "android" || name === "ios" ? "rn" : "main")) fail(`${name} family 与客户端类型不一致`);
    if (!/^\d+\.\d+\.\d+$/.test(p.version ?? "") || ![`v${p.version}`, `rn-v${p.version}`].includes(p.tag)
      || !/^[0-9a-f]{7,40}$/.test(p.source_sha ?? "")) fail(`${name} 版本或来源信息缺失`);
  }
  for (const file of homes) {
    const page = read(path.join("dist", file));
    const spanish = file.includes(".es.");
    const guidePath = spanish ? "./guide.es.html" : "./guide.html";
    if (/__[A-Z_]+__/.test(page)) fail(`${file} 存在未填充令牌`);
    if (!page.includes(distMeta.version) || !page.includes(escapeUrl(distMeta.latest_url))) fail(`${file} 发行信息与元数据不一致`);
    if (/releases\/latest\/download\//.test(page)) fail(`${file} 下载链接必须指向固定版本`);

    for (const [name, p] of Object.entries(distMeta.platforms)) {
      const card = page.split(`id="download-${name}">`)[1]?.split("</article>")[0] ?? "";
      const availability = name === "ios"
        ? (spanish ? "Canal abierto" : "渠道已开放")
        : (spanish ? "Disponible" : "可下载");
      const installHref = `${guidePath}#install-${name}`;
      const href = card.match(new RegExp(`data-download="${name}"(?: data-download-source="mirror")? href="([^"]+)"`))?.[1];
      if (p.status === "released") {
        const version = `${p.version}${p.family === "rn" ? " RN" : ""}`;
        const expectedHref = preferredUrl(name, p.url, spanish);
        const mirrored = !spanish && expectedHref !== p.url;
        if (!card.includes(`${version} ${availability}`) || href !== escapeUrl(expectedHref)
          || !card.includes(`href="${installHref}"`) || (card.match(/class="button primary platform-download"/g) ?? []).length !== 1) {
          fail(`${file} 的 ${name} 下载动作、版本或安装帮助与发行状态不符`);
        }
        if (mirrored && (!card.includes(`data-download-official="${name}" href="${escapeUrl(p.url)}"`) || !card.includes("校验信息（SHA-256）"))) {
          fail(`${file} 的 ${name} 启用大陆加速时缺少外露 GitHub 官方链接或折叠校验信息`);
        }
      } else if (href !== installHref || /data-umami-event|target="_blank"|platform-download/.test(card)) {
        fail(`${file} 的 ${name} 待发布卡片必须指向自己的安装说明`);
      }
    }
    const windows = distMeta.platforms.windows;
    const expectedInstaller = windows.asset_name?.endsWith(".zip") ? windows.installer_url : undefined;
    const expectedInstallerHref = preferredUrl("windows", expectedInstaller, spanish);
    const renderedInstaller = page.match(/data-windows-installer(?: data-download-source="mirror")? href="([^"]+)"/)?.[1];
    if (renderedInstaller !== escapeUrl(expectedInstallerHref)) fail(`${file} 的 Windows 安装器与构建元数据不一致`);
    if (!spanish && expectedInstaller && expectedInstallerHref !== expectedInstaller
      && !page.includes(`data-windows-installer-official href="${escapeUrl(expectedInstaller)}"`)) {
      fail(`${file} 的 Windows 安装器启用大陆加速时缺少外露 GitHub 官方链接`);
    }
  }
  pass("dist 渲染校验通过(令牌已全部填充,与构建元数据一致)");
} else {
  console.log("ℹ 本次仅检查源码;构建产物渲染校验用 --dist 运行");
}

if (failures > 0) {
  console.error(`\n${failures} 项检查未通过`);
  process.exit(1);
}
console.log("\n官网静态检查全部通过");
