import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("../dist/", import.meta.url));
const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
  ".vtt": "text/vtt; charset=utf-8",
  ".srt": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};
const allowed = new Set([
  "/index.html", "/index.es.html", "/guide.html", "/guide.es.html",
  "/site.js", "/site.es.js", "/guide.js", "/guide.es.js", "/styles.css", "/guide.css",
  "/config.js", "/release-metadata.json", "/robots.txt", "/sitemap.xml",
  "/clarora-logo.svg", "/favicon.svg", "/favicon.png", "/apple-touch-icon.png",
]);

export function staticSiteServer({ prefix = "" } = {}) {
  return createServer(async (req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const route = prefix && pathname.startsWith(prefix + "/") ? pathname.slice(prefix.length) : pathname;
    const file = route === "/" ? "/index.html" : route;
    if (!allowed.has(file) && !/^\/media\/[a-z0-9-]+(?:\.es)?\.(?:jpg|mp4|mp3|srt|vtt)$/.test(file)) {
      res.writeHead(404).end("Not found");
      return;
    }
    try {
      const data = await readFile(path.join(root, file));
      res.writeHead(200, {
        "Content-Type": types[path.extname(file)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      }).end(data);
    } catch (error) {
      if (error.code === "ENOENT") res.writeHead(404).end("Not found");
      else res.writeHead(500).end("Unable to serve file");
    }
  });
}

// Preview serves the same generated files as GitHub Pages.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.env.CLARORA_SKIP_MIRRORS ??= "1";
  const { buildSite } = await import("./build.mjs");
  await buildSite();
  const server = staticSiteServer();
  server.listen(Number(process.env.PORT || 4173), "127.0.0.1", () =>
    console.log(`Clarora website: http://127.0.0.1:${server.address().port}`));
}
