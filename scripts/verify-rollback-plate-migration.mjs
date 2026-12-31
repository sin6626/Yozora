import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync as fsReaddirSync, readFileSync } from 'node:fs'
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import vm from 'node:vm'
import {
  computeContentHash,
  migrateDatabase,
  originalFields,
  writeAtomicBackupFile,
} from './migrate-lexical-to-plate.mjs'
import {
  buildContentRefreshWebhookRequest,
  ejsonSha256,
  rollbackDatabase,
} from './rollback-plate-migration.mjs'

const { ObjectId, BSON } = createRequire(new URL('../apps/core/package.json', import.meta.url))('mongodb')

// 1. CLI guardrails
const cli = 'scripts/rollback-plate-migration.mjs'
for (const [args, pattern] of [
  [[], /--mongo 和 --db/],
  [['--mongo', 'unused', '--db', 'prod-db', '--allow-db', 'wrong', '--backup', 'b.json'], /--allow-db/],
  [['--mongo', 'unused', '--db', 'sinpersonalspace-verify'], /--backup/],
  [['--mongo', 'unused', '--db', 'sinpersonalspace-verify', '--backup', 'b.json', '--write', '--dry-run'], /不能同时/],
]) {
  const run = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  assert.equal(run.status, 1)
  assert.match(run.stderr, pattern)
}

// 2. Helper in-memory BSON-preserving DB (preserves BSON.Double(1.0) vs Int32(1))
const text = (value) => ({ type: 'text', text: value, format: 0 })
const para = (...children) => ({ type: 'paragraph', children })
const state = (...children) => ({ root: { type: 'root', children } })
const cloneBson = (v) => BSON.EJSON.parse(BSON.EJSON.stringify(v, { relaxed: false }), { relaxed: false })

function matchesFilter(doc, filter) {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '_id') {
      if (!doc._id.equals(cond)) return false
      continue
    }
    if (key === '$or') {
      if (!cond.some((sub) => matchesFilter(doc, sub))) return false
      continue
    }
    if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
      if ('$exists' in cond && Object.hasOwn(doc, key) !== cond.$exists) return false
      if ('$eq' in cond) {
        if (BSON.EJSON.stringify(doc[key], { relaxed: false }) !== BSON.EJSON.stringify(cond.$eq, { relaxed: false })) {
          return false
        }
      }
      if ('$in' in cond && !cond.$in.includes(doc[key])) return false
      if ('$elemMatch' in cond) {
        if (!Array.isArray(doc[key]) || !doc[key].some((el) => matchesFilter(el, cond.$elemMatch))) return false
      }
    } else if (doc[key] !== cond) {
      return false
    }
  }
  return true
}

function setNested(target, dotPath, value) {
  const parts = dotPath.split('.')
  let cursor = target
  for (let i = 0; i < parts.length - 1; i++) cursor = cursor[parts[i]]
  cursor[parts.at(-1)] = cloneBson(value)
}

function makeInMemoryDb(dbName, backingStore, { onUpdate } = {}) {
  return {
    databaseName: dbName,
    collection(name) {
      const rows = backingStore[name] ?? []
      return {
        find(filter, opts) {
          assert.equal(opts.promoteValues, false)
          assert.equal(opts.promoteLongs, false)
          return rows.filter((doc) => matchesFilter(doc, filter)).map(cloneBson)
        },
        async findOne(filter, opts) {
          if (opts) {
            assert.equal(opts.promoteValues, false)
            assert.equal(opts.promoteLongs, false)
          }
          const hit = rows.find((doc) => matchesFilter(doc, filter))
          return hit ? cloneBson(hit) : null
        },
        async updateOne(filter, update) {
          if (onUpdate) {
            const override = onUpdate(name, filter, update)
            if (override) return override
          }
          const hit = rows.find((doc) => matchesFilter(doc, filter))
          if (!hit) return { matchedCount: 0, modifiedCount: 0 }
          if (update.$set) {
            for (const [k, v] of Object.entries(update.$set)) setNested(hit, k, v)
          }
          if (update.$unset) {
            for (const k of Object.keys(update.$unset)) delete hit[k]
          }
          return { matchedCount: 1, modifiedCount: 1 }
        },
      }
    },
  }
}

// 3. Full migrate -> Double(1.0) round-trip -> single-doc rollback -> post-migration edit guard -> full rollback
{
  const postId = new ObjectId()
  const transId = new ObjectId()
  const draftId = new ObjectId()
  const postDoc = {
    _id: postId,
    title: '回滚测试文章',
    summary: '摘要',
    tags: ['rollback'],
    meta: { lang: 'zh' },
    contentFormat: 'lexical',
    content: JSON.stringify(state(para(text('原始正文'), { type: 'comment', content: '私密批注' }))),
    text: '原始正文',
    count: { read: 10, like: 2 },
  }
  const initialStore = {
    posts: [postDoc],
    notes: [],
    pages: [],
    ai_translations: [
      {
        _id: transId,
        refId: String(postId),
        lang: 'en',
        sourceLang: 'zh',
        title: 'Rollback Test Post',
        hash: computeContentHash(postDoc, 'zh'),
        // Include BSON.Double(1.0) to prove Double(1.0) never downgrades to Int32(1)
        sourceBlockSnapshots: [
          { id: 'blk-1', fingerprint: 'fp-1', type: 'paragraph', index: new BSON.Int32(0), score: new BSON.Double(1.0) },
        ],
        contentFormat: 'lexical',
        content: JSON.stringify(state(para(text('Original EN body')))),
        text: 'Original EN body',
        created: new Date('2026-11-01T00:00:00.000Z'),
      },
    ],
    drafts: [
      {
        _id: draftId,
        title: '草稿测试',
        contentFormat: 'lexical',
        content: JSON.stringify(state(para(text('草稿内容')))),
        history: [
          {
            version: new BSON.Double(1.0),
            isFullSnapshot: true,
            contentFormat: 'lexical',
            content: JSON.stringify(state(para(text('v1')))),
            text: 'v1',
          },
        ],
      },
    ],
  }
  const store = cloneBson(initialStore)
  const dir = await mkdtemp(join(process.cwd(), '.verify-rollback-'))
  try {
    const db = makeInMemoryDb('sinpersonalspace-verify', store)
    const preHashes = {
      post: ejsonSha256(originalFields(store.posts[0], 'posts')).sha256,
      trans: ejsonSha256(originalFields(store.ai_translations[0], 'ai_translations')).sha256,
      draft: ejsonSha256(originalFields(store.drafts[0], 'drafts')).sha256,
    }

    const migReport = await migrateDatabase(db, { report: dir, write: true }, () => {})
    const backupPath = join(dir, migReport.backup)
    assert.equal((await readdir(dir)).some((f) => f.includes('.tmp-')), false, '原子备份写完后不得残留 .tmp-* 临时文件')
    const backupRaw = await readFile(backupPath, 'utf8')
    assert.ok(backupRaw.includes('{"$numberDouble":"1.0"}'), 'BSON Double(1.0) 必须以 $numberDouble 保存在备份中，不得降级为 Int32(1)')

    store.posts[0].count.read = 999
    store.posts[0].postMigrationCommentCount = 5

    await assert.rejects(
      rollbackDatabase(makeInMemoryDb('other-db', store), { backupPath, write: true }, () => {}),
      /库名.*不一致/,
    )

    const dry = await rollbackDatabase(db, { backupPath, write: false }, () => {})
    assert.equal(dry.mode, 'dry-run')
    assert.equal(dry.count, 3)
    assert.equal(store.posts[0].contentFormat, 'plate')

    // Single-doc surgical rollback
    const single = await rollbackDatabase(db, { backupPath, write: true, id: String(postId) }, () => {})
    assert.equal(single.count, 1)
    assert.equal(store.posts[0].contentFormat, 'lexical')
    assert.equal(store.posts[0].count.read, 999)
    assert.equal(store.posts[0].postMigrationCommentCount, 5)
    assert.equal(store.ai_translations[0].contentFormat, 'plate')

    // Post-migration manual edit guard (refuses overwrite without --force, allows with --force)
    const originalMigratedText = store.ai_translations[0].text
    store.ai_translations[0].text = 'Manually edited after migration'
    await assert.rejects(
      rollbackDatabase(db, { backupPath, write: true, id: String(transId) }, () => {}),
      /拒绝覆盖迁移后被修改的文档/,
    )
    store.ai_translations[0].text = originalMigratedText

    // Full rollback + Double(1.0) byte-exact restoration
    const full = await rollbackDatabase(db, { backupPath, write: true }, () => {})
    assert.equal(full.count, 3)
    assert.ok(full.durationMs <= 5000)
    assert.equal(ejsonSha256(originalFields(store.posts[0], 'posts')).sha256, preHashes.post)
    assert.equal(ejsonSha256(originalFields(store.ai_translations[0], 'ai_translations')).sha256, preHashes.trans)
    assert.equal(ejsonSha256(originalFields(store.drafts[0], 'drafts')).sha256, preHashes.draft)
    assert.equal(store.drafts[0].history[0].version._bsontype, 'Double', '回滚后 draft.history[0].version 仍为 BSON.Double')
    assert.equal(store.ai_translations[0].sourceBlockSnapshots[0].score._bsontype, 'Double', '回滚后 snapshot score 仍为 BSON.Double')
    assert.equal(Object.hasOwn(store.drafts[0], 'text'), false)
  } finally {
    for (const file of await readdir(dir)) await unlink(join(dir, file))
    await rmdir(dir)
  }
}

// 4. Bug 1 & Round 4 regressions:
// - `attempting` is persisted BEFORE updateOne
// - CAS conflict records `status: 'cas-conflict'`, subsequent unattempted doc stays `status: 'pending'`
// - Rollback ALWAYS skips `cas-conflict` AND `pending` without probing live DB, even if another migration later writes identical Plate!
{
  const okId = new ObjectId()
  const conflictId = new ObjectId()
  const pendingId = new ObjectId()
  const store = cloneBson({
    posts: [
      { _id: okId, title: 'Doc 1', contentFormat: 'lexical', content: JSON.stringify(state(para(text('Doc 1 body')))), text: 'Doc 1 body' },
      { _id: conflictId, title: 'Doc 2', contentFormat: 'lexical', content: JSON.stringify(state(para(text('Doc 2 old')))), text: 'Doc 2 old' },
      { _id: pendingId, title: 'Doc 3', contentFormat: 'lexical', content: JSON.stringify(state(para(text('Doc 3 unattempted')))), text: 'Doc 3 unattempted' },
    ],
    notes: [],
    pages: [],
    ai_translations: [],
    drafts: [],
  })
  const dir = await mkdtemp(join(process.cwd(), '.verify-rollback-cas-'))
  try {
    let writeStep = 0
    let sawAttemptingBeforeUpdate = false
    const db = makeInMemoryDb('sinpersonalspace-verify', store, {
      onUpdate(_name, filter) {
        writeStep++
        if (writeStep === 1 && filter._id.equals(okId)) {
          // Verify `status: 'attempting'` was persisted BEFORE updateOne ran
          const bName = readFileSync(
            join(dir, fsReaddirSync(dir).find((f) => f.startsWith('backup-'))),
            'utf8',
          )
          const snap = BSON.EJSON.parse(bName, { relaxed: false })
          sawAttemptingBeforeUpdate =
            snap.documents[0].status === 'attempting' &&
            snap.documents[1].status === 'pending' &&
            snap.documents[2].status === 'pending'
        }
        if (writeStep === 2 && filter._id.equals(conflictId)) {
          // Concurrent edit happened right before Doc 2's CAS write!
          store.posts[1].text = 'CONCURRENT_LIVE_EDIT_MUST_SURVIVE'
          store.posts[1].content = JSON.stringify(state(para(text('CONCURRENT_LIVE_EDIT_MUST_SURVIVE'))))
          return { matchedCount: 0, modifiedCount: 0 }
        }
        return null
      },
    })

    await assert.rejects(migrateDatabase(db, { report: dir, write: true }, () => {}), /备份后发生变动/)
    assert.equal(sawAttemptingBeforeUpdate, true, '调用 updateOne 之前必须先持久化 status: attempting')
    const backupFile = (await readdir(dir)).find((f) => f.startsWith('backup-'))
    const backupPath = join(dir, backupFile)
    const backupParsed = BSON.EJSON.parse(await readFile(backupPath, 'utf8'), { relaxed: false })
    assert.equal(backupParsed.documents[0].status, 'applied', '第 1 篇已提交应为 status: applied')
    assert.equal(backupParsed.documents[0].applied, true)
    assert.equal(backupParsed.documents[1].status, 'cas-conflict', '第 2 篇 CAS 冲突必须为 status: cas-conflict')
    assert.equal(backupParsed.documents[1].casConflict, true)
    assert.equal(backupParsed.documents[2].status, 'pending', '第 3 篇尚未尝试必须保持 status: pending')
    assert.equal(store.posts[0].contentFormat, 'plate')
    assert.equal(store.posts[1].text, 'CONCURRENT_LIVE_EDIT_MUST_SURVIVE')
    assert.equal(store.posts[2].contentFormat, 'lexical')

    // Even if another migration later writes identical Plate to Doc 2 (`cas-conflict`) AND Doc 3 (`pending`),
    // rollback MUST ALWAYS skip both without probing live DB or overwriting them!
    const savedDoc2 = cloneBson(store.posts[1])
    Object.assign(store.posts[1], cloneBson(backupParsed.documents[1].migrated))
    Object.assign(store.posts[2], cloneBson(backupParsed.documents[2].migrated))
    let probedNonApplicable = false
    const rbDbProbeCheck = {
      databaseName: 'sinpersonalspace-verify',
      collection(name) {
        const inner = makeInMemoryDb('sinpersonalspace-verify', store).collection(name)
        return {
          ...inner,
          async findOne(filter, opts) {
            if (filter._id?.equals(conflictId) || filter._id?.equals(pendingId)) probedNonApplicable = true
            return inner.findOne(filter, opts)
          },
        }
      },
    }
    const rbCasDry = await rollbackDatabase(rbDbProbeCheck, { backupPath, write: false }, () => {})
    assert.equal(probedNonApplicable, false, 'cas-conflict 与 pending 条目均不得探测线上库')
    assert.equal(rbCasDry.count, 1)
    assert.equal(rbCasDry.skippedCount, 2)
    assert.equal(rbCasDry.results.find((r) => r.id === String(conflictId)).reason, 'cas-conflict')
    assert.equal(rbCasDry.results.find((r) => r.id === String(pendingId)).reason, 'pending')
    store.posts[1] = savedDoc2

    // Rollback --write restores Doc 1 ONLY; skips Doc 2 (cas-conflict) AND leaves Doc 3's later-migrated Plate untouched!
    const rb = await rollbackDatabase(rbDbProbeCheck, { backupPath, write: true }, () => {})
    assert.equal(probedNonApplicable, false, 'write 模式同样不得探测 cas-conflict 与 pending 条目')
    assert.equal(rb.count, 1, '仅回滚 status: applied 的 1 篇文档')
    assert.equal(rb.skippedCount, 2, 'cas-conflict 与 pending 共 2 篇文档必须跳过')
    assert.equal(store.posts[0].contentFormat, 'lexical', 'Doc 1 恢复为 Lexical')
    assert.equal(store.posts[1].text, 'CONCURRENT_LIVE_EDIT_MUST_SURVIVE', 'Doc 2 的并发新编辑绝不得被回滚覆盖！')
    assert.equal(store.posts[2].contentFormat, 'plate', 'Doc 3 为 pending 条目，即使后续另一次迁移写了相同 Plate 也绝不得被旧备份回滚！')
  } finally {
    for (const file of await readdir(dir)) await unlink(join(dir, file))
    await rmdir(dir)
  }
}

// 4b. Round 2/4 crash-safety regressions:
// (a) status:'attempting' + live doc matches migrated (committed before crash/dropped ACK) -> recovered in dry-run & write via CAS
// (b) status:'attempting' + live doc concurrently edited (does NOT match migrated) -> skipped safely
// (c) atomic initial wx creation (EEXIST on concurrent runs) + temp+rename updates preserve prior backup on error
{
  const unackedId = new ObjectId()
  const concurrentId = new ObjectId()
  const store = cloneBson({
    posts: [
      { _id: unackedId, title: 'Unacked Doc', contentFormat: 'lexical', content: JSON.stringify(state(para(text('Unacked original')))), text: 'Unacked original' },
      { _id: concurrentId, title: 'Concurrent Doc', contentFormat: 'lexical', content: JSON.stringify(state(para(text('Concurrent original')))), text: 'Concurrent original' },
    ],
    notes: [],
    pages: [],
    ai_translations: [],
    drafts: [],
  })
  const unackedPreHash = ejsonSha256(originalFields(store.posts[0], 'posts')).sha256
  const dir = await mkdtemp(join(process.cwd(), '.verify-rollback-unacked-'))
  try {
    const db = makeInMemoryDb('sinpersonalspace-verify', store)
    const migReport = await migrateDatabase(db, { report: dir, write: true }, () => {})
    const backupPath = join(dir, migReport.backup)
    const parsed = BSON.EJSON.parse(await readFile(backupPath, 'utf8'), { relaxed: false })
    // Simulate crash/dropped ACK right after updateOne while status was 'attempting':
    // Doc 0 has live migrated state; Doc 1 was concurrently edited to something else.
    parsed.documents[0].status = 'attempting'
    parsed.documents[0].applied = false
    parsed.documents[1].status = 'attempting'
    parsed.documents[1].applied = false
    await writeFile(backupPath, BSON.EJSON.stringify(parsed, { relaxed: false }), 'utf8')
    store.posts[1].text = 'CONCURRENT_EDIT_ON_UNAPPLIED'

    const dry = await rollbackDatabase(db, { backupPath, write: false }, () => {})
    assert.equal(dry.count, 1, 'dry-run 必须识别出 status:attempting 且线上等于 migrated 的已提交写入')
    assert.equal(dry.skippedCount, 1, 'dry-run 必须跳过 status:attempting 且线上已被并发改写的文档')
    assert.equal(dry.results.find((r) => r.id === String(unackedId)).recoveredUnacked, true)
    assert.equal(dry.results.find((r) => r.id === String(concurrentId)).mode, 'skipped-unapplied')
    assert.equal(dry.results.find((r) => r.id === String(concurrentId)).reason, 'attempting-unmatched')

    const rb = await rollbackDatabase(db, { backupPath, write: true }, () => {})
    assert.equal(rb.count, 1, 'write 必须通过 CAS 回滚 committed-but-unacked 文档')
    assert.equal(rb.skippedCount, 1, 'write 必须跳过并发改写的 unapplied 文档')
    assert.equal(rb.results.find((r) => r.id === String(unackedId)).recoveredUnacked, true)
    assert.equal(ejsonSha256(originalFields(store.posts[0], 'posts')).sha256, unackedPreHash)
    assert.equal(store.posts[0].contentFormat, 'lexical')
    assert.equal(store.posts[1].text, 'CONCURRENT_EDIT_ON_UNAPPLIED')

    // (c) Atomic initial wx creation (EEXIST on concurrent creation) + temp+rename updates preserve prior backup on error
    const atomicPath = join(dir, 'atomic-backup.json')
    await writeAtomicBackupFile(atomicPath, '{"v":1}', 1, { initial: true })
    assert.equal(await readFile(atomicPath, 'utf8'), '{"v":1}')
    await assert.rejects(
      writeAtomicBackupFile(atomicPath, '{"v":999}', 2, { initial: true }),
      (err) => err?.code === 'EEXIST',
      '并发重复 initial 创建必须通过 O_CREAT|O_EXCL 直接返回 EEXIST',
    )
    assert.equal(await readFile(atomicPath, 'utf8'), '{"v":1}', 'EEXIST 拒绝后原备份内容必须毫发无损')
    await assert.rejects(
      writeAtomicBackupFile(atomicPath, '{"v":2}', 2, {
        writeFileFn: async (tmpPath, data, opts) => {
          await writeFile(tmpPath, data.slice(0, 3), opts)
          throw new Error('ENOSPC simulated')
        },
      }),
      /ENOSPC simulated/,
    )
    assert.equal(await readFile(atomicPath, 'utf8'), '{"v":1}', '写入中断时原备份文件必须毫发无损')
    await assert.rejects(
      writeAtomicBackupFile(atomicPath, '{"v":3}', 3, {
        renameFn: () => {
          throw new Error('EIO rename simulated')
        },
      }),
      /EIO rename simulated/,
    )
    assert.equal(await readFile(atomicPath, 'utf8'), '{"v":1}', 'rename 失败时原备份文件必须毫发无损')
    assert.equal((await readdir(dir)).some((f) => f.includes('.tmp-')), false, '失败后不得残留任何 .tmp-* 文件')
  } finally {
    for (const file of await readdir(dir)) await unlink(join(dir, file))
    await rmdir(dir)
  }
}

// 5. Bug 6 regression: buildContentRefreshWebhookRequest passes the REAL Web webhook receiver route.ts!
{
  const webRequire = createRequire(new URL('../apps/web/package.json', import.meta.url))
  const ts = webRequire('typescript')
  const loadTs = (relPath, extra = {}) => {
    const code = ts.transpileModule(readFileSync(new URL(relPath, import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText
    const mod = { exports: {} }
    vm.runInNewContext(code, { module: mod, exports: mod.exports, ...extra })
    return mod.exports
  }
  const webhookEvents = loadTs('../apps/web/lib/webhook-events.ts')
  const revalidatedTags = []
  let notebookInvalidates = 0
  let yuujinchouInvalidates = 0
  const routeMod = loadTs('../apps/web/app/api/webhooks/mix-space/route.ts', {
    Buffer,
    process,
    Response,
    require: (id) =>
      id.endsWith('/lib/webhook-events')
        ? webhookEvents
        : id.endsWith('/lib/i18n/config')
          ? { invalidateProxyLocalesCache: () => {} }
          : id.endsWith('/lib/notebook-data')
          ? { invalidateNotebookConfigAndCache: () => { notebookInvalidates++ } }
          : id.endsWith('/lib/yuujinchou-data')
            ? { invalidateYuujinchouConfigAndCache: () => { yuujinchouInvalidates++ } }
            : id === 'next/cache'
              ? { revalidateTag: (tag) => revalidatedTags.push(tag) }
              : webRequire(id),
  })
  const prevSecret = process.env.MIX_SPACE_WEBHOOK_SECRET
  const testSecret = 'rollback-webhook-test-secret'
  process.env.MIX_SPACE_WEBHOOK_SECRET = testSecret
  try {
    const built = buildContentRefreshWebhookRequest('http://127.0.0.1:2523/api/webhooks/mix-space', testSecret)
    const response = await routeMod.POST(new Request(built.url, built.init))
    assert.equal(response.status, 200, '真实 Web webhook 接收端必须返回 200')
    assert.deepEqual(await response.json(), { event: 'CONTENT_REFRESH', revalidated: true })
    assert.deepEqual([...revalidatedTags].sort(), [...webhookEvents.allTags].sort(), 'CONTENT_REFRESH 必须使全部公开缓存标签失效')
    assert.equal(notebookInvalidates, 1, 'CONTENT_REFRESH 必须同步失效小本子配置与索引缓存')
    assert.equal(yuujinchouInvalidates, 1, 'CONTENT_REFRESH 必须同步失效友人帐配置与索引缓存')
  } finally {
    if (prevSecret === undefined) delete process.env.MIX_SPACE_WEBHOOK_SECRET
    else process.env.MIX_SPACE_WEBHOOK_SECRET = prevSecret
  }
}

console.log('PASS rollback-plate-migration: CLI guards, BSON Double(1.0) round-trip, CAS-conflict unapplied skip, post-migration edit guard, single-doc --id, full byte-exact restore, and real Web CONTENT_REFRESH webhook verification')
