// 「真的小本子」可复现 E2E 夹具生成器：
// 导出 createNotebookFixture(targetDir) 并支持 CLI 执行：
//   node scripts/e2e/notebook-fixture.mjs /tmp/notebook-e2e-fixture
// 生成真实有效 PNG/WebP 图片（含 2×2 四格、显式宽高与省略宽高长竖条漫、跨年纯图）与未收录草稿孤儿图。
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sharp = createRequire(import.meta.url)("sharp");

export const FIXTURE_LONG_TAG = "长".repeat(101);
export const FIXTURE_ORPHAN_DRAFT_RELPATH = "draft/orphan-secret.png";

const sha8 = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 8);

async function makeImage(width, height, background, format) {
  const pipeline = sharp({ create: { width, height, channels: 3, background } });
  return format === "png" ? pipeline.png().toBuffer() : pipeline.webp({ quality: 85 }).toBuffer();
}

export async function createNotebookFixture(targetDir) {
  const root = path.resolve(targetDir);
  const assetsDir = path.join(root, "notebook", "assets");
  for (const sub of ["comic", "strip", "single", "draft"]) {
    mkdirSync(path.join(assetsDir, sub), { recursive: true });
  }

  const comicColors = [
    { r: 120, g: 92, b: 168 },
    { r: 96, g: 132, b: 184 },
    { r: 168, g: 112, b: 148 },
    { r: 108, g: 156, b: 140 },
  ];
  const comicImages = [];
  for (let i = 0; i < 4; i++) {
    const buf = await makeImage(600, 600, comicColors[i], "webp");
    const rel = `comic/p${i + 1}.webp`;
    writeFileSync(path.join(assetsDir, rel), buf);
    comicImages.push({ path: rel, hash: sha8(buf), width: 600, height: 600, alt: `四格第 ${i + 1} 格` });
  }

  const stripExplicitBuf = await makeImage(400, 1400, { r: 132, g: 98, b: 172 }, "webp");
  writeFileSync(path.join(assetsDir, "strip/explicit.webp"), stripExplicitBuf);

  const stripNoDimsBuf = await makeImage(400, 1400, { r: 92, g: 128, b: 164 }, "png");
  writeFileSync(path.join(assetsDir, "strip/nodims.png"), stripNoDimsBuf);

  const pureImgBuf = await makeImage(800, 500, { r: 152, g: 118, b: 142 }, "webp");
  writeFileSync(path.join(assetsDir, "single/pure.webp"), pureImgBuf);

  // 真实落盘但故意不写入 index.json 的草稿孤儿图，验证媒体代理白名单 O(1) 拦截返回 404 no-store
  const orphanDraftBuf = await makeImage(200, 200, { r: 200, g: 60, b: 60 }, "png");
  writeFileSync(path.join(assetsDir, FIXTURE_ORPHAN_DRAFT_RELPATH), orphanDraftBuf);

  const index = {
    version: 1,
    generatedAt: "2026-12-01T10:00:00+08:00",
    entries: [
      {
        id: "fixture-comic-4",
        publishedAt: "2026-12-01T09:30:00+08:00",
        tags: ["四格漫画", "复盘", FIXTURE_LONG_TAG],
        content: [
          '四格漫画与**“中文标点加粗”**，包含[相对站内](./posts)、行内代码 `revalidateTag`。',
          '原始 HTML：<b>纯文本</b><script>alert(1)</script><img src="https://evil.com/raw.png" alt="bad" /> 与 ![禁止外站图](https://evil.com/x.png)。',
        ].join("\n\n"),
        images: comicImages,
      },
      {
        id: "fixture-strip-explicit",
        publishedAt: "2026-12-01T08:15:00+08:00",
        tags: ["竖条漫"],
        content: "预设宽高的单张长竖条漫（400×1400）。",
        images: [{ path: "strip/explicit.webp", hash: sha8(stripExplicitBuf), width: 400, height: 1400, alt: "预设宽高竖条漫" }],
      },
      {
        id: "fixture-strip-nodims",
        publishedAt: "2026-11-30T21:00:00+08:00",
        tags: ["竖条漫"],
        content: "省略宽高的单张长竖条漫，挂载加载后按自然比例自动切为 strip。",
        images: [{ path: "strip/nodims.png", hash: sha8(stripNoDimsBuf), alt: "省略宽高竖条漫" }],
      },
      {
        id: "fixture-pure-image",
        publishedAt: "2025-12-31T23:30:00+08:00",
        tags: ["跨年"],
        content: "",
        images: [{ path: "single/pure.webp", hash: sha8(pureImgBuf), width: 800, height: 500, alt: "纯图跨年条目" }],
      },
    ],
  };

  writeFileSync(path.join(root, "notebook", "index.json"), JSON.stringify(index, null, 2));
  return { root, index, orphanRelPath: FIXTURE_ORPHAN_DRAFT_RELPATH };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2];
  if (!dir) {
    console.error("用法: node scripts/e2e/notebook-fixture.mjs <targetDir>");
    process.exit(1);
  }
  const { root, index } = await createNotebookFixture(dir);
  console.log(`Generated notebook E2E fixture at ${root} (${index.entries.length} entries + 1 orphan draft image)`);
}
