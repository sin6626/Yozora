// 文章里的高图限高：人物全身照这类竖图不再占满整栏宽、几屏高，而是等比缩到最高 min(70vh, 42rem) 并居中；
// 宽图、比栏窄的小图保持原样。测 Markdown 文章：把页面里一张真实图片换成 600×1500 的竖图再量。
// 需先开 pnpm dev。用法：node scripts/e2e/article-tall-images.mjs（WEB_URL 可改地址）
import assert from 'node:assert/strict'
import { openBrowser } from '../headless-browser.mjs'

const base = process.env.WEB_URL ?? 'http://127.0.0.1:2323'
const viewport = { width: 1920, height: 991 }
const cap = Math.min(viewport.height * 0.7, 42 * 16)
const b = await openBrowser({ port: 9349 })

// 把第 index 张图换成 600×1500 的竖图
const makeTall = (selector, index) => `(async () => {
  const img = [...document.querySelectorAll('${selector}')].filter((el) => el.offsetParent)[${index}]
  const canvas = Object.assign(document.createElement('canvas'), { width: 600, height: 1500 })
  canvas.getContext('2d').fillRect(0, 0, 600, 1500)
  img.removeAttribute('srcset')
  img.src = canvas.toDataURL()
  await img.decode()
  await new Promise((r) => requestAnimationFrame(r))
})()`
const measure = (selector) => `[...document.querySelectorAll('${selector}')].filter((el) => el.offsetParent).map((el) => {
  const box = el.getBoundingClientRect(), column = el.closest('figure, p').getBoundingClientRect()
  return { width: Math.round(box.width), height: Math.round(box.height), center: Math.round(box.left + box.width / 2 - (column.left + column.width / 2)) }
})`

try {
  await b.setViewport(viewport.width, viewport.height)

  // Markdown：Tailwind/Nest 总结那篇有 1 张图
  await b.goto(`${base}/posts/study%26think/tailwind-nest-summary`, 4000)
  const images = '.article-body img'
  await b.evaluate(makeTall(images, 0))
  const [markdown] = await b.evaluate(measure(images))
  assert.ok(markdown.height <= cap + 1, `Markdown 竖图应当不高于 ${cap}px，实际 ${markdown.height}`)
  assert.ok(Math.abs(markdown.width / markdown.height - 0.4) < 0.01, `Markdown 竖图等比缩小，实际 ${markdown.width}×${markdown.height}`)
  assert.ok(Math.abs(markdown.center) <= 1, 'Markdown 竖图居中')

  assert.deepEqual(b.errors, [], '页面不应当有报错')
  console.log(`PASS 文章高图限高：Markdown ${markdown.width}×${markdown.height}（上限 ${Math.round(cap)}px）`)
} finally {
  b.close()
}
