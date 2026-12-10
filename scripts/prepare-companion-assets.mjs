import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { coreUrl } from "./lib/core-url.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

export const CANONICAL_SIZE = 512;
export const CANONICAL_BASELINE_Y = 506;
export const FRAME_SIZE = 384;
export const TARGET_BASELINE_Y = Math.round((CANONICAL_BASELINE_Y * FRAME_SIZE) / CANONICAL_SIZE);
export const BASELINE_TOLERANCE_PX = 1;
export const ALPHA_THRESHOLD = 20;

export const BUDGET_BYTES = Object.freeze({
  total: 600_000,
  perState: Object.freeze({
    typing: 250_000,
    sleep: 250_000,
    idle: 120_000,
    thinking: 80_000,
  }),
});

export const STATE_SPECS = Object.freeze({
  typing: Object.freeze({
    id: "typing",
    columns: 3,
    rows: 2,
    frames: 6,
    durationsMs: [150, 150, 150, 150, 150, 150],
    staticFrame: 0,
    speedDriver: "cps",
  }),
  idle: Object.freeze({
    id: "idle",
    columns: 2,
    rows: 1,
    frames: 2,
    durationsMs: [2800, 150],
    staticFrame: 0,
    speedDriver: "fixed",
  }),
  thinking: Object.freeze({
    id: "thinking",
    columns: 1,
    rows: 1,
    frames: 1,
    durationsMs: [0],
    staticFrame: 0,
    speedDriver: "fixed",
  }),
  sleep: Object.freeze({
    id: "sleep",
    columns: 3,
    rows: 2,
    frames: 6,
    durationsMs: [500, 500, 500, 500, 500, 500],
    staticFrame: 0,
    speedDriver: "fixed",
  }),
});

const QUALITY_LADDER = [88, 84, 80, 76, 72];
const DARK_HEX = "#110e1b";
const LIGHT_HEX = "#fbf8fd";
const DARK_RGBA = { r: 17, g: 14, b: 27, alpha: 1 };
const GENERATED_SHEET_RE = /^(typing|idle|thinking|sleep)\.[a-f0-9]{8}\.webp$/;

export function defaultSourceDir(repoRoot = root) {
  return resolve(repoRoot, process.env.COMPANION_ASSETS_SRC ?? "../KuonShin/art/companion/raw-assets");
}

export function measureRgbaBounds(data, width, height, alphaThreshold = ALPHA_THRESHOLD) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  assert.ok(maxY >= 0, "Frame contains no visible pixels");
  return { minX, minY, maxX, maxY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

export function computeCanonicalPlacement(bounds, { horizontal = "keep", offsetX = null } = {}) {
  const top = CANONICAL_BASELINE_Y - bounds.height + 1;
  assert.ok(top >= 0, `Frame height ${bounds.height} exceeds canonical baseline ${CANONICAL_BASELINE_Y}`);
  const left =
    offsetX !== null
      ? offsetX
      : horizontal === "center"
        ? Math.round((CANONICAL_SIZE - bounds.width) / 2)
        : bounds.minX;
  assert.ok(left >= 0 && left + bounds.width <= CANONICAL_SIZE, `Horizontal placement [${left}, ${left + bounds.width}] out of ${CANONICAL_SIZE}px bounds`);
  return { left, top };
}

export function verifyBudget(entries) {
  let total = 0;
  for (const [state, bytes] of Object.entries(entries)) {
    const limit = BUDGET_BYTES.perState[state];
    assert.ok(typeof limit === "number", `Unknown companion state: ${state}`);
    assert.ok(bytes <= limit, `${state} spritesheet is ${bytes} bytes, exceeding ${limit} bytes`);
    total += bytes;
  }
  assert.ok(total <= BUDGET_BYTES.total, `Total spritesheets size is ${total} bytes, exceeding ${BUDGET_BYTES.total} bytes`);
  return total;
}

async function rawRgba(input, options) {
  return sharp(input, options).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

async function normalizeFrameTo384(input, { page, horizontal = "keep", offsetX = null } = {}) {
  const { data, info } = await rawRgba(input, page !== undefined ? { page } : undefined);
  const rawBounds = measureRgbaBounds(data, info.width, info.height, 10);

  const cropped = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
    .extract({ left: rawBounds.minX, top: rawBounds.minY, width: rawBounds.width, height: rawBounds.height })
    .png()
    .toBuffer();

  const placement = computeCanonicalPlacement(rawBounds, { horizontal, offsetX });
  const canonicalPng = await sharp({
    create: { width: CANONICAL_SIZE, height: CANONICAL_SIZE, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite([{ input: cropped, left: placement.left, top: placement.top }])
    .png()
    .toBuffer();

  const resized = await sharp(canonicalPng)
    .resize(FRAME_SIZE, FRAME_SIZE, { kernel: "lanczos3" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let frameData = resized.data;
  let bounds = measureRgbaBounds(frameData, FRAME_SIZE, FRAME_SIZE, ALPHA_THRESHOLD);

  const drift = TARGET_BASELINE_Y - bounds.maxY;
  if (drift !== 0 && Math.abs(drift) <= 2 && bounds.minY + drift >= 0 && bounds.maxY + drift < FRAME_SIZE) {
    const shifted = Buffer.alloc(frameData.length);
    for (let y = 0; y < FRAME_SIZE; y++) {
      const dstY = y + drift;
      if (dstY < 0 || dstY >= FRAME_SIZE) continue;
      frameData.copy(shifted, dstY * FRAME_SIZE * 4, y * FRAME_SIZE * 4, (y + 1) * FRAME_SIZE * 4);
    }
    frameData = shifted;
    bounds = measureRgbaBounds(frameData, FRAME_SIZE, FRAME_SIZE, ALPHA_THRESHOLD);
  }

  assert.ok(
    Math.abs(bounds.maxY - TARGET_BASELINE_Y) <= BASELINE_TOLERANCE_PX,
    `Frame desk baseline maxY=${bounds.maxY} outside ${TARGET_BASELINE_Y} ± ${BASELINE_TOLERANCE_PX}`,
  );

  const png = await sharp(frameData, { raw: { width: FRAME_SIZE, height: FRAME_SIZE, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();

  return { png, rgba: frameData, bounds, rawBounds, canonicalPlacement: placement };
}

async function loadStateFrames(srcDir) {
  const typing = [];
  for (let i = 1; i <= 6; i++) {
    typing.push(await normalizeFrameTo384(join(srcDir, "typing", `${String(i).padStart(2, "0")}.png`)));
  }

  const idle = [];
  for (let i = 1; i <= 2; i++) {
    idle.push(await normalizeFrameTo384(join(srcDir, "idle", `${String(i).padStart(2, "0")}.png`)));
  }

  const thinking = [
    await normalizeFrameTo384(join(srcDir, "thinking.png"), { horizontal: "center" }),
  ];

  const sleepPath = join(srcDir, "sleep.gif");
  const sleepMeta = await sharp(sleepPath, { animated: true }).metadata();
  assert.equal(sleepMeta.pages, STATE_SPECS.sleep.frames, `Expected ${STATE_SPECS.sleep.frames} frames in sleep.gif, got ${sleepMeta.pages}`);
  const sleep = [];
  for (let page = 0; page < sleepMeta.pages; page++) {
    sleep.push(await normalizeFrameTo384(sleepPath, { page }));
  }

  return { typing, idle, thinking, sleep };
}

async function composeSpriteSheet(spec, frames, quality) {
  const width = spec.columns * FRAME_SIZE;
  const height = spec.rows * FRAME_SIZE;
  const composites = frames.map((frame, index) => ({
    input: frame.png,
    left: (index % spec.columns) * FRAME_SIZE,
    top: Math.floor(index / spec.columns) * FRAME_SIZE,
  }));
  const buffer = await sharp({
    create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  })
    .composite(composites)
    .webp({ quality, alphaQuality: 100, effort: 6 })
    .toBuffer();

  const sha256 = createHash("sha256").update(buffer).digest("hex");
  return {
    buffer,
    width,
    height,
    quality,
    bytes: buffer.length,
    sha256,
    hash8: sha256.slice(0, 8),
    filename: `${spec.id}.${sha256.slice(0, 8)}.webp`,
  };
}

async function composeAllWithinBudget(stateFrames) {
  let lastComposed = null;
  let lastBytes = null;
  for (const quality of QUALITY_LADDER) {
    const composed = {};
    const byteMap = {};
    for (const stateId of Object.keys(STATE_SPECS)) {
      const sheet = await composeSpriteSheet(STATE_SPECS[stateId], stateFrames[stateId], quality);
      composed[stateId] = sheet;
      byteMap[stateId] = sheet.bytes;
    }
    lastComposed = composed;
    lastBytes = byteMap;
    const withinPerState = Object.entries(byteMap).every(([id, bytes]) => bytes <= BUDGET_BYTES.perState[id]);
    const total = Object.values(byteMap).reduce((sum, bytes) => sum + bytes, 0);
    if (withinPerState && total <= BUDGET_BYTES.total) {
      return { composed, totalBytes: verifyBudget(byteMap) };
    }
  }
  verifyBudget(lastBytes);
  return { composed: lastComposed, totalBytes: 0 };
}

function escapeXml(value) {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function svgLayer(width, height, body) {
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`,
  );
}

async function renderStateSheet(stateId, frames, outPath) {
  const pad = 20;
  const headerH = 44;
  const labelH = 26;
  const gap = 16;
  const cellW = FRAME_SIZE;
  const cellH = FRAME_SIZE + labelH;
  const singleFrame = frames.length === 1;
  const themes = [
    { label: "DARK", bg: DARK_HEX, fg: "#ece8f4", stroke: "rgba(236,232,244,0.18)" },
    { label: "LIGHT", bg: LIGHT_HEX, fg: "#231d33", stroke: "rgba(35,29,51,0.16)" },
  ];

  const width = singleFrame
    ? pad * 2 + cellW * 2 + gap
    : pad * 2 + frames.length * cellW + (frames.length - 1) * gap;
  const height = singleFrame
    ? headerH + cellH + pad * 2
    : headerH + cellH * 2 + pad * 3;

  const bgShapes = [`<rect x="0" y="0" width="${width}" height="${headerH}" fill="#171324"/>`];
  const fgShapes = [
    `<text x="${pad}" y="28" fill="#ece8f4" font-family="ui-monospace, Menlo, monospace" font-size="16" font-weight="600">${escapeXml(
      `${stateId.toUpperCase()} (${frames.length}f @ ${FRAME_SIZE}x${FRAME_SIZE}, baseline y=${TARGET_BASELINE_Y})`,
    )}</text>`,
  ];
  const composites = [];

  const pushCell = (frame, index, x, y, theme) => {
    const b = frame.bounds;
    composites.push({ input: frame.png, left: x, top: y });
    fgShapes.push(`<rect x="${x}" y="${y}" width="${FRAME_SIZE}" height="${FRAME_SIZE}" fill="none" stroke="${theme.stroke}" stroke-width="1"/>`);
    const baseY = y + TARGET_BASELINE_Y + 0.5;
    fgShapes.push(`<line x1="${x}" y1="${baseY}" x2="${x + FRAME_SIZE}" y2="${baseY}" stroke="#ff4d6d" stroke-width="1" stroke-dasharray="6 4"/>`);
    fgShapes.push(
      `<text x="${x + 4}" y="${y + FRAME_SIZE + 17}" fill="${theme.fg}" font-family="ui-monospace, Menlo, monospace" font-size="12">${escapeXml(
        `#${String(index + 1).padStart(2, "0")} ${theme.label} x=[${b.minX}..${b.maxX}] y=[${b.minY}..${b.maxY}]`,
      )}</text>`,
    );
  };

  if (singleFrame) {
    const halfW = Math.floor(width / 2);
    bgShapes.push(`<rect x="0" y="${headerH}" width="${halfW}" height="${height - headerH}" fill="${DARK_HEX}"/>`);
    bgShapes.push(`<rect x="${halfW}" y="${headerH}" width="${width - halfW}" height="${height - headerH}" fill="${LIGHT_HEX}"/>`);
    themes.forEach((theme, idx) => pushCell(frames[0], 0, pad + idx * (cellW + gap), headerH + pad, theme));
  } else {
    const darkTop = headerH + pad;
    const lightTop = headerH + cellH + pad * 2;
    bgShapes.push(`<rect x="0" y="${headerH}" width="${width}" height="${cellH + pad + Math.floor(pad / 2)}" fill="${DARK_HEX}"/>`);
    bgShapes.push(`<rect x="0" y="${lightTop - Math.floor(pad / 2)}" width="${width}" height="${height - (lightTop - Math.floor(pad / 2))}" fill="${LIGHT_HEX}"/>`);
    const rowTops = [darkTop, lightTop];
    themes.forEach((theme, rowIdx) => {
      frames.forEach((frame, i) => pushCell(frame, i, pad + i * (cellW + gap), rowTops[rowIdx], theme));
    });
  }

  await sharp({
    create: { width, height, channels: 4, background: DARK_RGBA },
  })
    .composite([
      { input: svgLayer(width, height, bgShapes.join("")), left: 0, top: 0 },
      ...composites,
      { input: svgLayer(width, height, fgShapes.join("")), left: 0, top: 0 },
    ])
    .png({ compressionLevel: 9 })
    .toFile(outPath);
}

async function renderDisplaySizesSheet(stateFrames, outPath) {
  const sizes = [
    { css: 88, dpr: 1, px: 88 },
    { css: 104, dpr: 1, px: 104 },
    { css: 112, dpr: 1, px: 112 },
    { css: 88, dpr: 2, px: 176 },
    { css: 104, dpr: 2, px: 208 },
    { css: 112, dpr: 2, px: 224 },
  ];
  const stateOrder = ["typing", "idle", "thinking", "sleep"];
  const pad = 24;
  const headerH = 48;
  const colGap = 24;
  const groupGap = 18;
  const maxPx = 224;
  const blockH = maxPx + 42;
  const colWidths = sizes.map((s) => Math.max(s.px, 118));
  const rowContentW = colWidths.reduce((sum, w) => sum + w, 0) + (colWidths.length - 1) * colGap;
  const width = pad * 2 + 96 + rowContentW;
  const themes = [
    { name: "DARK #110e1b", bg: DARK_HEX, fg: "#ece8f4", stroke: "rgba(236,232,244,0.16)" },
    { name: "LIGHT #fbf8fd", bg: LIGHT_HEX, fg: "#231d33", stroke: "rgba(35,29,51,0.14)" },
  ];
  const sectionH = stateOrder.length * (blockH + groupGap) + 36;
  const height = headerH + themes.length * sectionH + pad;

  const bgShapes = [`<rect x="0" y="0" width="${width}" height="${headerH}" fill="#171324"/>`];
  const fgShapes = [
    `<text x="${pad}" y="30" fill="#ece8f4" font-family="ui-monospace, Menlo, monospace" font-size="16" font-weight="600">DISPLAY SIZES STRIP: 88px / 104px / 112px at 1x and 2x (Dark &amp; Light)</text>`,
  ];
  const composites = [];

  for (let tIdx = 0; tIdx < themes.length; tIdx++) {
    const theme = themes[tIdx];
    const secTop = headerH + tIdx * sectionH;
    bgShapes.push(`<rect x="0" y="${secTop}" width="${width}" height="${sectionH}" fill="${theme.bg}"/>`);
    fgShapes.push(
      `<text x="${pad}" y="${secTop + 24}" fill="${theme.fg}" font-family="ui-monospace, Menlo, monospace" font-size="14" font-weight="600">${theme.name}</text>`,
    );

    for (let sIdx = 0; sIdx < stateOrder.length; sIdx++) {
      const stateId = stateOrder[sIdx];
      const rowTop = secTop + 36 + sIdx * (blockH + groupGap);
      fgShapes.push(
        `<text x="${pad}" y="${rowTop + maxPx / 2}" fill="${theme.fg}" font-family="ui-monospace, Menlo, monospace" font-size="13" font-weight="600">${stateId}</text>`,
      );

      let cursorX = pad + 96;
      for (let cIdx = 0; cIdx < sizes.length; cIdx++) {
        const sz = sizes[cIdx];
        const colW = colWidths[cIdx];
        const imgX = cursorX + Math.floor((colW - sz.px) / 2);
        const imgY = rowTop + (maxPx - sz.px);
        const scaled = await sharp(stateFrames[stateId][0].png)
          .resize(sz.px, sz.px, { kernel: "lanczos3" })
          .png()
          .toBuffer();
        composites.push({ input: scaled, left: imgX, top: imgY });
        fgShapes.push(`<rect x="${imgX}" y="${imgY}" width="${sz.px}" height="${sz.px}" fill="none" stroke="${theme.stroke}" stroke-width="1"/>`);
        fgShapes.push(
          `<text x="${cursorX + colW / 2}" y="${rowTop + maxPx + 20}" text-anchor="middle" fill="${theme.fg}" font-family="ui-monospace, Menlo, monospace" font-size="12">${sz.css}px @${sz.dpr}x (${sz.px}px)</text>`,
        );
        cursorX += colW + colGap;
      }
    }
  }

  await sharp({
    create: { width, height, channels: 4, background: DARK_RGBA },
  })
    .composite([
      { input: svgLayer(width, height, bgShapes.join("")), left: 0, top: 0 },
      ...composites,
      { input: svgLayer(width, height, fgShapes.join("")), left: 0, top: 0 },
    ])
    .png({ compressionLevel: 9 })
    .toFile(outPath);
}

async function tintWithOpacity(rgba, opacity, tint) {
  const out = Buffer.alloc(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3];
    if (a === 0) continue;
    out[i] = Math.round(rgba[i] * (1 - tint.mix) + tint.r * tint.mix);
    out[i + 1] = Math.round(rgba[i + 1] * (1 - tint.mix) + tint.g * tint.mix);
    out[i + 2] = Math.round(rgba[i + 2] * (1 - tint.mix) + tint.b * tint.mix);
    out[i + 3] = Math.round(a * opacity);
  }
  return sharp(out, { raw: { width: FRAME_SIZE, height: FRAME_SIZE, channels: 4 } }).png().toBuffer();
}

function measureDeskRowBounds(rgba) {
  let minX = FRAME_SIZE;
  let maxX = -1;
  const yStart = Math.max(0, TARGET_BASELINE_Y - 12);
  const yEnd = Math.min(FRAME_SIZE - 1, TARGET_BASELINE_Y + 1);
  for (let y = yStart; y <= yEnd; y++) {
    for (let x = 0; x < FRAME_SIZE; x++) {
      if (rgba[(y * FRAME_SIZE + x) * 4 + 3] > ALPHA_THRESHOLD) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
      }
    }
  }
  return { minX, maxX, width: maxX - minX + 1 };
}

async function renderOverlayAlignmentSheet(stateFrames, outPath) {
  const pairs = [
    {
      title: "idle[0] (cyan) vs thinking[0] (amber)",
      aName: "idle",
      bName: "thinking",
      a: stateFrames.idle[0],
      b: stateFrames.thinking[0],
    },
    {
      title: "idle[0] (cyan) vs sleep[0] (amber)",
      aName: "idle",
      bName: "sleep",
      a: stateFrames.idle[0],
      b: stateFrames.sleep[0],
    },
    {
      title: "idle[0] (cyan) vs typing[0] (amber)",
      aName: "idle",
      bName: "typing",
      a: stateFrames.idle[0],
      b: stateFrames.typing[0],
    },
  ];

  const pad = 24;
  const gap = 24;
  const headerH = 56;
  const captionH = 72;
  const cellW = FRAME_SIZE;
  const cellH = FRAME_SIZE + captionH;
  const width = pad * 2 + pairs.length * cellW + (pairs.length - 1) * gap;
  const darkTop = headerH;
  const lightTop = headerH + cellH + pad;
  const height = lightTop + cellH + pad;

  const bgShapes = [
    `<rect x="0" y="0" width="${width}" height="${headerH}" fill="#171324"/>`,
    `<rect x="0" y="${darkTop - 8}" width="${width}" height="${cellH + pad}" fill="${DARK_HEX}"/>`,
    `<rect x="0" y="${lightTop - 8}" width="${width}" height="${cellH + pad + 8}" fill="${LIGHT_HEX}"/>`,
  ];
  const fgShapes = [
    `<text x="${pad}" y="26" fill="#ece8f4" font-family="ui-monospace, Menlo, monospace" font-size="16" font-weight="600">OVERLAY ALIGNMENT CHECK (384x384, Red = y=${TARGET_BASELINE_Y} baseline, Cyan = A desk x, Amber = B desk x)</text>`,
    `<text x="${pad}" y="46" fill="#a59fb8" font-family="ui-monospace, Menlo, monospace" font-size="12">Top row: Dark #110e1b | Bottom row: Light #fbf8fd | thinking horizontally centered (left=${stateFrames.thinking[0].canonicalPlacement.left} on 512px)</text>`,
  ];
  const composites = [];

  for (const theme of [
    { top: darkTop, fg: "#ece8f4", muted: "#a59fb8", border: "rgba(236,232,244,0.18)" },
    { top: lightTop, fg: "#231d33", muted: "#6b6280", border: "rgba(35,29,51,0.16)" },
  ]) {
    for (let i = 0; i < pairs.length; i++) {
      const pair = pairs[i];
      const x = pad + i * (cellW + gap);
      const y = theme.top;
      const aLayer = await tintWithOpacity(pair.a.rgba, 0.58, { r: 64, g: 224, b: 255, mix: 0.25 });
      const bLayer = await tintWithOpacity(pair.b.rgba, 0.58, { r: 255, g: 196, b: 64, mix: 0.25 });
      composites.push({ input: aLayer, left: x, top: y });
      composites.push({ input: bLayer, left: x, top: y });

      const deskA = measureDeskRowBounds(pair.a.rgba);
      const deskB = measureDeskRowBounds(pair.b.rgba);

      fgShapes.push(`<rect x="${x}" y="${y}" width="${FRAME_SIZE}" height="${FRAME_SIZE}" fill="none" stroke="${theme.border}" stroke-width="1"/>`);
      const baseY = y + TARGET_BASELINE_Y + 0.5;
      fgShapes.push(`<line x1="${x}" y1="${baseY}" x2="${x + FRAME_SIZE}" y2="${baseY}" stroke="#ff4d6d" stroke-width="1.5"/>`);
      fgShapes.push(`<line x1="${x + deskA.minX + 0.5}" y1="${y}" x2="${x + deskA.minX + 0.5}" y2="${y + FRAME_SIZE}" stroke="#38bdf8" stroke-width="1" stroke-dasharray="5 4"/>`);
      fgShapes.push(`<line x1="${x + deskA.maxX + 0.5}" y1="${y}" x2="${x + deskA.maxX + 0.5}" y2="${y + FRAME_SIZE}" stroke="#38bdf8" stroke-width="1" stroke-dasharray="5 4"/>`);
      fgShapes.push(`<line x1="${x + deskB.minX + 0.5}" y1="${y}" x2="${x + deskB.minX + 0.5}" y2="${y + FRAME_SIZE}" stroke="#f59e0b" stroke-width="1" stroke-dasharray="3 3"/>`);
      fgShapes.push(`<line x1="${x + deskB.maxX + 0.5}" y1="${y}" x2="${x + deskB.maxX + 0.5}" y2="${y + FRAME_SIZE}" stroke="#f59e0b" stroke-width="1" stroke-dasharray="3 3"/>`);

      fgShapes.push(
        `<text x="${x + 2}" y="${y + FRAME_SIZE + 18}" fill="${theme.fg}" font-family="ui-monospace, Menlo, monospace" font-size="12" font-weight="600">${escapeXml(pair.title)}</text>`,
      );
      fgShapes.push(
        `<text x="${x + 2}" y="${y + FRAME_SIZE + 36}" fill="#38bdf8" font-family="ui-monospace, Menlo, monospace" font-size="11">${escapeXml(
          `${pair.aName}: desk x=[${deskA.minX}..${deskA.maxX}] (w=${deskA.width}) top=${pair.a.bounds.minY} maxY=${pair.a.bounds.maxY}`,
        )}</text>`,
      );
      fgShapes.push(
        `<text x="${x + 2}" y="${y + FRAME_SIZE + 52}" fill="#d97706" font-family="ui-monospace, Menlo, monospace" font-size="11">${escapeXml(
          `${pair.bName}: desk x=[${deskB.minX}..${deskB.maxX}] (w=${deskB.width}) top=${pair.b.bounds.minY} maxY=${pair.b.bounds.maxY}`,
        )}</text>`,
      );
      fgShapes.push(
        `<text x="${x + 2}" y="${y + FRAME_SIZE + 67}" fill="${theme.muted}" font-family="ui-monospace, Menlo, monospace" font-size="11">${escapeXml(
          `delta maxY=${pair.b.bounds.maxY - pair.a.bounds.maxY}px | delta deskL=${deskB.minX - deskA.minX}px delta deskR=${deskB.maxX - deskA.maxX}px`,
        )}</text>`,
      );
    }
  }

  await sharp({
    create: { width, height, channels: 4, background: DARK_RGBA },
  })
    .composite([
      { input: svgLayer(width, height, bgShapes.join("")), left: 0, top: 0 },
      ...composites,
      { input: svgLayer(width, height, fgShapes.join("")), left: 0, top: 0 },
    ])
    .png({ compressionLevel: 9 })
    .toFile(outPath);
}

function cleanStaleSheets(outDir, keepNames) {
  if (!existsSync(outDir)) return;
  for (const name of readdirSync(outDir)) {
    if (GENERATED_SHEET_RE.test(name) && !keepNames.has(name)) {
      unlinkSync(join(outDir, name));
    }
  }
}

async function uploadAssets(manifest, outDir, { target, dryRun }) {
  const publishPath = join(root, ".local/publish.json");
  const config = existsSync(publishPath) ? JSON.parse(readFileSync(publishPath, "utf8")) : {};
  const server = config[target];
  if (!dryRun && !server?.token) {
    throw new Error(`Missing ${target} publish config in .local/publish.json`);
  }
  const urls = {};
  for (const [stateId, item] of Object.entries(manifest.states)) {
    const filePath = join(outDir, item.file);
    if (dryRun) {
      urls[stateId] = `https://dry-run.local/companion/${encodeURIComponent(item.file)}`;
      console.log(`[dry-run] POST ${server?.api ? coreUrl(server.api, "/files/upload?type=image") : "/files/upload?type=image"} <- ${item.file} (${item.bytes} bytes, sha256=${item.sha256.slice(0, 12)})`);
      continue;
    }
    const form = new FormData();
    form.append("file", new Blob([readFileSync(filePath)], { type: "image/webp" }), basename(filePath));
    const res = await fetch(coreUrl(server.api, "/files/upload?type=image"), {
      method: "POST",
      headers: { "x-api-key": server.token },
      body: form,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.url) {
      throw new Error(`Upload ${item.file} failed (HTTP ${res.status}): ${JSON.stringify(data)}`);
    }
    urls[stateId] = data.url;
    console.log(`Uploaded ${item.file} -> ${data.url}`);
  }
  console.log("\ntheme/yozora companion snippet:");
  console.log(JSON.stringify({ companion: urls }, null, 2));
  return urls;
}

export async function prepareCompanionAssets({
  srcDir = defaultSourceDir(),
  outDir = join(root, ".local/companion-assets"),
  sheetsDir = join(root, ".workflow/companion-contact-sheets"),
  generateSheets = true,
  upload = false,
  target = "local",
  dryRun = false,
} = {}) {
  assert.ok(existsSync(srcDir), `Companion raw assets directory not found: ${srcDir}`);
  const stateFrames = await loadStateFrames(srcDir);
  const { composed, totalBytes } = await composeAllWithinBudget(stateFrames);

  mkdirSync(outDir, { recursive: true });
  const keepNames = new Set(Object.values(composed).map((s) => s.filename));
  cleanStaleSheets(outDir, keepNames);

  const statesManifest = {};
  for (const stateId of Object.keys(STATE_SPECS)) {
    const spec = STATE_SPECS[stateId];
    const sheet = composed[stateId];
    const outPath = join(outDir, sheet.filename);
    writeFileSync(outPath, sheet.buffer);
    statesManifest[stateId] = {
      file: sheet.filename,
      columns: spec.columns,
      rows: spec.rows,
      frames: spec.frames,
      width: sheet.width,
      height: sheet.height,
      durationsMs: spec.durationsMs,
      staticFrame: spec.staticFrame,
      speedDriver: spec.speedDriver,
      quality: sheet.quality,
      bytes: sheet.bytes,
      sha256: sheet.sha256,
      frameMaxY: stateFrames[stateId].map((f) => f.bounds.maxY),
      frameBounds: stateFrames[stateId].map((f) => f.bounds),
    };
  }

  const manifest = {
    version: 1,
    frameSize: FRAME_SIZE,
    baselineY: TARGET_BASELINE_Y,
    totalBytes,
    states: statesManifest,
  };

  writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const sheets = [];
  if (generateSheets) {
    mkdirSync(sheetsDir, { recursive: true });
    const tasks = [
      ["sheet-typing.png", (p) => renderStateSheet("typing", stateFrames.typing, p)],
      ["sheet-idle.png", (p) => renderStateSheet("idle", stateFrames.idle, p)],
      ["sheet-thinking.png", (p) => renderStateSheet("thinking", stateFrames.thinking, p)],
      ["sheet-sleep.png", (p) => renderStateSheet("sleep", stateFrames.sleep, p)],
      ["sheet-display-sizes.png", (p) => renderDisplaySizesSheet(stateFrames, p)],
      ["sheet-overlay-alignment.png", (p) => renderOverlayAlignmentSheet(stateFrames, p)],
    ];
    for (const [name, fn] of tasks) {
      const sheetPath = join(sheetsDir, name);
      await fn(sheetPath);
      sheets.push(sheetPath);
    }
  }

  if (upload) {
    await uploadAssets(manifest, outDir, { target, dryRun });
  }

  return { manifest, outDir, sheets };
}

function parseCliArgs(argv) {
  const opts = { generateSheets: true, upload: false, target: "local", dryRun: false };
  const nextPath = (flag, index) => {
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${flag}`);
    return resolve(value);
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--src") {
      opts.srcDir = nextPath(arg, i);
      i++;
    } else if (arg === "--out") {
      opts.outDir = nextPath(arg, i);
      i++;
    } else if (arg === "--sheets-out") {
      opts.sheetsDir = nextPath(arg, i);
      i++;
    } else if (arg === "--no-sheets") opts.generateSheets = false;
    else if (arg === "--upload") opts.upload = true;
    else if (arg === "--prod") opts.target = "prod";
    else if (arg === "--dry-run") opts.dryRun = true;
    else throw new Error(`Unknown flag: ${arg}`);
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { manifest, outDir, sheets } = await prepareCompanionAssets(parseCliArgs(process.argv.slice(2)));
  console.log(`Output: ${outDir} (total ${manifest.totalBytes} bytes / ${BUDGET_BYTES.total} budget)`);
  for (const [id, info] of Object.entries(manifest.states)) {
    console.log(`  ${id.padEnd(8)} ${info.file}  ${info.width}x${info.height}  q=${info.quality}  ${info.bytes} bytes  maxY=[${info.frameMaxY.join(",")}]`);
  }
  if (sheets.length) {
    console.log(`Contact sheets (${sheets.length}):`);
    for (const p of sheets) console.log(`  ${p}`);
  }
}
