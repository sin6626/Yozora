// Batch 1D 离线回归测试（28、29）：真实子进程运行 scripts/write-draft.mjs 对接临时本地 HTTP 替身
// - [28] 运行期间用户修改本地源文件，脚本回写前复读比对哈希，绝不覆盖新增正文，输出远端 draftId 与手动同步提示
// - [29] 预读远端草稿遇 503 等非 404 错误立即报错中止，绝不发 PUT/POST；
//        PUT 携带 expectedVersion，遇 409 版本冲突拒写并提示；仅明确 404 才新建；--force 可显式强制覆盖
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const scriptPath = resolve(import.meta.dirname, 'write-draft.mjs')

const tempDir = mkdtempSync(join(tmpdir(), 'yozora-write-draft-test-'))
const stateDir = join(tempDir, 'state')
mkdirSync(stateDir, { recursive: true })
const configPath = join(tempDir, 'publish.json')
const createdFiles = [configPath]

let currentHandler = null
const server = http.createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const rawBody = Buffer.concat(chunks).toString('utf8')
  const jsonBody = rawBody ? (() => { try { return JSON.parse(rawBody) } catch { return rawBody } })() : null
  await currentHandler(req, res, jsonBody)
})

await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
const { port } = server.address()
const apiBase = `http://127.0.0.1:${port}`

writeFileSync(
  configPath,
  JSON.stringify({
    local: { api: apiBase, admin: 'http://127.0.0.1:9528', token: 'test-token' },
  }),
)

const runCli = async (mdFile, extraArgs = []) => {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [scriptPath, mdFile, ...extraArgs],
      {
        env: {
          ...process.env,
          YOZORA_DRAFT_CONFIG_PATH: configPath,
          YOZORA_DRAFT_STATE_DIR: stateDir,
        },
      },
    )
    return { code: 0, stdout, stderr }
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' }
  }
}

try {
  // 1. [29] 预读远端草稿遇 503 非 404 错误时必须立即中止，绝不发起 PUT/POST
  {
    const mdFile = join(tempDir, 'case-503.md')
    createdFiles.push(mdFile)
    writeFileSync(
      mdFile,
      `---\ntype: note\ntitle: 测试手记\ndrafts:\n  local: draft-existing-1\n---\n原始正文\n`,
    )
    const requests = []
    currentHandler = (req, res) => {
      requests.push(`${req.method} ${req.url}`)
      if (req.method === 'GET' && req.url === '/drafts/draft-existing-1') {
        res.writeHead(503, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ message: 'temporarily unavailable' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ id: 'draft-existing-1', version: 9 }))
    }
    const result = await runCli(mdFile)
    assert.notEqual(result.code, 0, '[29] 预读远端草稿返回 503 必须非零退出中止')
    assert.equal(
      requests.some((r) => r.startsWith('PUT ') || r.startsWith('POST ')),
      false,
      `[29] 预读返回 503 时绝不得发 PUT/POST，实际请求：${requests.join(', ')}`,
    )
  }

  // 2. [29] 更新远端草稿必须携带 expectedVersion，遇 409 版本冲突拒写并提示
  {
    const mdFile = join(tempDir, 'case-409.md')
    createdFiles.push(mdFile)
    writeFileSync(
      mdFile,
      `---\ntype: note\ntitle: 并发手记\ndrafts:\n  local: draft-race-1\n---\n本地正文\n`,
    )
    let putBody = null
    currentHandler = (req, res, body) => {
      if (req.method === 'GET' && req.url === '/drafts/draft-race-1') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'draft-race-1', version: 3 }))
        return
      }
      if (req.method === 'PUT' && req.url === '/drafts/draft-race-1') {
        putBody = body
        res.writeHead(409, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ code: 12009, message: '草稿版本已更新，请重新加载后再保存: 预期 v3，当前 v4' }))
        return
      }
      res.writeHead(500)
      res.end()
    }
    const result = await runCli(mdFile)
    assert.notEqual(result.code, 0, '[29] 服务端返回 409 版本冲突时脚本必须拒写并退出')
    assert.equal(putBody?.expectedVersion, 3, '[29] 非 --force 更新必须向 Core 传递 expectedVersion')
    assert.match(result.stderr, /409|版本|force/, '[29] 冲突退出时应提示版本冲突及 --force 选项')
  }

  // 3. [28] 脚本运行期间用户修改了本地源文件，严禁覆盖源文件，保留新增正文并提示 draftId
  {
    const mdFile = join(tempDir, 'case-local-edit.md')
    createdFiles.push(mdFile)
    writeFileSync(
      mdFile,
      `---\ntype: note\ntitle: 运行中修改手记\n---\n第一段\n`,
    )
    currentHandler = async (req, res) => {
      if (req.method === 'POST' && req.url === '/drafts') {
        // 模拟网络耗时期间用户在本地编辑器追加了新段落
        writeFileSync(
          mdFile,
          `---\ntype: note\ntitle: 运行中修改手记\n---\n第一段\n\n运行期间用户新写的第二段\n`,
        )
        res.writeHead(201, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'draft-new-28', version: 1 }))
        return
      }
      res.writeHead(500)
      res.end()
    }
    const result = await runCli(mdFile)
    assert.equal(result.code, 0, `[28] 远端写入成功但本地文件变动时应安全保留本地文件，stderr: ${result.stderr}`)
    const finalContent = readFileSync(mdFile, 'utf8')
    assert.ok(
      finalContent.includes('运行期间用户新写的第二段'),
      '[28] 严禁覆盖用户在脚本运行期间新增的正文',
    )
    assert.match(
      `${result.stdout}\n${result.stderr}`,
      /draft-new-28/,
      '[28] 跳过回写时必须明确输出远端 draftId 供手动同步',
    )
  }

  // 4. [29] 仅明确 404 时才新建草稿；未改动本地文件时正常写回 drafts.local；--force 省略 expectedVersion
  {
    const mdFile = join(tempDir, 'case-404-and-force.md')
    createdFiles.push(mdFile)
    writeFileSync(
      mdFile,
      `---\ntype: note\ntitle: 404重建手记\ndrafts:\n  local: draft-deleted\n---\n正文内容\n`,
    )
    let putCalled = false
    currentHandler = (req, res) => {
      if (req.method === 'GET' && req.url === '/drafts/draft-deleted') {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ message: 'not found' }))
        return
      }
      if (req.method === 'PUT') {
        putCalled = true
      }
      if (req.method === 'POST' && req.url === '/drafts') {
        res.writeHead(201, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'draft-recreated', version: 1 }))
        return
      }
      res.writeHead(500)
      res.end()
    }
    const res404 = await runCli(mdFile)
    assert.equal(res404.code, 0, `404 重建应成功，stderr: ${res404.stderr}`)
    assert.equal(putCalled, false)
    assert.ok(readFileSync(mdFile, 'utf8').includes('draft-recreated'))

    // --force 更新时不传 expectedVersion
    let forcePutBody = null
    currentHandler = (req, res, body) => {
      if (req.method === 'GET' && req.url === '/drafts/draft-recreated') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'draft-recreated', version: 9 }))
        return
      }
      if (req.method === 'PUT' && req.url === '/drafts/draft-recreated') {
        forcePutBody = body
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ id: 'draft-recreated', version: 10 }))
        return
      }
      res.writeHead(500)
      res.end()
    }
    const resForce = await runCli(mdFile, ['--force'])
    assert.equal(resForce.code, 0, `--force 应成功，stderr: ${resForce.stderr}`)
    assert.equal('expectedVersion' in (forcePutBody ?? {}), false, '--force 应省略 expectedVersion')
  }

  console.log('PASS batch1-write-draft: 28, 29')
} finally {
  server.close()
  for (const f of [...createdFiles, join(stateDir, 'draft-versions.json'), join(stateDir, 'uploads.json')]) {
    try { unlinkSync(f) } catch {}
  }
  try { rmdirSync(stateDir) } catch {}
  try { rmdirSync(tempDir) } catch {}
}
