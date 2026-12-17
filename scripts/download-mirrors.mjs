import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { githubHeaders } from "./github-api.mjs";

const DEFAULT_FETCH_BUDGET_BYTES = 2 * 1024 ** 3;
const VERIFY_CONCURRENCY = 4;
const DEFAULT_CACHE_FILE = fileURLToPath(new URL("../.clarora-web-mirror-cache.json", import.meta.url));

function cacheFile() {
  return process.env.CLARORA_MIRROR_CACHE ? path.resolve(process.env.CLARORA_MIRROR_CACHE) : DEFAULT_CACHE_FILE;
}

async function readVerifiedCache() {
  try {
    const parsed = JSON.parse(await readFile(cacheFile(), "utf8"));
    return Array.isArray(parsed?.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

async function writeVerifiedCache(existing, verifiedEntries) {
  if (process.env.CLARORA_SKIP_MIRRORS === "1") return;
  const merged = new Map();
  for (const entry of existing) {
    if (entry?.platform && entry?.tag && entry?.asset && entry?.url && entry?.digest && entry?.size) {
      merged.set(JSON.stringify([entry.platform, entry.tag, entry.asset, entry.url]), entry);
    }
  }
  for (const entry of verifiedEntries) {
    merged.set(JSON.stringify([entry.platform, entry.tag, entry.asset, entry.url]), entry);
  }
  const entries = [...merged.values()].slice(-200);
  try {
    await writeFile(cacheFile(), `${JSON.stringify({ version: 1, entries }, null, 2)}\n`);
  } catch (error) {
    console.warn(`无法写入镜像校验缓存: ${error.message}`);
  }
}

function fetchBudgetBytes() {
  const configured = Number(process.env.CLARORA_MIRROR_FETCH_BUDGET_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_FETCH_BUDGET_BYTES;
}

export async function verifiedMirrors({ repository, platforms }) {
  const verified = new Map();
  if (process.env.CLARORA_SKIP_MIRRORS === "1") return verified;
  const configured = JSON.parse(await readFile(new URL("../download-mirrors.json", import.meta.url), "utf8"));
  const seen = new Set();
  const repoPath = /^https:\/\/github\.com\/([a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+)\/?$/.exec(repository)?.[1];
  if (!repoPath) return verified;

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

  const cachedEntries = await readVerifiedCache();
  const cacheByKey = new Map(cachedEntries.map(entry => [
    JSON.stringify([entry.platform, entry.tag, entry.asset, entry.url]),
    entry,
  ]));

  const pending = [];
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
      pending.push({ platform, tag, asset, official, mirror });
    } catch (error) {
      console.warn(`跳过备用下载 ${platform} ${tag} ${asset}: ${error.message}`);
    }
  }

  const releaseAssets = new Map();
  function assetsFor(tag) {
    if (!releaseAssets.has(tag)) {
      releaseAssets.set(tag, (async () => {
        const response = await fetch(`https://api.github.com/repos/${repoPath}/releases/tags/${tag}`,
          { headers: githubHeaders(), signal: AbortSignal.timeout(10_000), redirect: "error" });
        if (!response.ok) throw new Error("无法读取 GitHub 发行资产");
        const release = await response.json();
        if (release.tag_name !== tag || release.draft || release.prerelease) throw new Error("发行版本不一致");
        return release.assets;
      })());
    }
    return releaseAssets.get(tag);
  }

  const budget = fetchBudgetBytes();
  let reservedBytes = 0;
  const results = new Array(pending.length);
  let nextIndex = 0;
  async function verifyCandidate({ platform, tag, asset, official, mirror }) {
    const assets = await assetsFor(tag);
    const source = assets.find(item => item.browser_download_url === official);
    const digest = source?.digest?.match(/^sha256:([a-f0-9]{64})$/)?.[1];
    if (!digest || !Number.isSafeInteger(source.size) || source.size <= 0) throw new Error("发行资产缺少 SHA-256 或大小");
    const cacheKey = JSON.stringify([platform, tag, asset, mirror.href]);
    const cached = cacheByKey.get(cacheKey);
    if (cached && cached.size === source.size && cached.digest === digest) {
      return { platform, tag, asset, url: mirror.href, size: source.size, digest, cached: true };
    }
    if (reservedBytes + source.size > budget) throw new Error(`超出校验下载预算 (${budget} 字节)`);
    reservedBytes += source.size;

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
    return { platform, tag, asset, url: mirror.href, size, digest };
  }

  async function worker() {
    while (nextIndex < pending.length) {
      const index = nextIndex;
      nextIndex += 1;
      const candidate = pending[index];
      try {
        results[index] = await verifyCandidate(candidate);
      } catch (error) {
        console.warn(`跳过备用下载 ${candidate.platform} ${candidate.tag} ${candidate.asset}: ${error.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(VERIFY_CONCURRENCY, pending.length) }, () => worker()));

  const cacheWrites = [];
  for (const result of results) {
    if (!result) continue;
    const { platform, cached, ...option } = result;
    const options = verified.get(platform) ?? [];
    options.push(option);
    verified.set(platform, options);
    if (!cached) cacheWrites.push({ platform, ...option });
  }
  if (cacheWrites.length) await writeVerifiedCache(cachedEntries, cacheWrites);
  return verified;
}
