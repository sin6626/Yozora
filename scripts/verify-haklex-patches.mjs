import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import yaml from 'js-yaml'

// 全部受工作区补丁管理的 Haklex / Lexical 包（pnpm-workspace.yaml 的 patchedDependencies）都必须
// 解析到带 patch_hash 的补丁实例，且补丁触及的 ESM/JS 产物必须通过真实 V8 语法检查（捕获重复 export * as /
// export { ... } 等因未关闭 side-effects-cache 导致的二次补丁破坏）。
const root = resolve(import.meta.dirname, '..')
const pnpmDir = join(root, 'node_modules/.pnpm')
const pnpmEntries = readdirSync(pnpmDir)

export function checkModuleSyntax(source, label, isEsm = true) {
  const args = isEsm ? ['--input-type=module', '--check'] : ['--check']
  const result = spawnSync(process.execPath, args, { input: source, encoding: 'utf8' })
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim()
    throw new assert.AssertionError({
      message: `${label} 语法/导出校验失败（常见原因：未关闭 side-effects-cache 导致补丁被应用两次）：\n${detail}`,
    })
  }
}

function parseSpec(spec) {
  const at = spec.lastIndexOf('@')
  assert.ok(at > 0, `无法解析补丁包名：${spec}`)
  return { name: spec.slice(0, at), version: spec.slice(at + 1) }
}

function findInstalledInstances(pkgName, version) {
  const encoded = `${pkgName.replace('/', '+')}@${version}`
  return pnpmEntries
    .filter((entry) => entry === encoded || entry.startsWith(`${encoded}_`))
    .map((entry) => ({
      entry,
      dir: join(pnpmDir, entry, 'node_modules', ...pkgName.split('/')),
    }))
}

function touchedJsFiles(patchPath) {
  const patch = readFileSync(join(root, patchPath), 'utf8')
  const files = new Set()
  for (const match of patch.matchAll(/^\+\+\+ b\/(.+)$/gm)) {
    if (/\.(m?js)$/.test(match[1])) files.add(match[1])
  }
  return [...files]
}

function verifyAllPatchedPackages() {
  const workspace = yaml.load(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8'))
  const patched = Object.entries(workspace.patchedDependencies ?? {}).filter(
    ([spec]) => spec.startsWith('@haklex/') || spec.startsWith('@lexical/'),
  )
  assert.ok(patched.length > 0, 'pnpm-workspace.yaml 中未找到 @haklex/* 或 @lexical/* 补丁声明')

  let totalInstances = 0
  let richEditorInstances = 0
  let checkedFiles = 0

  for (const [spec, patchPath] of patched) {
    const { name, version } = parseSpec(spec)
    const instances = findInstalledInstances(name, version)
    assert.ok(instances.length > 0, `node_modules/.pnpm 中未找到已安装实例：${spec}`)
    const patchFiles = touchedJsFiles(patchPath)

    for (const { entry, dir } of instances) {
      totalInstances++
      assert.match(entry, /patch_hash=/, `${spec} 实例未应用补丁：${entry}`)
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      const filesToCheck = new Set(patchFiles)

      if (name === '@haklex/rich-editor') {
        richEditorInstances++
        const distDir = join(dir, 'dist')
        for (const item of readdirSync(distDir, { withFileTypes: true })) {
          if (item.isFile() && item.name.endsWith('.mjs')) filesToCheck.add(`dist/${item.name}`)
        }
        const commandsEntry = readFileSync(join(distDir, 'commands-entry.mjs'), 'utf8')
        const commandsDts = readFileSync(join(distDir, 'commands-entry.d.ts'), 'utf8')
        const pluginsEntry = readFileSync(join(distDir, 'plugins-entry.mjs'), 'utf8')
        const pluginsDts = readFileSync(join(distDir, 'plugins-entry.d.ts'), 'utf8')
        assert.equal((commandsEntry.match(/export\s*\{\s*\$setRichBlocksType\s*\}/g) ?? []).length, 1, `${entry}: commands-entry.mjs $setRichBlocksType 导出次数异常`)
        assert.equal((commandsDts.match(/export declare function \$setRichBlocksType\b/g) ?? []).length, 1, `${entry}: commands-entry.d.ts $setRichBlocksType 声明次数异常`)
        assert.equal((pluginsEntry.match(/export\s*\{\s*restoreBlockIds\s*\}/g) ?? []).length, 1, `${entry}: plugins-entry.mjs restoreBlockIds 导出次数异常`)
        assert.equal((pluginsDts.match(/export declare function restoreBlockIds\b/g) ?? []).length, 1, `${entry}: plugins-entry.d.ts restoreBlockIds 声明次数异常`)
      }

      if (name === '@haklex/rich-ext-excalidraw') {
        const node = readFileSync(join(dir, 'dist/ExcalidrawNode-DEcONli3.js'), 'utf8')
        const editor = readFileSync(join(dir, 'dist/index.mjs'), 'utf8')
        // 严格模式会构造两次 Excalidraw，被丢弃的实例延时调用 scrollToContent 会触发 “setState on a component that is not yet mounted”。
        assert.equal((node.match(/apiRef\.current === api\) api\.scrollToContent\(\)/g) ?? []).length, 2)
        assert.equal((editor.match(/previewApiRef\.current === api\) api\.scrollToContent\(\)/g) ?? []).length, 1)
        assert.equal(/setTimeout\(\(\) => api\.scrollToContent\(\), 100\)/.test(node + editor), false, '仍有未加保护的 scrollToContent')
      }

      if (name === '@haklex/rich-renderer-video') {
        // 读到视频时长前进度条的 max 等于 min，Base UI 会报 “Slider max must be greater than min”。
        const renderer = readFileSync(join(dir, 'dist/VideoRenderer-1dPzqoJZ.js'), 'utf8')
        assert.match(renderer, /max: duration \|\| 1,/, `${entry}: 视频进度条的 max 仍可能等于 min`)
      }

      if (name === '@haklex/rich-renderer-image') {
        // 缓存里的图在水合前就加载完时收不到 onLoad，会一直停在转圈的白框。
        const renderer = readFileSync(join(dir, 'dist/ImageRenderer-DyeaT08P.js'), 'utf8')
        assert.match(renderer, /img\?\.complete && img\.naturalWidth\) setState\("loaded"\)/, `${entry}: 水合前加载完的图片会停在转圈`)
      }

      for (const rel of filesToCheck) {
        const filePath = join(dir, rel)
        const isEsm = rel.endsWith('.mjs') || pkg.type === 'module'
        checkModuleSyntax(readFileSync(filePath, 'utf8'), `${entry}/${rel}`, isEsm)
        checkedFiles++
      }
    }
  }

  // 确认前端运行时解析到的仍指向带 patch_hash 的工作区补丁实例
  const kit = realpathSync(join(root, 'apps/web/node_modules/@haklex/rich-kit-shiro'))
  assert.match(realpathSync(join(kit, '..', 'rich-static-renderer')), /patch_hash=/, 'web rich-static-renderer 未解析到补丁实例')
  assert.match(realpathSync(join(kit, '..', 'rich-ext-excalidraw')), /patch_hash=/, 'web rich-ext-excalidraw 未解析到补丁实例')

  assert.ok(richEditorInstances >= 3, `预期至少 3 个 @haklex/rich-editor 实例，实际仅发现 ${richEditorInstances} 个`)
  console.log(
    `PASS haklex/lexical patches verified (${patched.length} packages, ${totalInstances} instances, ${richEditorInstances} rich-editor instances, ${checkedFiles} JS/MJS files passed V8 syntax/export checks)`,
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyAllPatchedPackages()
}
