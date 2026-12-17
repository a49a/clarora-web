import { mkdir, copyFile, cp, rm, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { verifiedMirrors } from "./download-mirrors.mjs";
import { githubHeaders } from "./github-api.mjs";

const siteBase = new URL("https://clarora.frostfall.cc/");
const root = new URL("../", import.meta.url);
const out = new URL("dist/", root);

// ── 发布元数据:本地 release-metadata.json 是基础,可选两种远端来源 ──
// 1. CLARORA_RELEASE_METADATA=<文件>:消费发布流水线产出的同 schema 元数据
//    (Release 工作流随包发布的 release-metadata.json),用于固定发布或本地 fixture;
// 2. CLARORA_FETCH_RELEASE / CI:从 GitHub Releases API 拉取最新版本。
// 无网络且未指定文件时回退到本地文件,保证本地预览和 CI 构建产出一致。
async function loadLocalMetadata() {
  return JSON.parse(await readFile(new URL("release-metadata.json", root), "utf8"));
}

// 统一 schema 合并:版本/tag/来源/资产目录以远端为准。平台条目以远端实际
// 发布为准:只有远端明确 released 且带可用下载地址的平台才渲染下载,
// 资产名/URL/架构用远端值(资产改名后不再拼旧文件名);远端缺失或无效的
// 平台一律降级为待发布,本地 released 状态不能凭空保留。
class ReleaseMetadataError extends Error {}
const windowsInstallerName = "Clarora-windows-x64-setup-unsigned.exe";
const windowsInstallerUrl = tag => `https://github.com/a49a/clarora/releases/download/${tag}/${windowsInstallerName}`;

function validUrl(value) {
  try { const u = new URL(value); return u.protocol === "https:" && !u.username && !u.password; } catch { return false; }
}
function iosChannel(entry) {
  if (!validUrl(entry?.url)) return false;
  const u = new URL(entry.url);
  return (entry.channel === "testflight" && u.hostname === "testflight.apple.com" && /^\/join\/[A-Za-z0-9]+$/.test(u.pathname))
    || (entry.channel === "app-store" && u.hostname === "apps.apple.com" && /\/id[0-9]+$/.test(u.pathname));
}
function mobileIdentity(release) {
  if (!/^\d+\.\d+\.\d+$/.test(release.version ?? "")
    || ![`v${release.version}`, `rn-v${release.version}`].includes(release.tag)
    || !/^[0-9a-f]{7,40}$/.test(release.source_sha ?? "")) {
    throw new ReleaseMetadataError("RN 发布版本、tag 或来源非法");
  }
  return release;
}
function mergeRemote(local, remote) {
  if (!/^\d+\.\d+\.\d+$/.test(remote.version ?? "")) throw new Error("远端元数据 version 非法:" + remote.version);
  if (remote.tag !== "v" + remote.version) throw new Error("远端元数据 tag(" + remote.tag + ") 与 version(" + remote.version + ") 不一致");
  if (!/^[0-9a-f]{7,40}$/.test(remote.source_sha ?? "")) throw new Error("远端元数据 source_sha 缺失或非法");
  const mobile = remote.mobile_release ?? local.mobile_release;
  if (mobile) mobileIdentity(mobile);
  const platforms = {};
  for (const [name, conf] of Object.entries(local.platforms)) {
    const isMobile = name === "android" || name === "ios";
    const origin = isMobile && mobile ? mobile : remote;
    const identity = { version: origin.version, tag: origin.tag, source_sha: origin.source_sha, family: isMobile ? "rn" : "main" };
    const entry = origin.platforms?.[name];
    const url = typeof entry?.url === "string" ? entry.url : "";
    if (entry?.status === "released" && validUrl(url) && (name !== "ios" || iosChannel(entry))) {
      const assetName = typeof entry.asset_name === "string" && entry.asset_name ? entry.asset_name : url.split("/").pop();
      platforms[name] = { ...conf, ...entry, ...identity, status: "released", url, asset_name: assetName };
      if (name === "windows" && (entry.installer_url !== windowsInstallerUrl(remote.tag) || entry.installer_url === url)) {
        delete platforms[name].installer_url;
      }
    } else {
      if (conf.status === "released") {
        console.warn(`平台 ${name} 在远端元数据中${entry ? "没有可用的下载地址" : "缺失"},按待发布渲染`);
      }
      platforms[name] = { ...conf, ...identity, status: "planned", url: undefined, channel: undefined, installer_url: undefined };
    }
  }
  return {
    ...local,
    version: remote.version,
    tag: remote.tag,
    source_sha: remote.source_sha,
    assets_base: remote.assets_base ?? "https://github.com/a49a/clarora/releases/download/" + remote.tag,
    latest_url: remote.latest_url ?? "https://github.com/a49a/clarora/releases/tag/" + remote.tag,
    ...(mobile ? { mobile_release: mobile } : {}),
    platforms,
  };
}

// Mobile clients keep their own RN release; a desktop-only latest must not
// remove an already released APK or attribute it to the desktop version.
async function fetchMobileMetadata(local) {
  const reference = mobileIdentity(local.mobile_release);
  const unavailable = { ...reference, platforms: {} };
  const strict = Boolean(process.env.CI);
  try {
    const response = await fetch(`https://api.github.com/repos/a49a/clarora/releases/tags/${reference.tag}`, { headers: githubHeaders(), signal: AbortSignal.timeout(10_000) });
    if (!response.ok) {
      if (response.status === 404) {
        if (strict) throw new ReleaseMetadataError(`RN 发布 ${reference.tag} 不存在 (GitHub API 404)`);
        console.warn(`RN 发布 ${reference.tag} 不存在 (GitHub API 404)，移动平台按待发布渲染`);
        return unavailable;
      }
      throw new Error("RN 发布读取失败: GitHub API " + response.status);
    }
    const release = await response.json();
    if (release.draft || release.prerelease) {
      console.warn(`RN 发布 ${reference.tag} 为${release.draft ? "草稿" : "预发布"}，移动平台按待发布渲染`);
      return unavailable;
    }
    if (release.tag_name !== reference.tag) throw new ReleaseMetadataError("RN 发布 tag 与指定来源不匹配");
    const commitResponse = await fetch(`https://api.github.com/repos/a49a/clarora/commits/${reference.tag}`, { headers: githubHeaders(), signal: AbortSignal.timeout(10_000) });
    if (!commitResponse.ok) throw new Error("按 tag 解析 RN 提交失败: GitHub API " + commitResponse.status);
    const commit = await commitResponse.json();
    if (commit.sha !== reference.source_sha) throw new ReleaseMetadataError("RN 发布来源 SHA 与指定版本不匹配");
    const assetsBase = `${local.repository}/releases/download/${reference.tag}`;
    const assets = release.assets ?? [];
    const platforms = {};
    const apkName = local.platforms.android.asset_name;
    const apk = assets.find(asset => asset.name === apkName);
    if (apk) {
      if (apk.browser_download_url !== `${assetsBase}/${apkName}`) throw new ReleaseMetadataError("RN Android 资产 URL 与指定来源不匹配");
      platforms.android = { status: "released", asset_name: apkName, url: apk.browser_download_url };
    }
    const metadata = assets.find(asset => asset.name === "release-metadata.json");
    if (metadata) {
      const url = `${assetsBase}/release-metadata.json`;
      if (metadata.browser_download_url !== url) throw new ReleaseMetadataError("RN 发布元数据资产 URL 不匹配");
      const result = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!result.ok) throw new Error("RN 发布元数据读取失败: HTTP " + result.status);
      const declared = await result.json();
      if (declared.tag !== reference.tag || declared.version !== reference.version || declared.source_sha !== reference.source_sha) {
        throw new ReleaseMetadataError("RN 发布元数据版本或来源不匹配");
      }
      if (declared.platforms?.ios?.status === "released" && iosChannel(declared.platforms.ios)) platforms.ios = declared.platforms.ios;
    }
    if (local.platforms.android?.status === "released" && !platforms.android) {
      console.warn(`RN 发布 ${reference.tag} 未包含 Android 发行资产 ${apkName}，Android 按待发布渲染`);
    }
    return { ...reference, platforms };
  } catch (error) {
    if (error instanceof ReleaseMetadataError) throw error;
    // In CI a failed mobile metadata lookup must not silently hide a released
    // Android build behind a planned card. Locally, let loadMetadata fall back
    // to the local release-metadata.json snapshot as before.
    if (strict) throw new ReleaseMetadataError("RN 发布读取失败: " + error.message);
    throw new Error("RN 发布读取失败: " + error.message);
  }
}

async function fetchLatestMetadata(local) {
  const res = await fetch("https://api.github.com/repos/a49a/clarora/releases/latest", {
    headers: githubHeaders(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error("GitHub API " + res.status);
  const release = await res.json();
  if (release.draft || release.prerelease) throw new Error("最新 Release 是草稿或预发布,跳过");
  if (/^rn-/.test(release.tag_name) || /^Clarora RN(?:\s|$)/i.test(release.name ?? "")) {
    throw new ReleaseMetadataError("最新发行仍是 RN，请先发布 Clarora 主版本");
  }
  const assets = release.assets ?? [];
  // 版本详情直接采用 API 的 html_url(tag_name 拼出的 /releases/<tag> 少了 /tag/ 段)
  if (typeof release.html_url !== "string" || !release.html_url.startsWith("https://github.com/")) {
    throw new Error("Release html_url 缺失或非法");
  }
  // target_commitish 返回分支名不能当 SHA;改用 commits API 按 tag 解析真实提交,
  // 与新版本同步更新 source_sha,避免"新版本配旧来源"的溯源失真。
  const shaRes = await fetch("https://api.github.com/repos/a49a/clarora/commits/" + release.tag_name, {
    headers: githubHeaders(),
    signal: AbortSignal.timeout(10_000),
  });
  if (!shaRes.ok) throw new Error("按 tag 解析提交失败: GitHub API " + shaRes.status);
  const commit = await shaRes.json();
  const sourceSha = commit.sha;
  if (!/^[0-9a-f]{7,40}$/.test(sourceSha ?? "")) throw new Error("tag 提交 SHA 非法:" + String(sourceSha));
  const assetsBase = "https://github.com/a49a/clarora/releases/download/" + release.tag_name;
  // 平台状态以最新 Release 的实际资产为准(降级与告警统一由 mergeRemote 处理)。
  const platforms = {};
  for (const [name, conf] of Object.entries(local.platforms)) {
    if (local.mobile_release && (name === "android" || name === "ios")) continue;
    const asset = name !== "ios" && conf.asset_name ? assets.find(a => a.name === conf.asset_name) : null;
    const installer = name === "windows" ? assets.find(
      item => item.name === windowsInstallerName && item.browser_download_url === windowsInstallerUrl(release.tag_name)
    ) : null;
    const availableAsset = asset ?? installer;
    if (availableAsset) {
      platforms[name] = { ...conf, status: "released", asset_name: availableAsset.name, url: availableAsset.browser_download_url };
      if (name === "windows") platforms[name].installer_url = asset ? installer?.browser_download_url : undefined;
    } else {
      platforms[name] = { ...conf, status: "planned", url: undefined, channel: undefined };
    }
  }
  // iOS is a channel, not a universally installable IPA asset. Read only
  // metadata attached to this release and bound to its resolved source.
  const metadataAsset = assets.find(a => a.name === "release-metadata.json");
  if (metadataAsset) {
    const expected = assetsBase + "/release-metadata.json";
    if (metadataAsset.browser_download_url !== expected) throw new ReleaseMetadataError("发布元数据资产 URL 不匹配");
    const response = await fetch(expected, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error("发布元数据读取失败");
    const declared = await response.json();
    if (declared.tag !== release.tag_name || declared.version !== release.tag_name.replace(/^v/, "") || declared.source_sha !== sourceSha) {
      throw new ReleaseMetadataError("发布元数据版本或来源不匹配");
    }
    if (!local.mobile_release && declared.platforms?.ios?.status === "released" && iosChannel(declared.platforms.ios)) {
      platforms.ios = declared.platforms.ios;
    }
  }
  return {
    version: release.tag_name.replace(/^v/, ""),
    tag: release.tag_name,
    source_sha: sourceSha,
    assets_base: assetsBase,
    latest_url: release.html_url,
    ...(local.mobile_release ? { mobile_release: await fetchMobileMetadata(local) } : {}),
    platforms,
  };
}

async function loadMetadata() {
  const local = await loadLocalMetadata();
  const snapshot = () => mergeRemote(local, { ...local, platforms: Object.fromEntries(Object.entries(local.platforms).map(([name, entry]) => [name,
    entry.status === "released" && !entry.url && entry.asset_name && name !== "ios"
      ? { ...entry, url: `${local.assets_base}/${entry.asset_name}` } : entry])) });
  const metadataFile = process.env.CLARORA_RELEASE_METADATA;
  if (metadataFile) {
    const remote = JSON.parse(await readFile(pathToFileURL(metadataFile), "utf8"));
    return mergeRemote(local, remote);
  }
  if (!process.env.CLARORA_FETCH_RELEASE && !process.env.CI) return snapshot();
  try {
    return mergeRemote(local, await fetchLatestMetadata(local));
  } catch (err) {
    if (err instanceof ReleaseMetadataError) throw err;
    console.warn("GitHub Releases 拉取失败,使用本地 release-metadata.json: " + err.message);
    return snapshot();
  }
}

const escapeHtml = value => String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const downloadCopy = {
  zh: {
    available: "可下载",
    channelOpen: "渠道已开放",
    pending: "安装包待发布",
    noIosChannel: "目前没有可直接安装的公开版本。",
    macos: "下载 Mac 版",
    windows: "下载安装包",
    zip: "下载便携 ZIP",
    installer: "下载安装器",
    android: "下载 Android APK",
    testflight: "加入 TestFlight",
    appStore: "前往 App Store",
    install: { macos: "macOS 安装说明", windows: "Windows 安装说明", android: "Android 安装说明", ios: "查看 iOS 分发说明" },
    unavailable: { macos: "查看 macOS 安装说明", windows: "查看 Windows 安装说明", android: "查看 Android 安装说明", ios: "查看 iOS 分发说明" },
    installNote: { macos: "打开 DMG，拖入「应用程序」。", windows: "运行安装器，按提示安装。安装包未签名，可能触发 Windows SmartScreen 提示，请核对来源与 SHA-256 后选择「仍要运行」。", zip: "完整解压 ZIP 后打开 Clarora。" },
    analytics: "本站使用 Umami 统计页面访问和下载入口点击。",
    analyticsCloudflare: "本站使用 Cloudflare Web Analytics 统计页面访问（无 Cookie）。",
  },
  es: {
    available: "Disponible",
    channelOpen: "Canal abierto",
    pending: "Pendiente",
    noIosChannel: "Aún no hay una versión pública que puedas instalar directamente.",
    macos: "Descargar para Mac",
    windows: "Descargar paquete",
    zip: "Descargar ZIP portátil",
    installer: "Descargar instalador",
    android: "Descargar APK de Android",
    testflight: "Unirse a TestFlight",
    appStore: "Ir a App Store",
    install: { macos: "Instalación en macOS", windows: "Instalación en Windows", android: "Instalación en Android", ios: "Ver distribución de iOS" },
    unavailable: { macos: "Ver instalación en macOS", windows: "Ver instalación en Windows", android: "Ver instalación en Android", ios: "Ver distribución de iOS" },
    installNote: { macos: "Abre el DMG y arrastra Clarora a Aplicaciones.", windows: "Ejecuta el instalador y sigue las instrucciones. El instalador no está firmado y puede mostrar un aviso de SmartScreen; verifica el origen y la suma SHA-256 antes de elegir «Ejecutar de todas formas».", zip: "Descomprime el ZIP por completo y abre Clarora." },
    analytics: "Este sitio usa Umami para contar visitas y clics en las descargas.",
    analyticsCloudflare: "Este sitio usa Cloudflare Web Analytics para contar visitas (sin cookies).",
  },
};

function renderDownload(name, platform, lang, trackDownloads, mirrors = []) {
  const copy = downloadCopy[lang];
  const released = platform.status === "released";
  const guide = lang === "es" ? "./guide.es.html" : "./guide.html";
  const help = `${guide}#install-${name}`;
  const version = `${platform.version}${platform.family === "rn" ? " RN" : ""}`;
  const badge = released
    ? `${version} ${name === "ios" ? copy.channelOpen : copy.available}`
    : copy.pending;
  if (!released) {
    const notice = name === "ios" ? `<p class="download-option-note">${copy.noIosChannel}</p>` : "";
    return { badge, actions: `${notice}<a class="text-link" data-download="${name}" href="${help}">${copy.unavailable[name]}</a>` };
  }

  const link = (url, label, kind, { secondary = false, installer = false, mirror = false } = {}) => {
    const event = trackDownloads ? ` data-umami-event="download-${kind}"` : "";
    const attribute = installer ? "data-windows-installer" : `data-download="${name}"`;
    const source = mirror ? ' data-download-source="mirror"' : "";
    const classes = secondary ? "text-link download-extra" : "button primary platform-download";
    return `<a class="${classes}" ${attribute}${source} href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"${event}>${label}</a>`;
  };
  const findMirror = officialUrl => (
    lang === "zh" && officialUrl
      ? mirrors.find(item => item.asset === officialUrl.split("/").at(-1))
      : undefined
  );

  const zip = name === "windows" && platform.asset_name?.endsWith(".zip");
  const installer = zip && platform.installer_url;
  const installerOnly = name === "windows" && platform.asset_name === windowsInstallerName;
  const label = name === "ios"
    ? (platform.channel === "testflight" ? copy.testflight : copy.appStore)
    : (installerOnly ? copy.installer : zip ? copy.zip : copy[name]);
  const primaryOfficial = installer || platform.url;
  const primaryMirror = findMirror(primaryOfficial);
  const primaryUrl = primaryMirror?.url ?? primaryOfficial;
  const primaryLabel = primaryMirror
    ? `${installer ? copy.installer : label}（第三方大陆加速镜像）`
    : (installer ? copy.installer : label);
  const primary = installer
    ? link(primaryUrl, primaryLabel, "windows-installer", { installer: true, mirror: Boolean(primaryMirror) })
    : link(primaryUrl, primaryLabel, installerOnly ? "windows-installer" : name, { mirror: Boolean(primaryMirror) });
  const zipMirror = installer ? findMirror(platform.url) : undefined;
  const additional = installer
    ? link(zipMirror?.url ?? platform.url, zipMirror ? `${copy.zip}（第三方大陆加速镜像）` : copy.zip, name, { secondary: true, mirror: Boolean(zipMirror) })
    : "";
  const officialLink = (url, text, attribute) =>
    `<a class="text-link download-official" ${attribute} href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  let officialLinks = "";
  if (lang === "zh") {
    if (installer && primaryMirror && zipMirror) {
      officialLinks = `<p class="download-official-row">GitHub 官方：${officialLink(installer, "安装器", "data-windows-installer-official")} · ${officialLink(platform.url, "便携 ZIP", `data-download-official="${name}"`)}</p>`;
    } else if (installer && primaryMirror) {
      officialLinks = officialLink(installer, "GitHub 官方下载（安装器）", "data-windows-installer-official");
    } else if (installer && zipMirror) {
      officialLinks = officialLink(platform.url, "GitHub 官方下载（便携 ZIP）", `data-download-official="${name}"`);
    } else if (primaryMirror) {
      officialLinks = officialLink(primaryOfficial, "GitHub 官方下载", `data-download-official="${name}"`);
    }
  }
  const note = installer ? copy.installNote.windows : (zip ? copy.installNote.zip : copy.installNote[name]);
  const instructions = note ? `<p class="download-option-note">${note}</p>` : "";
  const helpLink = `<a class="text-link download-help" href="${help}">${copy.install[name]}</a>`;
  const checksumGroups = [];
  if (lang === "zh" && mirrors.length) {
    const byAsset = new Map();
    for (const entry of mirrors) {
      const group = byAsset.get(entry.asset) ?? { ...entry, extras: [] };
      if (byAsset.has(entry.asset)) group.extras.push(entry.url);
      else byAsset.set(entry.asset, group);
    }
    checksumGroups.push(...byAsset.values());
  }
  const checksums = checksumGroups.length
    ? `<p class="download-mirror-note">加速按钮指向第三方镜像，并非 GitHub 官方源；请先核对下方 SHA-256 校验值，或改用上方的 GitHub 官方链接。</p><details class="download-mirror" open><summary>校验信息（SHA-256）</summary><div class="download-mirror-list">${checksumGroups.map(({ tag, asset, size, digest, extras }) => {
        const kind = { dmg: "macOS 磁盘映像", exe: "Windows 安装器", zip: "Windows 便携版", apk: "Android 安装包" }[asset.split(".").at(-1)];
        const extraLinks = extras.map((url, idx) =>
          `<p><a class="text-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">备用加速线路 ${idx + 1}（第三方镜像）</a></p>`
        ).join("");
        return `<div><p><strong>${kind} · ${escapeHtml(tag)}</strong></p>
          <p>${escapeHtml(asset)} · ${(size / 1048576).toFixed(1)} MiB</p><p>SHA-256 <code>${digest}</code></p>${extraLinks}</div>`;
      }).join("")}</div></details>`
    : "";
  return { badge, actions: [primary, instructions, additional, officialLinks, helpLink, checksums].filter(Boolean).join("\n              ") };
}

function analyticsConfig() {
  const cfToken = process.env.CLARORA_CF_ANALYTICS_TOKEN?.trim();
  if (cfToken) {
    if (!/^[0-9a-f]{32}$/i.test(cfToken)) {
      throw new Error("CLARORA_CF_ANALYTICS_TOKEN 必须是 Cloudflare Web Analytics 的 32 位十六进制 token");
    }
    const normalized = cfToken.toLowerCase();
    return {
      markup:
        '<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon=\'{"token":"' +
        normalized +
        '"}\'></script>',
      hasUmami: false,
    };
  }
  const websiteId = process.env.CLARORA_UMAMI_WEBSITE_ID?.trim();
  if (!websiteId) return { markup: "", hasUmami: false };
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(websiteId)) {
    throw new Error("CLARORA_UMAMI_WEBSITE_ID 必须是 Umami 的网站 UUID");
  }
  const scriptUrl = process.env.CLARORA_UMAMI_SCRIPT_URL?.trim();
  if (!validUrl(scriptUrl)) {
    throw new Error("CLARORA_UMAMI_SCRIPT_URL 必须是 HTTPS 跟踪脚本地址");
  }
  return {
    markup:
      '<script defer src="' + escapeHtml(new URL(scriptUrl).href) + '" referrerpolicy="no-referrer"\n' +
      '      data-website-id="' + websiteId + '" data-domains="' + siteBase.hostname + '" data-exclude-search="true"\n' +
      '      data-exclude-hash="true" data-do-not-track="true"></script>',
    hasUmami: true,
  };
}

export async function buildSite() {
  const analyticsState = analyticsConfig();
  const analytics = analyticsState.markup;
  const analyticsNotice = lang => {
    if (!analytics) return "";
    const text = analyticsState.hasUmami
      ? downloadCopy[lang].analytics
      : downloadCopy[lang].analyticsCloudflare;
    return `<div class="wrap"><p class="analytics-notice">${text}</p></div>`;
  };
  const metadata = await loadMetadata();
  const guide = JSON.parse(await readFile(new URL("guide-meta.json", root), "utf8"));
  if (!/^\d+\.\d+\.\d+$/.test(guide.version ?? "")) {
    throw new Error("guide-meta.json version 非法:" + guide.version);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(guide.reviewed ?? "")) {
    throw new Error("guide-meta.json reviewed 日期非法:" + guide.reviewed);
  }
  if (guide.version !== metadata.version) {
    console.warn(`手册核对于 v${guide.version},下载页当前为 v${metadata.version}`);
  }
  if (!/^\d+\.\d+\.\d+$/.test(metadata.version)) {
    throw new Error("release-metadata.json 版本非法:" + metadata.version);
  }
  if (metadata.tag !== "v" + metadata.version) {
    throw new Error("tag(" + metadata.tag + ") 必须为 v<版本> 且与 version(" + metadata.version + ") 一致");
  }
  if (!/^[0-9a-f]{7,40}$/.test(metadata.source_sha)) throw new Error("source_sha 缺失或非法");

  const released = Object.entries(metadata.platforms)
    .filter(([, p]) => p.status === "released")
    .map(([name, p]) => ({ name, ...p }));
  if (released.length === 0) throw new Error("没有任何 released 平台,请核对 release-metadata.json");
  for (const p of released) {
    if (p.name !== "ios" && !p.asset_name) throw new Error("released 平台 " + p.name + " 缺少 asset_name");
  }
  // 渲染一律使用解析后的平台 URL:元数据可提供自定义 HTTPS 下载地址;
  // 未提供时才按固定版本目录拼接,两种来源最终走同一条渲染路径。
  for (const p of Object.values(metadata.platforms)) {
    if (p.status === "released") {
      p.url ??= metadata.assets_base + "/" + p.asset_name;
      if (!validUrl(p.url)) throw new Error("下载 URL 非法");
      if (p === metadata.platforms.ios && !iosChannel(p)) throw new Error("iOS 分发渠道非法");
    }
  }

  const mirrors = await verifiedMirrors(metadata);

  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await cp(new URL("media/", root), new URL("media/", out), { recursive: true });
  for (const file of ["styles.css", "site.js", "site.es.js", "guide.css", "guide.js", "guide.es.js", "clarora-logo.svg", "favicon.svg", "favicon.png", "apple-touch-icon.png"]) {
    await copyFile(new URL(file, root), new URL(file, out));
  }

  // dist/config.js:运行时增强读取同一元数据来源
  const downloads = Object.fromEntries(Object.entries(metadata.platforms).map(([name, p]) => [name,
    p.status === "released" ? {url: p.url, version: p.version, tag: p.tag, family: p.family, channel: p.channel} : null]));
  const configJs = "window.CLARORA_SITE = " + JSON.stringify({repository: metadata.repository,
    latestUrl: metadata.latest_url, version: metadata.version, downloads}, null, 2) + ";\n";
  await writeFile(new URL("config.js", out), configJs);

  const requirementEs = {
    "安装器或便携 ZIP": "Instalador o ZIP portátil",
    "需设备验证": "Requiere verificación en dispositivo",
  };
  function requirementsFor(name, lang) {
    const platform = metadata.platforms[name] ?? {};
    const parts = String(platform.requirements ?? "").split(",").map(part => part.trim()).filter(Boolean);
    const translated = parts.map(part => lang === "es" ? (requirementEs[part] ?? part) : part);
    if (name === "windows" && platform.arch && !translated.some(part => part.toLowerCase() === String(platform.arch).toLowerCase())) {
      translated.splice(1, 0, String(platform.arch));
    }
    return translated.join(" · ");
  }
  async function renderIndex(source) {
    const lang = source.endsWith(".es.html") ? "es" : "zh";
    let html = await readFile(new URL(source, root), "utf8");
    for (const [name, platform] of Object.entries(metadata.platforms)) {
      const prefix = name.toUpperCase();
      const { badge, actions } = renderDownload(name, platform, lang, analyticsState.hasUmami, mirrors.get(name));
      html = html.replaceAll(`__${prefix}_BADGE__`, () => escapeHtml(badge));
      html = html.replaceAll(`__${prefix}_ACTIONS__`, () => actions);
      html = html.replaceAll(`__${prefix}_REQUIREMENTS__`, () => escapeHtml(requirementsFor(name, lang)));
    }
    const rendered = html
      .replaceAll("__REPOSITORY__", () => escapeHtml(metadata.repository))
      .replaceAll("__SITE_BASE__", siteBase.href)
      .replaceAll("__SITE_VERSION__", metadata.version)
      .replaceAll("__LATEST_URL__", () => escapeHtml(metadata.latest_url))
      .replace("__UMAMI_SCRIPT__", () => analytics)
      .replace("__UMAMI_NOTICE__", () => analyticsNotice(lang));
    const plain = value => value
      .replace(/<[^>]*>/g, " ")
      .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/\s+/g, " ").trim();
    const faqSection = rendered.match(/<section class="faq[\s\S]*?<\/section>/)?.[0] ?? "";
    const faq = [];
    const pattern = /<details[^>]*>\s*<summary>([\s\S]*?)<span aria-hidden="true">\+<\/span>\s*<\/summary>\s*<p>([\s\S]*?)<\/p>\s*<\/details>/g;
    for (const match of faqSection.matchAll(pattern)) {
      const question = plain(match[1]);
      const answer = plain(match[2]);
      if (question && answer) faq.push({ "@type": "Question", name: question, acceptedAnswer: { "@type": "Answer", text: answer } });
    }
    const faqJson = faq.length ? `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: faq }).replace(/</g, "\\u003c")}</script>\n  ` : "";
    return faqJson ? rendered.replace("</head>", () => `${faqJson}</head>`) : rendered;
  }
  for (const file of ["index.html", "index.es.html"]) {
    await writeFile(new URL(file, out), await renderIndex(file));
  }
  for (const file of ["guide.html", "guide.es.html"]) {
    const lang = file.endsWith(".es.html") ? "es" : "zh";
    const mobileTag = metadata.mobile_release?.tag;
    const mobileVersion = metadata.mobile_release?.version;
    const mobileRelease = mobileTag ? `${metadata.repository}/releases/tag/${mobileTag}` : `${metadata.repository}/releases`;
    const source = await readFile(new URL(file, root), "utf8");
    const topicCount = (source.match(/data-guide-chapter/g) ?? []).length;
    const handbook = source
      .replaceAll("__SITE_BASE__", siteBase.href)
      .replaceAll("__REPOSITORY__", () => escapeHtml(metadata.repository))
      .replaceAll("__SITE_VERSION__", escapeHtml(metadata.version))
      .replaceAll("__LATEST_URL__", () => escapeHtml(metadata.latest_url))
      .replaceAll("__MOBILE_RELEASE_URL__", () => escapeHtml(mobileRelease))
      .replaceAll("__MOBILE_VERSION__", () => escapeHtml(mobileVersion ? `v${mobileVersion}` : "—"))
      .replaceAll("__GUIDE_VERSION__", escapeHtml(guide.version))
      .replaceAll("__GUIDE_REVIEWED__", escapeHtml(guide.reviewed))
      .replaceAll("__GUIDE_TOPIC_COUNT__", String(topicCount))
      .replaceAll("__CURRENT_YEAR__", String(new Date().getFullYear()))
      .replace("__UMAMI_SCRIPT__", () => analytics)
      .replace("__UMAMI_NOTICE__", () => analyticsNotice(lang));
    await writeFile(new URL(file, out), handbook);
  }

  // dist/release-metadata.json:构建实际使用的解析结果,postbuild 的 --dist
  // 校验以这份为准,避免"构建用新版本、检查读本地旧元数据"的错位。
  const distMeta = mirrors.size ? { ...metadata, mirrors: Object.fromEntries(mirrors) } : metadata;
  await writeFile(new URL("release-metadata.json", out), JSON.stringify(distMeta, null, 2) + "\n");

  const sitemapPages = [
    { zh: "", es: "index.es.html" },
    { zh: "guide.html", es: "guide.es.html" },
  ];
  const sitemapUrls = sitemapPages.flatMap(({ zh, es }) =>
    [zh, es].map(path => {
      const alternates = [
        ["zh-CN", zh],
        ["es", es],
        ["x-default", zh],
      ].map(([hreflang, target]) =>
        `    <xhtml:link rel="alternate" hreflang="${hreflang}" href="${escapeHtml(new URL(target, siteBase).href)}" />`
      ).join("\n");
      return `  <url>\n    <loc>${escapeHtml(new URL(path, siteBase).href)}</loc>\n    <lastmod>${escapeHtml(guide.reviewed)}</lastmod>\n${alternates}\n  </url>`;
    })
  ).join("\n");
  await writeFile(
    new URL("sitemap.xml", out),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${sitemapUrls}\n</urlset>\n`,
  );
  await writeFile(
    new URL("robots.txt", out),
    `User-agent: *\nAllow: /\nSitemap: ${new URL("sitemap.xml", siteBase).href}\n`,
  );

  console.log("Static website built in dist/ (release " + metadata.tag + ", source " + (metadata.source_sha || "local") + ")");
  return metadata;
}

// 直接执行时构建;被 serve.mjs 等导入时只提供 buildSite()。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await buildSite();
}
