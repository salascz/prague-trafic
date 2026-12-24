// Redraws docs/screenshots/ from the app's demo data and example journeys, so nobody's
// real stops or key can get in. Starts its own web server and headless Chrome with an
// empty profile, and stops both. Needs Node 22+ (built-in WebSocket) and Google Chrome.
//
//   node tools/screenshots.mjs        CHROME=/path/to/chrome to use another browser

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const out = join(root, "docs/screenshots");
const chromePath = process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".webmanifest": "application/manifest+json" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname));
  try {
    const file = join(root, path === "/" ? "index.html" : path);
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const profile = mkdtempSync(join(tmpdir(), "odjezdy-shots-"));
const chrome = spawn(chromePath, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });

try {
  const browserUrl = await new Promise((resolve, reject) => {
    let log = "";
    chrome.on("error", reject);
    chrome.stderr.on("data", (d) => {
      const m = /DevTools listening on (ws:\S+)/.exec((log += d));
      if (m) resolve(m[1]);
    });
    setTimeout(() => reject(new Error("Chrome did not start")), 15_000).unref();
  });
  const page = (await (await fetch(`http://${new URL(browserUrl).host}/json`)).json()).find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  const waiting = new Map();
  let id = 0;
  const errors = [];
  ws.addEventListener("message", ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      waiting.set(++id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (expression) => {
    for (let i = 0; i < 60; i++) {
      if (await run(`Boolean(${expression})`)) return;
      await sleep(250);
    }
    throw new Error(`Timed out: ${expression}`);
  };
  const shot = async (name) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, "base64"));
    console.log(`docs/screenshots/${name}.png`);
  };

  mkdirSync(out, { recursive: true });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  // Standing near the first stop of the example journey.
  await send("Browser.grantPermissions", { origin, permissions: ["geolocation"] });
  await send("Emulation.setGeolocationOverride", { latitude: 49.9875, longitude: 14.3625, accuracy: 20 });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    // A fixed morning, so the pictures always show the same demo trains.
    source: `localStorage.setItem("pt.settings", JSON.stringify({ language: "en" }));
      { const Real = Date, shift = Real.parse("2026-12-10T07:42:30+01:00") - Real.now();
        Date = class extends Real {
          constructor(...a) { a.length ? super(...a) : super(Real.now() + shift); }
          static now() { return Real.now() + shift; }
        }; }`,
  });
  await send("Emulation.setTimezoneOverride", { timezoneId: "Europe/Prague" });

  await send("Page.navigate", { url: `${origin}/?demo` });
  await until(`document.querySelector(".trip .walk") && document.querySelector(".live-chip")`);
  await sleep(500);
  await shot("connection");

  await run(`document.querySelector(".live-chip").click()`);
  await until(`document.querySelector("#vehicle-sheet .next-stops")`);
  await sleep(4000); // map tiles
  await shot("map");

  await run(`document.querySelector("[data-close]").click(); document.querySelector("#open-settings").click()`);
  await until(`document.querySelector(".je-legs")`);
  await run(`document.querySelector(".journeys-group").scrollIntoView()`);
  await sleep(500);
  await shot("journeys");

  if (errors.length) throw new Error(`Errors in the page:\n${errors.join("\n")}`);
  ws.close();
} finally {
  const gone = new Promise((r) => chrome.on("exit", r));
  chrome.kill();
  await Promise.race([gone, sleep(5000)]);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  server.close();
}
