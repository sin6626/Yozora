// 浏览器回归测试：分享图（2026-11-07，docs/shiro-gaps.md 第 2 项）。
// 首页、一篇文章、一篇手记（和英文文章页）的 <head> 里有 og:image 与 twitter:card=summary_large_image，
// /robots.txt 对 Twitterbot 放行 /api/og 且仍禁止其余 /api/，
// HEAD /api/og 返回 200、image/png 与精确正整数 Content-Length，GET /api/og 返回 200、image/png、PNG 尺寸 1200×630 且字节数与 HEAD 一致；外文页面的分享图地址带语言。
// 设 OG_PREVIEW_DIR 时把几张图存下来给站长看。需要先运行 pnpm dev。用法：pnpm e2e
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openBrowser } from "../headless-browser.mjs";

const base = process.env.WEB_URL ?? "http://127.0.0.1:2323";
const core = process.env.CORE_URL ?? "http://127.0.0.1:2333";
const post = (await (await fetch(`${core}/posts?size=1`)).json()).data[0];
const note = (await (await fetch(`${core}/notes?size=1`)).json()).data[0];
const postPath = `/posts/${encodeURIComponent(post.category.slug)}/${encodeURIComponent(post.slug)}`;
const pages = [["home", "/"], ["post", postPath], ["note", `/notes/${note.nid}`], ["post-en", `/en${postPath}`]];

// 爬虫不执行页面脚本。只解析它们各自收到的 HTML head，不测试水合后的 DOM。
const browser = await openBrowser({ port: 9442 });
const manifest = [];
try {
  // 正式站 robots.txt 必须放行 /api/og（否则 Twitterbot 会拒绝拉取 OG 封面图），同时仍禁止其余 /api/
  const robotsRes = await fetch(`${base}/robots.txt`, { headers: { "User-Agent": "Twitterbot/1.0" } });
  assert.equal(robotsRes.status, 200, "robots.txt 应返回 200");
  const robotsTxt = await robotsRes.text();
  assert.match(robotsTxt, /^Allow:\s*\/api\/og$/m, `robots.txt 必须放行 /api/og：\n${robotsTxt}`);
  assert.match(robotsTxt, /^Disallow:\s*\/api\/$/m, `robots.txt 应继续禁止其余 /api/：\n${robotsTxt}`);

  for (const [name, path] of pages) {
    for (const bot of ["Twitterbot/1.0", "Discordbot/2.0"]) {
      const res = await fetch(base + path, { headers: { "User-Agent": bot } });
      assert.equal(res.status, 200);
      const head = (await res.text()).split("</head>", 1)[0];
      const tags = await browser.evaluate(`Object.fromEntries([...new DOMParser().parseFromString(${JSON.stringify(head)}, "text/html").head.querySelectorAll("meta")].map(m => [m.getAttribute("property") ?? m.name, m.content]))`);
      const url = new URL(tags["og:image"]);
      assert.equal(new URL(tags["og:url"]).href, new URL(path, url.origin).href, `${bot}: ${path} 的永久地址错误`);
      assert.equal(url.searchParams.get("type"), name === "home" ? null : name === "note" ? "note" : "post");
      assert.equal(tags["og:type"], name === "home" ? "website" : "article");
      for (const key of ["og:title", "og:site_name", "og:description", "og:image:alt"]) assert.ok(tags[key]?.trim(), `${bot}: ${path} 缺 ${key}`);
      assert.equal(tags["twitter:card"], "summary_large_image");
      for (const field of ["title", "description", "image", "image:alt"]) assert.equal(tags["twitter:" + field], tags["og:" + field]);
      assert.equal(tags["og:image:type"], "image/png");
      assert.equal(tags["og:image:width"], "1200");
      assert.equal(tags["og:image:height"], "630");
      assert.equal(url.searchParams.get("lang"), name === "post-en" ? "en" : null);
      if (bot.startsWith("Discord")) continue;
      const ogTarget = base + url.pathname + url.search;
      const headRes = await fetch(ogTarget, { method: "HEAD", headers: { "User-Agent": bot } });
      assert.equal(headRes.status, 200, `HEAD ${ogTarget} 应返回 200`);
      assert.equal(headRes.headers.get("content-type"), "image/png", `HEAD ${ogTarget} Content-Type 应为 image/png`);
      assert.equal(headRes.headers.get("cache-control"), "public, max-age=0, must-revalidate", `HEAD ${ogTarget} 必须要求回源校验`);
      const headLength = Number(headRes.headers.get("content-length"));
      assert.ok(Number.isInteger(headLength) && headLength > 0, `HEAD ${ogTarget} 必须返回正整数 Content-Length，实际为 ${headRes.headers.get("content-length")}`);
      assert.equal((await headRes.arrayBuffer()).byteLength, 0, `HEAD ${ogTarget} 响应体应为空`);

      const image = await fetch(ogTarget, { headers: { "User-Agent": bot } });
      assert.equal(image.status, 200);
      assert.equal(image.headers.get("content-type"), "image/png");
      assert.equal(image.headers.get("cache-control"), "public, max-age=0, must-revalidate", `GET ${ogTarget} 必须要求回源校验`);
      const getLength = Number(image.headers.get("content-length"));
      const png = Buffer.from(await image.arrayBuffer());
      assert.equal(headLength, png.length, `HEAD Content-Length (${headLength}) 必须与 GET 实际 PNG 字节数 (${png.length}) 严格相等`);
      assert.equal(getLength, png.length, `GET Content-Length (${getLength}) 必须与实际 PNG 字节数 (${png.length}) 严格相等`);
      assert.equal(png.subarray(1, 4).toString(), "PNG");
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
      assert.ok(png.length < 5_000_000);

      // 连续第二次请求应命中缓存并保持一致
      const cachedHead = await fetch(ogTarget, { method: "HEAD", headers: { "User-Agent": bot } });
      assert.equal(cachedHead.status, 200);
      assert.equal(Number(cachedHead.headers.get("content-length")), png.length);
      if (process.env.OG_PREVIEW_DIR) {
        mkdirSync(process.env.OG_PREVIEW_DIR, { recursive: true });
        writeFileSync(join(process.env.OG_PREVIEW_DIR, name + ".png"), png);
        manifest.push({ name, title: tags["og:title"], description: tags["og:description"], site: tags["og:site_name"], url: tags["og:url"] });
      }
    }
  }
  if (process.env.OG_PREVIEW_DIR) writeFileSync(join(process.env.OG_PREVIEW_DIR, "cards.json"), JSON.stringify(manifest, null, 2));

  // 参数不对时不报 500，且 HEAD/GET 都返回 text/plain 404 + Cache-Control: no-store
  for (const query of ["?type=post&category=nope&slug=nope", "?type=note&nid=abc", "?type=nope"]) {
    const badGet = await fetch(`${base}/api/og${query}`);
    const badHead = await fetch(`${base}/api/og${query}`, { method: "HEAD", headers: { "User-Agent": "Twitterbot/1.0" } });
    assert.equal(badGet.status, 404, `/api/og${query} GET 应为 404`);
    assert.equal(badHead.status, 404, `/api/og${query} HEAD 应为 404`);
    assert.match(badHead.headers.get("content-type") ?? "", /^text\/plain\b/i, `/api/og${query} HEAD 404 应保留 text/plain Content-Type`);
    assert.equal(badGet.headers.get("cache-control"), "no-store", `/api/og${query} GET 404 应禁止缓存`);
    assert.equal(badHead.headers.get("cache-control"), "no-store", `/api/og${query} HEAD 404 应禁止缓存`);
  }
  assert.deepEqual(browser.errors, [], `页面报错：${browser.errors.join("\n")}`);
  console.log("og-image: 通过");
} finally {
  await browser.close();
}
