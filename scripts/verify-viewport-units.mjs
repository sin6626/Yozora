// 定大小的地方不用 dvh：手机浏览器的地址栏一收一放，dvh 跟着变，按它定高的东西在滚动中途变大变小、里面的东西跟着跳
// （2026-12-06 站长真机：小本子按 100dvh 定高，底下的索引贴总在动）。无头浏览器里 dvh、svh、lvh 是同一个数，浏览器测试看不出来，所以在这里拦。
// 一屏大小的东西用 svh（地址栏出来时的视口）或 lvh（地址栏收起时的），dvh 只留给两种用法：
//   max-height —— 浮层不超出眼下看得见的地方；min-height —— 把内容不满一屏的页面撑满（撑满的页面滚不动，地址栏不会收）。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const files = (dir) => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name)
  if (name === 'node_modules' || name.startsWith('.')) return []
  return statSync(path).isDirectory() ? files(path) : name.endsWith('.css') ? [path] : []
})

const sizing = (css) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([\w-]+)\s*:([^;{}]*\ddvh[^;{}]*)/g)]
  .filter(([, property]) => property !== 'max-height' && property !== 'min-height')
  .map(([, property, value]) => `${property}:${value.trimEnd()}`)

// 这条检查自己认得出来
assert.deepEqual(sizing('.a { height: calc(100dvh - 1rem); --book: 100dvh } /* 100dvh */ .b { max-height: 60dvh; min-height: 100dvh }'), ['height: calc(100dvh - 1rem)', '--book: 100dvh'])

const found = files(join(root, 'apps/web')).flatMap((path) => sizing(readFileSync(path, 'utf8')).map((line) => `${relative(root, path)}  ${line}`))
assert.deepEqual(found, [], `这些地方按 dvh 定大小，手机地址栏收放时会跟着变，改用 svh 或 lvh：\n${found.join('\n')}`)
console.log('视口单位检查通过：dvh 只用在 max-height 和 min-height 里。')
