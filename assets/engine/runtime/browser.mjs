import { chromium } from "playwright-core";
import http from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import path from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".ply": "application/octet-stream",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

function findChromeExecutable() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const candidates =
    process.platform === "darwin"
      ? [
          "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
          "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
      : process.platform === "win32"
        ? [
            "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
            "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
          ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

function serveFile(res, rootAbs, relPath) {
  const safeRel = relPath.replace(/^\/+/, "") || "index.html";
  const target = path.resolve(rootAbs, safeRel);
  if (target !== rootAbs && !target.startsWith(rootAbs + path.sep)) {
    res.statusCode = 403;
    res.end("Forbidden");
    return;
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    res.statusCode = 404;
    res.end("Not Found");
    return;
  }
  const ext = path.extname(target).toLowerCase();
  res.setHeader("Content-Type", MIME[ext] || "application/octet-stream");
  res.setHeader("Cache-Control", "no-store");
  createReadStream(target).pipe(res);
}

function startStaticServer(distDir, packDir) {
  const distAbs = path.resolve(distDir);
  const packAbs = path.resolve(packDir);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || "/").split("?")[0];
      let decoded;
      try {
        decoded = decodeURIComponent(cleanUrl);
      } catch {
        res.statusCode = 400;
        res.end("Bad URL");
        return;
      }
      if (decoded.startsWith("/pack/")) {
        serveFile(res, packAbs, decoded.slice("/pack/".length));
      } else {
        serveFile(res, distAbs, decoded === "/" ? "index.html" : decoded);
      }
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

export async function studio(viewport, route, { outDir = "dist", packDir }) {
  if (!existsSync(path.join(outDir, "index.html"))) {
    throw new Error(`Prebuilt engine dist not found: ${outDir}`);
  }
  if (!packDir || !existsSync(packDir)) {
    throw new Error(`Pack directory not found: ${packDir}`);
  }
  const server = await startStaticServer(outDir, packDir);

  let browser;
  const close = async () => {
    try {
      await server.close();
    } finally {
      await browser?.close();
    }
  };
  try {
    browser = await chromium.launch({
      executablePath: findChromeExecutable(),
      headless: true,
      args: [
        "--enable-gpu",
        "--run-all-compositor-stages-before-draw",
        "--disable-threaded-animation",
        "--disable-checker-imaging",
        "--disable-partial-raster",
        "--enable-webgl",
        "--ignore-gpu-blocklist",
        "--enable-unsafe-swiftshader",
        ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
      ],
    });
    const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    await page.goto(`http://127.0.0.1:${server.port}/${route}`);
    await page.waitForFunction(() => window.__polaroidStage?.isReady(), null, {
      timeout: 90000,
    });
    await page.evaluate(() => document.fonts.ready);
    return { page, errors, close };
  } catch (e) {
    await close();
    throw e;
  }
}
