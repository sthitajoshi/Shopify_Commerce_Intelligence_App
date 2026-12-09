// Renders index.html frame by frame (deterministic: each frame is renderAt(t)) and encodes an MP4
// with the narration track and a soft subtitle track. Subtitles are also burned into the frames.
//   node scripts/render.mjs              full video → out/architecture-explainer.mp4
//   node scripts/render.mjs --stills     key frames → out/stills/*.png (for review)
//   node scripts/render.mjs --fps 30 --workers 4
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const ROOT = join(import.meta.dirname, "..");
const OUT = join(ROOT, "out");
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const FPS = Number(opt("fps", 30));
const WORKERS = Number(opt("workers", 4));
const URL_BASE = pathToFileURL(join(ROOT, "index.html")).href + "?capture";

/** Uses an already-installed Playwright Chromium (any revision) so nothing new is downloaded. */
function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const base = join(homedir(), "AppData", "Local", "ms-playwright");
  const dirs = existsSync(base)
    ? readdirSync(base)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
        .reverse()
    : [];
  for (const d of dirs) {
    const exe = join(base, d, "chrome-win64", "chrome.exe");
    if (existsSync(exe)) return exe;
  }
  return undefined; // fall back to Playwright's default lookup
}

function run(cmd, cmdArgs, stdin = false) {
  const p = spawn(cmd, cmdArgs, { stdio: [stdin ? "pipe" : "ignore", "ignore", "pipe"] });
  let err = "";
  p.stderr.on("data", (d) => (err += d));
  const done = new Promise((resolve, reject) =>
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${err.slice(-2000)}`)))),
  );
  return { p, done };
}

const write = (stream, buf) => new Promise((res) => (stream.write(buf) ? res() : stream.once("drain", res)));

async function newPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on("pageerror", (e) => {
    console.error("page error:", e.message);
    process.exitCode = 1;
  });
  await page.goto(URL_BASE);
  await page.waitForFunction(() => typeof window.renderAt === "function");
  await page.evaluate(() => document.fonts.ready);
  return page;
}

async function stills(browser) {
  const dir = join(OUT, "stills");
  mkdirSync(dir, { recursive: true });
  const T = JSON.parse(
    readFileSync(join(ROOT, "timeline.js"), "utf8")
      .replace(/^[\s\S]*?window\.TIMELINE = /, "")
      .replace(/;\s*$/, ""),
  );
  const times =
    opt("times", null)?.split(",").map(Number) ??
    T.beats.map((b) => +(b.start + (b.end - b.start) * 0.72).toFixed(2)).concat([0.5, T.total - 0.5]);
  const page = await newPage(browser);
  for (const t of times) {
    await page.evaluate((x) => window.renderAt(x), t);
    const file = join(dir, `t${String(t.toFixed(2)).padStart(7, "0")}.png`);
    await page.screenshot({ path: file });
    console.log(file);
  }
}

async function video(browser) {
  const total = await (await newPage(browser)).evaluate(() => window.TOTAL);
  const frames = Math.ceil(total * FPS);
  const segDir = join(OUT, "segments");
  rmSync(segDir, { recursive: true, force: true });
  mkdirSync(segDir, { recursive: true });
  const per = Math.ceil(frames / WORKERS);
  const started = Date.now();
  let doneFrames = 0;

  await Promise.all(
    Array.from({ length: WORKERS }, async (_, w) => {
      const from = w * per,
        to = Math.min(frames, from + per);
      if (from >= to) return;
      const page = await newPage(browser);
      const seg = join(segDir, `seg${w}.mp4`);
      const ff = run(
        "ffmpeg",
        [
          "-y",
          "-v",
          "error",
          "-f",
          "image2pipe",
          "-framerate",
          String(FPS),
          "-c:v",
          "mjpeg",
          "-i",
          "-",
          "-c:v",
          "libx264",
          "-preset",
          "medium",
          "-crf",
          "18",
          "-pix_fmt",
          "yuv420p",
          "-r",
          String(FPS),
          seg,
        ],
        true,
      );
      for (let f = from; f < to; f++) {
        await page.evaluate((x) => window.renderAt(x), f / FPS);
        const jpg = await page.screenshot({ type: "jpeg", quality: 92 });
        await write(ff.p.stdin, jpg);
        if (++doneFrames % 300 === 0) {
          const rate = doneFrames / ((Date.now() - started) / 1000);
          console.log(
            `${doneFrames}/${frames} frames · ${rate.toFixed(1)} fps · ~${Math.round((frames - doneFrames) / rate)} s left`,
          );
        }
      }
      ff.p.stdin.end();
      await ff.done;
      await page.close();
    }),
  );

  const list = join(segDir, "list.txt");
  writeFileSync(
    list,
    Array.from({ length: WORKERS }, (_, w) => `file 'seg${w}.mp4'`)
      .filter((_, w) => w * per < frames)
      .join("\n"),
  );
  const silent = join(segDir, "video.mp4");
  await run("ffmpeg", ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", silent]).done;
  const final = join(OUT, "architecture-explainer.mp4");
  await run("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-i",
    silent,
    "-i",
    join(OUT, "narration.wav"),
    "-i",
    join(OUT, "subtitles.srt"),
    "-map",
    "0:v",
    "-map",
    "1:a",
    "-map",
    "2:s",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-c:s",
    "mov_text",
    "-metadata:s:s:0",
    "language=eng",
    "-metadata:s:a:0",
    "language=eng",
    "-movflags",
    "+faststart",
    final,
  ]).done;
  console.log(`done: ${final} (${frames} frames in ${Math.round((Date.now() - started) / 1000)} s)`);
}

const browser = await chromium.launch({ executablePath: findChromium() });
try {
  if (args.includes("--stills")) await stills(browser);
  else await video(browser);
} finally {
  await browser.close();
}
