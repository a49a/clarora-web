import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export async function verifiedMirrors({ repository, platforms }) {
  const verified = new Map();
  if (process.env.CLARORA_SKIP_MIRRORS === "1") return verified;
  const configured = JSON.parse(await readFile(new URL("../download-mirrors.json", import.meta.url), "utf8"));
  const releases = new Map();
  const seen = new Set();
  const repoPath = /^https:\/\/github\.com\/([a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+)\/?$/.exec(repository)?.[1];
  if (!repoPath) return verified;
  const headers = { Accept: "application/vnd.github+json" };
  if (process.env.CLARORA_GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.CLARORA_GITHUB_TOKEN}`;
  }

  const candidates = [];
  for (const item of configured) {
    if (typeof item?.prefix === "string" && item.prefix.trim()) {
      const prefix = item.prefix.trim().endsWith("/") ? item.prefix.trim() : `${item.prefix.trim()}/`;
      const targets = Array.isArray(item.platforms) ? item.platforms : ["macos", "windows", "android"];
      for (const platform of targets) {
        const entry = platforms[platform];
        if (entry?.status !== "released" || !entry.tag) continue;
        const urls = platform === "windows"
          ? [entry.installer_url, entry.url].filter(Boolean)
          : [entry.url].filter(Boolean);
        for (const official of urls) {
          const asset = official.split("/").at(-1);
          if (asset) candidates.push({ platform, tag: entry.tag, asset, url: `${prefix}${official}` });
        }
      }
    } else if (item?.platform && item?.tag && item?.asset && item?.url) {
      candidates.push(item);
    }
  }

  for (const { platform, tag, asset, url } of candidates) {
    const suffix = { macos: /\.dmg$/, windows: /\.(?:exe|zip)$/, android: /\.apk$/ }[platform];
    if (!["macos", "windows", "android"].includes(platform) || !suffix.test(asset)
        || !/^[a-zA-Z0-9._-]+$/.test(asset)) continue;
    const entry = platforms[platform];
    if (entry?.status !== "released" || entry.tag !== tag) continue;
    const official = entry.asset_name === asset ? entry.url : entry.installer_url;
    const expected = `https://github.com/${repoPath}/releases/download/${tag}/${asset}`;
    if (official !== expected) continue;

    try {
      const mirror = new URL(url);
      if (mirror.protocol !== "https:" || mirror.username || mirror.password || mirror.hash ||
          ["github.com", "api.github.com", "release-assets.githubusercontent.com"].includes(mirror.hostname)) {
        throw new Error("需要独立的 HTTPS 文件下载地址");
      }
      const key = JSON.stringify([platform, asset, mirror.href]);
      if (seen.has(key)) continue;
      seen.add(key);

      if (!releases.has(tag)) {
        const response = await fetch(`https://api.github.com/repos/${repoPath}/releases/tags/${tag}`,
          { headers, signal: AbortSignal.timeout(10_000), redirect: "error" });
        if (!response.ok) throw new Error("无法读取 GitHub 发行资产");
        const release = await response.json();
        if (release.tag_name !== tag || release.draft || release.prerelease) throw new Error("发行版本不一致");
        releases.set(tag, release.assets);
      }
      const source = releases.get(tag).find(item => item.browser_download_url === official);
      const digest = source?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
      if (!digest || !Number.isSafeInteger(source.size) || source.size <= 0) throw new Error("发行资产缺少 SHA-256 或大小");

      const response = await fetch(mirror, { signal: AbortSignal.timeout(120_000), redirect: "error" });
      if (!response.ok || !response.body) throw new Error("无法下载备用文件");
      const hash = createHash("sha256");
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > source.size) throw new Error("备用文件大小不一致");
        hash.update(chunk);
      }
      if (size !== source.size || hash.digest("hex") !== digest) throw new Error("备用文件与发行资产不一致");
      const options = verified.get(platform) ?? [];
      options.push({ tag, asset, url: mirror.href, size, digest });
      verified.set(platform, options);
    } catch (error) {
      console.warn(`跳过备用下载 ${platform} ${tag} ${asset}: ${error.message}`);
    }
  }
  return verified;
}
