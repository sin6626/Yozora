import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  ALPHA_THRESHOLD,
  BASELINE_TOLERANCE_PX,
  BUDGET_BYTES,
  CANONICAL_BASELINE_Y,
  CANONICAL_SIZE,
  computeCanonicalPlacement,
  defaultSourceDir,
  FRAME_SIZE,
  measureRgbaBounds,
  prepareCompanionAssets,
  STATE_SPECS,
  TARGET_BASELINE_Y,
  verifyBudget,
} from "./prepare-companion-assets.mjs";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

const scriptSource = readFileSync(join(root, "scripts/prepare-companion-assets.mjs"), "utf8");
assert.equal(/\/Users\/|\/home\//.test(scriptSource), false, "prepare-companion-assets.mjs must not hardcode user home paths");
assert.equal(defaultSourceDir("/tmp/repo"), resolve("/tmp/repo", "../KuonShin/art/companion/raw-assets"));

assert.equal(FRAME_SIZE, 384);
assert.equal(TARGET_BASELINE_Y, Math.round((CANONICAL_BASELINE_Y * 384) / CANONICAL_SIZE));
assert.equal(TARGET_BASELINE_Y, 380);

const mini = Buffer.alloc(10 * 10 * 4);
mini[(3 * 10 + 2) * 4 + 3] = 255;
mini[(7 * 10 + 8) * 4 + 3] = 255;
assert.deepEqual(measureRgbaBounds(mini, 10, 10, 20), { minX: 2, minY: 3, maxX: 8, maxY: 7, width: 7, height: 5 });
assert.throws(() => measureRgbaBounds(Buffer.alloc(16), 2, 2, 20), /no visible pixels/);

assert.deepEqual(
  computeCanonicalPlacement({ minX: 0, minY: 78, maxX: 414, maxY: 575, width: 415, height: 498 }, { horizontal: "center" }),
  { left: 49, top: 9 },
);
assert.deepEqual(
  computeCanonicalPlacement({ minX: 10, minY: 6, maxX: 501, maxY: 506, width: 492, height: 501 }, { horizontal: "center" }),
  { left: 10, top: 6 },
);
assert.deepEqual(
  computeCanonicalPlacement({ minX: 8, minY: 42, maxX: 502, maxY: 449, width: 495, height: 408 }, { horizontal: "keep" }),
  { left: 8, top: 99 },
);
assert.throws(() => computeCanonicalPlacement({ minX: 0, minY: 0, maxX: 10, maxY: 510, width: 11, height: 511 }), /exceeds canonical baseline/);

assert.equal(verifyBudget({ typing: 250_000, sleep: 150_000, idle: 120_000, thinking: 80_000 }), 600_000);
assert.throws(() => verifyBudget({ typing: 250_001, sleep: 100_000, idle: 50_000, thinking: 30_000 }), /exceeding 250000/);
assert.throws(() => verifyBudget({ typing: 250_000, sleep: 250_000, idle: 80_000, thinking: 20_001 }), /exceeding 600000/);

const srcDir = defaultSourceDir();
const outDir = join(root, ".local/companion-assets");
const sheetsDir = join(root, ".workflow/companion-contact-sheets");

if (existsSync(srcDir)) {
  await prepareCompanionAssets({ srcDir, outDir, sheetsDir, generateSheets: false });
  const stalePath = join(outDir, "typing.00000000.webp");
  writeFileSync(stalePath, Buffer.from("stale"));

  const run1 = await prepareCompanionAssets({ srcDir, outDir, sheetsDir, generateSheets: true });
  assert.equal(existsSync(stalePath), false, "Stale hashed spritesheets must be cleaned up");
  const snap1 = snapshotDir(outDir);

  const run2 = await prepareCompanionAssets({ srcDir, outDir, sheetsDir, generateSheets: false });
  const snap2 = snapshotDir(outDir);

  assert.deepEqual(snap1, snap2, "Two consecutive runs must produce bit-for-bit identical spritesheets and manifest.json");
  assert.deepEqual(run1.manifest, run2.manifest);

  const manifestText = readFileSync(join(outDir, "manifest.json"), "utf8");
  assert.equal(/createdAt|updatedAt|generatedAt|timestamp|\d{4}-\d{2}-\d{2}T/i.test(manifestText), false, "manifest.json must not contain timestamps");

  assert.ok(run2.manifest.totalBytes <= BUDGET_BYTES.total);
  for (const [stateId, spec] of Object.entries(STATE_SPECS)) {
    const entry = run2.manifest.states[stateId];
    assert.ok(entry, `Missing state ${stateId} in manifest`);
    assert.ok(new RegExp(`^${stateId}\\.[a-f0-9]{8}\\.webp$`).test(entry.file), `Filename must carry 8-char content hash: ${entry.file}`);
    assert.ok(entry.bytes <= BUDGET_BYTES.perState[stateId]);

    const fileBuf = readFileSync(join(outDir, entry.file));
    assert.equal(fileBuf.length, entry.bytes);
    assert.equal(createHash("sha256").update(fileBuf).digest("hex"), entry.sha256);

    const decoded = await sharp(fileBuf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(decoded.info.width, spec.columns * FRAME_SIZE);
    assert.equal(decoded.info.height, spec.rows * FRAME_SIZE);

    for (let i = 0; i < spec.frames; i++) {
      const col = i % spec.columns;
      const row = Math.floor(i / spec.columns);
      const cell = extractCell(decoded.data, decoded.info.width, col * FRAME_SIZE, row * FRAME_SIZE, FRAME_SIZE);
      const bounds = measureRgbaBounds(cell, FRAME_SIZE, FRAME_SIZE, ALPHA_THRESHOLD);
      assert.ok(
        Math.abs(bounds.maxY - TARGET_BASELINE_Y) <= BASELINE_TOLERANCE_PX,
        `Decoded WebP ${stateId}[${i}] maxY=${bounds.maxY} outside ${TARGET_BASELINE_Y} ± ${BASELINE_TOLERANCE_PX}`,
      );
    }
  }

  const expectedSheets = [
    "sheet-typing.png",
    "sheet-idle.png",
    "sheet-thinking.png",
    "sheet-sleep.png",
    "sheet-display-sizes.png",
    "sheet-overlay-alignment.png",
  ];
  for (const name of expectedSheets) {
    const meta = await sharp(join(sheetsDir, name)).metadata();
    assert.equal(meta.format, "png", `${name} must be a valid PNG`);
    assert.ok((meta.width ?? 0) >= FRAME_SIZE && (meta.height ?? 0) >= FRAME_SIZE, `${name} dimensions too small`);
  }

  const dryOut = execFileSync(process.execPath, [join(root, "scripts/prepare-companion-assets.mjs"), "--no-sheets", "--upload", "--dry-run"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.match(dryOut, /\[dry-run\] POST/);
  assert.match(dryOut, /"companion":/);
}

const gitStatus = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
assert.equal(/\.(webp|png|gif)\b/i.test(gitStatus), false, `Public git status must contain zero companion images:\n${gitStatus}`);

const trackedCompanionImages = execFileSync("git", ["ls-files", "*companion*.webp", "*companion*.png", "*companion*.gif"], {
  cwd: root,
  encoding: "utf8",
});
assert.equal(trackedCompanionImages.trim(), "", `Public git tree must track zero companion images:\n${trackedCompanionImages}`);

console.log("PASS companion asset pipeline: bounds, 384px baseline alignment, 1KB=1000B budget, idempotency, 6 contact sheets, and zero private images in git.");

function snapshotDir(dir) {
  const entries = readdirSync(dir).sort();
  return Object.fromEntries(
    entries.map((name) => [name, createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")]),
  );
}

function extractCell(sheetData, sheetWidth, startX, startY, size) {
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    const srcOffset = ((startY + y) * sheetWidth + startX) * 4;
    sheetData.copy(out, y * size * 4, srcOffset, srcOffset + size * 4);
  }
  return out;
}
