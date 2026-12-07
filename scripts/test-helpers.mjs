// Shared deterministic helpers for build, release-matrix, and browser test scripts.

export const SITE_INPUTS = [
  "index.html",
  "index.es.html",
  "guide.html",
  "guide.es.html",
  "guide-meta.json",
  "guide.css",
  "guide.js",
  "guide.es.js",
  "styles.css",
  "site.js",
  "site.es.js",
  "config.js",
  "clarora-logo.svg",
  "favicon.svg",
  "favicon.png",
  "apple-touch-icon.png",
  "media",
  "release-metadata.json",
  "download-mirrors.json",
  "package.json",
  "scripts",
];

export function mulberry32(seed) {
  let a = seed;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function validHttps(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function startServer(server) {
  return new Promise((resolve, reject) => {
    const onError = error => {
      server.off("error", onError);
      reject(error);
    };
    server.once("error", onError);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", onError);
      resolve();
    });
  });
}

export function closeServer(server) {
  return new Promise(resolve => server.close(resolve));
}
