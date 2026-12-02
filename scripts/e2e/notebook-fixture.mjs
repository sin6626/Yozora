// 「真的小本子」可复现 E2E 夹具生成器（基于当前东八区日期动态计算过去 14 日内相对日期，永不过期）：
// 导出 createNotebookFixture(targetDir, { withProfile }) 与 shanghaiDateOffset(offsetDays) 并支持 CLI 执行：
//   node scripts/e2e/notebook-fixture.mjs /tmp/notebook-e2e-v2 [--no-profile]
// 生成真实有效 PNG/WebP 图片（含 profile 头像、2×2 四格、显式/省略宽高长竖条漫、5 张普通配图、纯文字、跨年纯图）与未收录草稿孤儿图。
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sharp = createRequire(import.meta.url)("sharp");

export const FIXTURE_LONG_TAG = "长".repeat(101);
export const FIXTURE_ORPHAN_DRAFT_RELPATH = "draft/orphan-secret.png";
export const FIXTURE_PROFILE_NAME = "示例作者";
export const FIXTURE_PROFILE_HANDLE = "@demo_writer";

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function shanghaiDateOffset(offsetDays, now = Date.now()) {
  const shifted = new Date(now + SHANGHAI_OFFSET_MS);
  const baseUtcMs = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  const target = new Date(baseUtcMs + offsetDays * DAY_MS);
  const y = target.getUTCFullYear();
  const m = String(target.getUTCMonth() + 1).padStart(2, "0");
  const d = String(target.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const sha8 = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 8);

async function makeImage(width, height, background, format) {
  const pipeline = sharp({ create: { width, height, channels: 3, background } });
  return format === "png" ? pipeline.png().toBuffer() : pipeline.webp({ quality: 85 }).toBuffer();
}

export async function createNotebookFixture(targetDir, { withProfile = true, now = Date.now() } = {}) {
  const root = path.resolve(targetDir);
  const assetsDir = path.join(root, "notebook", "assets");
  for (const sub of ["profile", "comic", "strip", "gallery5", "single", "draft"]) {
    mkdirSync(path.join(assetsDir, sub), { recursive: true });
  }

  const avatarBuf = await makeImage(128, 128, { r: 126, g: 102, b: 176 }, "webp");
  writeFileSync(path.join(assetsDir, "profile/avatar.webp"), avatarBuf);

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

  const gallery5Images = [];
  for (let i = 0; i < 5; i++) {
    const buf = await makeImage(600, 600, { r: 90 + i * 16, g: 110 + i * 10, b: 150 }, "webp");
    const rel = `gallery5/g${i + 1}.webp`;
    writeFileSync(path.join(assetsDir, rel), buf);
    gallery5Images.push({ path: rel, hash: sha8(buf), width: 600, height: 600, alt: `五图普通配图 ${i + 1}` });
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

  const today = shanghaiDateOffset(0, now);
  const dayComic = shanghaiDateOffset(-1, now);
  const dayStripNoDims = shanghaiDateOffset(-2, now);
  const dayFiveImgs = shanghaiDateOffset(-3, now);
  const dayTextOnly = shanghaiDateOffset(-4, now);
  const prevYear = String(Number(today.slice(0, 4)) - 1);

  const index = {
    version: 1,
    generatedAt: `${today}T10:00:00+08:00`,
    ...(withProfile
      ? {
          profile: {
            name: FIXTURE_PROFILE_NAME,
            handle: FIXTURE_PROFILE_HANDLE,
            bio: "方向 C 星图双栏与方向 B 头像微流自动化回归夹具。",
            avatar: { path: "profile/avatar.webp", hash: sha8(avatarBuf), width: 128, height: 128 },
          },
        }
      : {}),
    entries: [
      {
        id: "fixture-comic-4",
        publishedAt: `${dayComic}T09:30:00+08:00`,
        tags: ["四格漫画", "复盘", FIXTURE_LONG_TAG],
        content: [
          '四格漫画与**“中文标点加粗”**，包含[相对站内](./posts)、行内代码 `revalidateTag`。',
          '原始 HTML：<b>纯文本</b><script>alert(1)</script><img src="https://evil.com/raw.png" alt="bad" /> 与 ![禁止外站图](https://evil.com/x.png)。',
        ].join("\n\n"),
        images: comicImages,
      },
      {
        id: "fixture-strip-explicit",
        publishedAt: `${dayComic}T08:15:00+08:00`,
        tags: ["竖条漫"],
        content: "预设宽高的单张长竖条漫（400×1400）。",
        images: [{ path: "strip/explicit.webp", hash: sha8(stripExplicitBuf), width: 400, height: 1400, alt: "预设宽高竖条漫" }],
      },
      {
        id: "fixture-strip-nodims",
        publishedAt: `${dayStripNoDims}T21:00:00+08:00`,
        tags: ["竖条漫"],
        content: "省略宽高的单张长竖条漫，挂载加载后按自然比例自动切为 strip。",
        images: [{ path: "strip/nodims.png", hash: sha8(stripNoDimsBuf), alt: "省略宽高竖条漫" }],
      },
      {
        id: "fixture-five-imgs",
        publishedAt: `${dayFiveImgs}T18:00:00+08:00`,
        tags: ["摄影"],
        content: "五张普通配图：应进入图文视图，绝不归入四格漫画视图。",
        images: gallery5Images,
      },
      {
        id: "fixture-text-only",
        publishedAt: `${dayTextOnly}T20:10:00+08:00`,
        tags: ["复盘", "__all__"],
        content: "纯文字复盘动态：仅出现在全部视图，不出现在图文与四格视图。",
        images: [],
      },
      {
        id: "fixture-pure-image",
        publishedAt: `${prevYear}-06-15T12:00:00+08:00`,
        tags: ["跨年"],
        content: "",
        images: [{ path: "single/pure.webp", hash: sha8(pureImgBuf), width: 800, height: 500, alt: "纯图跨年条目" }],
      },
    ],
  };

  writeFileSync(path.join(root, "notebook", "index.json"), JSON.stringify(index, null, 2));
  return {
    root,
    index,
    orphanRelPath: FIXTURE_ORPHAN_DRAFT_RELPATH,
    dates: { today, dayComic, dayStripNoDims, dayFiveImgs, dayTextOnly, prevYear },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const withProfile = !args.includes("--no-profile");
  const dir = args.find((arg) => !arg.startsWith("--"));
  if (!dir) {
    console.error("用法: node scripts/e2e/notebook-fixture.mjs <targetDir> [--no-profile]");
    process.exit(1);
  }
  const { root, index, dates } = await createNotebookFixture(dir, { withProfile });
  console.log(`Generated notebook E2E fixture at ${root} (${index.entries.length} entries, profile=${withProfile}, days=${dates.dayTextOnly}..${dates.dayComic})`);
}
