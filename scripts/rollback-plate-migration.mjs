// 5-second byte-exact BSON EJSON rollback for `scripts/migrate-lexical-to-plate.mjs`.
// Restores ONLY committed (`applied: true`) migration entries' managed fields without
// touching CAS-conflicted un-migrated docs or post-migration views/comments, verifies
// current migrated state before overwriting (unless --force), and confirms SHA-256 BSON.EJSON
// byte identity against the backup file.
import { createHash, createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { parseArgs } from 'node:util'
import { MANAGED_FIELDS_BY_COLLECTION, originalFields } from './migrate-lexical-to-plate.mjs'

const coreRequire = createRequire(new URL('../apps/core/package.json', import.meta.url))
const { MongoClient, BSON } = coreRequire('mongodb')

function parseCliArgs(args) {
  const { values } = parseArgs({
    args,
    options: {
      mongo: { type: 'string' },
      db: { type: 'string' },
      backup: { type: 'string' },
      'allow-db': { type: 'string' },
      id: { type: 'string' },
      'dry-run': { type: 'boolean' },
      write: { type: 'boolean' },
      force: { type: 'boolean' },
      'bust-cache': { type: 'boolean' },
      redis: { type: 'string' },
      'webhook-url': { type: 'string' },
      'webhook-secret': { type: 'string' },
    },
  })
  if (!values.mongo?.trim() || !values.db?.trim()) {
    throw new Error('必须显式传入 --mongo 和 --db。')
  }
  if (values.db !== 'sinpersonalspace-verify' && values['allow-db'] !== values.db) {
    throw new Error('该库不属于隔离测试库。需要 --allow-db 与 --db 完全相同。')
  }
  if (!values.backup?.trim()) {
    throw new Error('必须传入 --backup <backup-ts.json>。')
  }
  if (values.write && values['dry-run']) {
    throw new Error('--write 和 --dry-run 不能同时使用。')
  }
  return values
}

function canonicalizePlainObjects(value) {
  if (Array.isArray(value)) return value.map(canonicalizePlainObjects)
  if (!value || typeof value !== 'object') return value
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) return value
  const out = {}
  for (const key of Object.keys(value).sort()) {
    out[key] = canonicalizePlainObjects(value[key])
  }
  return out
}

export function ejsonSha256(value) {
  const serialized = BSON.EJSON.stringify(canonicalizePlainObjects(value), { relaxed: false })
  return {
    serialized,
    sha256: createHash('sha256').update(serialized, 'utf8').digest('hex'),
  }
}

export function buildRollbackUpdate(collection, original) {
  const managedKeys = MANAGED_FIELDS_BY_COLLECTION[collection]
  if (!managedKeys) {
    throw new Error(`未知集合，拒绝回滚：${collection}`)
  }
  const set = {}
  const unset = {}
  for (const key of managedKeys) {
    if (Object.hasOwn(original, key)) set[key] = original[key]
    else unset[key] = ''
  }
  return {
    ...(Object.keys(set).length ? { $set: set } : {}),
    ...(Object.keys(unset).length ? { $unset: unset } : {}),
  }
}

// Matches `apps/web/app/api/webhooks/mix-space/route.ts` (:22, :49, :60-61) 1:1.
export function buildContentRefreshWebhookRequest(webhookUrl, webhookSecret) {
  const body = JSON.stringify('restore_done')
  const signature = createHmac('sha256', webhookSecret).update(body, 'utf8').digest('hex')
  return {
    url: webhookUrl,
    init: {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-webhook-event': 'CONTENT_REFRESH',
        'x-webhook-signature256': signature,
      },
      body,
    },
  }
}

export async function bustCaches({
  redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6380',
  webhookUrl = process.env.WEBHOOK_URL,
  webhookSecret = process.env.WEBHOOK_SECRET || process.env.MIX_SPACE_WEBHOOK_SECRET,
} = {}) {
  const result = { redisGeneration: null, snippetKeysDeleted: 0, webhookStatus: null }
  if (redisUrl) {
    const Redis = coreRequire('ioredis')
    const redis = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 })
    try {
      await redis.connect()
      result.redisGeneration = await redis.incr('mx:api_cache_generation')
      let cursor = '0'
      do {
        const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', 'mx:snippet_cache*', 'COUNT', 200)
        cursor = nextCursor
        if (keys.length) {
          result.snippetKeysDeleted += await redis.del(...keys)
        }
      } while (cursor !== '0')
    } finally {
      redis.disconnect()
    }
  }
  if (webhookUrl && webhookSecret) {
    const req = buildContentRefreshWebhookRequest(webhookUrl, webhookSecret)
    const response = await fetch(req.url, {
      ...req.init,
      signal: AbortSignal.timeout(5000),
    })
    result.webhookStatus = response.status
    if (!response.ok) {
      throw new Error(`CONTENT_REFRESH webhook 返回异常状态码：${response.status}`)
    }
  }
  return result
}

export async function rollbackDatabase(
  db,
  { backupPath, write = false, id, force = false, bustCache = false, cacheOptions = {} },
  log = console.log,
) {
  const startedAt = Date.now()
  const raw = await readFile(backupPath, 'utf8')
  const parsed = BSON.EJSON.parse(raw, { relaxed: false })
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.documents)) {
    throw new Error('备份文件格式无效：缺少 documents 数组。')
  }
  if (parsed.db && parsed.db !== db.databaseName) {
    throw new Error(`备份库名（${parsed.db}）与目标库名（${db.databaseName}）不一致，已中止回滚。`)
  }

  const targets = id
    ? parsed.documents.filter((entry) => String(entry._id) === String(id))
    : parsed.documents

  if (id && targets.length === 0) {
    throw new Error(`备份文件中未找到指定文档 _id：${id}`)
  }

  const results = []
  for (const entry of targets) {
    const { collection, _id, original, migrated, applied, casConflict, status } = entry
    const entryStatus =
      status ?? (casConflict === true ? 'cas-conflict' : applied === true ? 'applied' : 'pending')
    const update = buildRollbackUpdate(collection, original)
    const expected = ejsonSha256(original)
    const col = db.collection(collection)
    const managedKeys = MANAGED_FIELDS_BY_COLLECTION[collection]
    const projection = Object.fromEntries(managedKeys.map((key) => [key, 1]))
    const readOptions = { projection, promoteValues: false, promoteLongs: false }

    // Roll back ONLY `applied` entries OR `attempting` entries whose live doc matches `migrated`.
    // ALWAYS skip `pending` (unattempted) and `cas-conflict` (explicitly rejected) without probing live DB.
    if (entryStatus !== 'applied' && entryStatus !== 'attempting') {
      const skipped = {
        collection,
        id: String(_id),
        mode: 'skipped-unapplied',
        reason: entryStatus,
        verified: false,
      }
      results.push(skipped)
      log(JSON.stringify(skipped))
      continue
    }

    let recoveredUnacked = false
    let unackedCurrentManaged = null
    if (entryStatus === 'attempting') {
      if (migrated && typeof migrated === 'object') {
        const currentDoc = await col.findOne({ _id }, readOptions)
        if (currentDoc) {
          const currentManaged = originalFields(currentDoc, collection)
          if (ejsonSha256(currentManaged).sha256 === ejsonSha256(migrated).sha256) {
            recoveredUnacked = true
            unackedCurrentManaged = currentManaged
          }
        }
      }
      if (!recoveredUnacked) {
        const skipped = {
          collection,
          id: String(_id),
          mode: 'skipped-unapplied',
          reason: 'attempting-unmatched',
          verified: false,
        }
        results.push(skipped)
        log(JSON.stringify(skipped))
        continue
      }
    }

    if (!write) {
      const item = {
        collection,
        id: String(_id),
        mode: 'dry-run',
        ...(recoveredUnacked ? { recoveredUnacked: true } : {}),
        setFields: Object.keys(update.$set ?? {}),
        unsetFields: Object.keys(update.$unset ?? {}),
        expectedSha256: expected.sha256,
        verified: false,
      }
      results.push(item)
      log(JSON.stringify(item))
      continue
    }

    const filter = { _id }
    if (recoveredUnacked) {
      for (const key of managedKeys) {
        filter[key] = Object.hasOwn(unackedCurrentManaged, key)
          ? { $eq: unackedCurrentManaged[key], $exists: true }
          : { $exists: false }
      }
    } else if (!force && migrated && typeof migrated === 'object') {
      const currentDoc = await col.findOne({ _id }, readOptions)
      if (!currentDoc) {
        throw new Error(`回滚目标不存在：${collection}/${_id}`)
      }
      const currentManaged = originalFields(currentDoc, collection)
      const currentHash = ejsonSha256(currentManaged).sha256
      const migratedHash = ejsonSha256(migrated).sha256
      // Allow idempotent re-run if already restored to `original`; block if concurrently modified after migration.
      if (currentHash !== migratedHash && currentHash !== expected.sha256) {
        throw new Error(
          `回滚拒绝覆盖迁移后被修改的文档：${collection}/${_id}（如需强制覆盖请传入 --force）`,
        )
      }
      for (const key of managedKeys) {
        filter[key] = Object.hasOwn(currentManaged, key)
          ? { $eq: currentManaged[key], $exists: true }
          : { $exists: false }
      }
    }

    const res = await col.updateOne(filter, update)
    if (res.matchedCount !== 1) {
      throw new Error(`回滚目标不存在或并发变动：${collection}/${_id}`)
    }

    const afterDoc = await col.findOne({ _id }, readOptions)
    if (!afterDoc) {
      throw new Error(`回滚后无法回读验证：${collection}/${_id}`)
    }
    const actualOriginal = originalFields(afterDoc, collection)
    const actual = ejsonSha256(actualOriginal)
    if (actual.sha256 !== expected.sha256) {
      throw new Error(
        `回滚后字节校验失败：${collection}/${_id}（期望 ${expected.sha256}，实际 ${actual.sha256}）`,
      )
    }

    const item = {
      collection,
      id: String(_id),
      mode: 'written',
      ...(recoveredUnacked ? { recoveredUnacked: true } : {}),
      setFields: Object.keys(update.$set ?? {}),
      unsetFields: Object.keys(update.$unset ?? {}),
      sha256: actual.sha256,
      verified: true,
    }
    results.push(item)
    log(JSON.stringify(item))
  }

  let cacheResult = null
  if (write && bustCache) {
    cacheResult = await bustCaches(cacheOptions)
  }

  const durationMs = Date.now() - startedAt
  return {
    db: db.databaseName,
    mode: write ? 'write' : 'dry-run',
    count: results.filter((r) => r.mode !== 'skipped-unapplied').length,
    skippedCount: results.filter((r) => r.mode === 'skipped-unapplied').length,
    durationMs,
    results,
    ...(cacheResult ? { cache: cacheResult } : {}),
  }
}

if (import.meta.main) {
  let client
  try {
    const args = parseCliArgs(process.argv.slice(2))
    client = new MongoClient(args.mongo, { serverSelectionTimeoutMS: 5000 })
    await client.connect()
    const summary = await rollbackDatabase(client.db(args.db), {
      backupPath: args.backup,
      write: Boolean(args.write),
      id: args.id,
      force: Boolean(args.force),
      bustCache: Boolean(args['bust-cache']),
      cacheOptions: {
        ...(args.redis ? { redisUrl: args.redis } : {}),
        ...(args['webhook-url'] ? { webhookUrl: args['webhook-url'] } : {}),
        ...(args['webhook-secret'] ? { webhookSecret: args['webhook-secret'] } : {}),
      },
    })
    console.log(JSON.stringify({ summary: { ...summary, results: undefined } }))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    await client?.close()
  }
}
