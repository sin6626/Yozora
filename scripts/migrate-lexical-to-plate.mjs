import { createHash } from 'node:crypto'
import { renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { isSuzuriEnvelope, toMarkdown } from '../apps/core/node_modules/@suzuri/editor/dist/schema/index.js'
import { lexicalToPlate, sanitizePlateForPublicText } from './lib/lexical-to-plate.mjs'

const { MongoClient, BSON } = createRequire(new URL('../apps/core/package.json', import.meta.url))('mongodb')
const richFields = ['contentFormat', 'content', 'text']
const parentCollections = new Set(['posts', 'notes', 'pages'])
const collections = ['posts', 'notes', 'pages', 'ai_translations', 'drafts']

export const MANAGED_FIELDS_BY_COLLECTION = {
  posts: richFields,
  notes: richFields,
  pages: richFields,
  drafts: [...richFields, 'history'],
  ai_translations: [...richFields, 'hash', 'sourceBlockSnapshots'],
}

// Unwrap BSON wrappers (Int32 / Double / Long) for JS comparisons while keeping
// original BSON instances untouched in backup EJSON and Mongo updates.
function unwrapBsonPrimitive(value) {
  if (value && typeof value === 'object' && typeof value._bsontype === 'string') {
    if (typeof value.valueOf === 'function') return value.valueOf()
  }
  return value
}

function normalizeLexicalValueForHash(value) {
  if (Array.isArray(value)) return value.map((item) => normalizeLexicalValueForHash(item))
  if (!value || typeof value !== 'object') return value
  const normalized = {}
  for (const key of Object.keys(value).sort()) {
    const raw = value[key]
    if (key === '$' && raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const stateNormalized = {}
      for (const stateKey of Object.keys(raw).sort()) {
        if (stateKey === 'blockId') continue
        stateNormalized[stateKey] = normalizeLexicalValueForHash(raw[stateKey])
      }
      if (Object.keys(stateNormalized).length > 0) normalized[key] = stateNormalized
      continue
    }
    normalized[key] = normalizeLexicalValueForHash(raw)
  }
  return normalized
}

export function canonicalizeLexicalContentForHash(content) {
  if (!content) return content
  try {
    return JSON.stringify(normalizeLexicalValueForHash(JSON.parse(content)))
  } catch {
    return content
  }
}

export function canonicalizePlateContentForHash(content) {
  if (!content) return content
  try {
    const parsed = JSON.parse(content)
    if (!isSuzuriEnvelope(parsed)) return content
    return JSON.stringify(parsed.document, (_, value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, value[key]]))
    })
  } catch {
    return content
  }
}

// Mirrors Core `apps/core/src/utils/content.util.ts:computeContentHash` byte-for-byte.
export function computeContentHash(doc, sourceLang) {
  const sourceOfTruth =
    doc.contentFormat === 'lexical'
      ? canonicalizeLexicalContentForHash(doc.content)
      : doc.contentFormat === 'plate'
        ? canonicalizePlateContentForHash(doc.content)
        : doc.text

  const payload = JSON.stringify({
    title: doc.title,
    subtitle: Object.hasOwn(doc, 'subtitle') ? (doc.subtitle ?? undefined) : undefined,
    content: sourceOfTruth,
    summary: Object.hasOwn(doc, 'summary') ? (doc.summary ?? undefined) : undefined,
    tags: Object.hasOwn(doc, 'tags') ? doc.tags : undefined,
    sourceLang,
  })
  return createHash('md5').update(payload).digest('hex')
}

export function computePlateContentHash(doc, sourceLang) {
  return computeContentHash({ ...doc, contentFormat: 'plate' }, sourceLang)
}

function options(args) {
  const { values } = parseArgs({ args, options: {
    mongo: { type: 'string' }, db: { type: 'string' }, report: { type: 'string' },
    'allow-db': { type: 'string' }, 'dry-run': { type: 'boolean' }, write: { type: 'boolean' },
  } })
  if (!values.mongo?.trim() || !values.db?.trim()) throw new Error('必须显式传入 --mongo 和 --db。')
  if (values.db !== 'sinpersonalspace-verify' && values['allow-db'] !== values.db)
    throw new Error('该库不属于隔离测试库。需要 --allow-db 与 --db 完全相同。')
  if (!values.report?.trim()) throw new Error('必须传入 --report <目录>。')
  if (values.write && values['dry-run']) throw new Error('--write 和 --dry-run 不能同时使用。')
  return values
}

function markdownDiff(previous, next) {
  if (typeof previous !== 'string') return { stored: false, afterChars: next.length }
  let first = 0
  while (first < previous.length && first < next.length && previous[first] === next[first]) first++
  const identical = previous === next
  return {
    stored: true, identical, beforeChars: previous.length, afterChars: next.length,
    ...(!identical && {
      firstChangedLine: previous.slice(0, first).split('\n').length,
      beforeExcerpt: previous.slice(first, first + 80), afterExcerpt: next.slice(first, first + 80),
    }),
  }
}

// Core restores a reference by version, or applies its JSON delta to the
// nearest older full snapshot (and to the live draft when no base exists).
function protectedBases(history) {
  const protectedVersions = new Set()
  for (const [index, entry] of history.entries()) {
    if (entry.isFullSnapshot) continue
    if (entry.refVersion != null) protectedVersions.add(unwrapBsonPrimitive(entry.refVersion))
    if (entry.baseVersion != null) protectedVersions.add(unwrapBsonPrimitive(entry.baseVersion))
    const olderFull = history.slice(index + 1).find((h) => h.isFullSnapshot)
    protectedVersions.add(olderFull ? unwrapBsonPrimitive(olderFull.version) : undefined)
  }
  return protectedVersions
}

function applyMigrationUpdateToCopy(original, set, unset, collection) {
  const migrated = BSON.EJSON.parse(
    BSON.EJSON.stringify(original, { relaxed: false }),
    { relaxed: false },
  )
  for (const [path, value] of Object.entries(set)) {
    const parts = path.split('.')
    let cursor = migrated
    for (let i = 0; i < parts.length - 1; i++) {
      cursor = cursor[parts[i]]
    }
    cursor[parts.at(-1)] = value
  }
  for (const key of Object.keys(unset)) {
    delete migrated[key]
  }
  return originalFields(migrated, collection)
}

function planDocument(collection, doc, migratedParents, convertOptions) {
  const rows = []
  const set = {}
  const unset = {}
  const history = collection === 'drafts' ? doc.history ?? [] : []
  const bases = protectedBases(history)
  function plan(source, prefix, reason) {
    if (source.contentFormat !== 'lexical') return
    const { envelope, report } = lexicalToPlate(source.content, convertOptions)
    const version = unwrapBsonPrimitive(source.version)
    const row = {
      collection, id: String(doc._id), title: source.title ?? doc.title ?? '', path: prefix || '$',
      ...(prefix && { version }), ...report, diff: null,
    }
    rows.push(row)
    if (reason) {
      row.status = 'blocked'
      row.warnings.push(reason)
    }
    if (!envelope || reason) {
      row.after = {}
      return
    }
    const sanitized = sanitizePlateForPublicText(envelope)
    const result = toMarkdown(sanitized)
    for (const diagnostic of result.diagnostics) row.warnings.push(diagnostic.message)
    if (!result.ok) {
      row.status = 'blocked'
      row.after = {}
      row.error = 'Suzuri 无法生成 Markdown'
      return
    }
    const projectedText = result.markdown.trim()
    row.diff = markdownDiff(source.text, projectedText)
    const key = prefix ? prefix + '.' : ''
    set[key + 'contentFormat'] = 'plate'
    set[key + 'content'] = JSON.stringify(envelope)
    set[key + 'text'] = projectedText
  }
  plan(doc, '', bases.has(undefined) && '历史恢复可能使用当前正文作为基底，须保留原格式。')
  history.forEach((entry, i) => {
    if (entry.isFullSnapshot === true)
      plan(entry, `history.${i}`, bases.has(unwrapBsonPrimitive(entry.version)) && '差量或引用版本依赖这份全量快照，须保留原格式。')
  })

  // Sync AI translation freshness ONLY when its pre-migration hash matched the parent's
  // pre-migration hash; already-stale translations keep their stale hash untouched.
  if (collection === 'ai_translations' && doc.refId && migratedParents.has(String(doc.refId))) {
    const parent = migratedParents.get(String(doc.refId))
    const sourceLang = parent.before.meta?.lang || doc.sourceLang || 'unknown'
    const preMigrationHash = computeContentHash(parent.before, sourceLang)
    const wasFresh = doc.hash === preMigrationHash
    if (wasFresh) {
      const nextHash = computeContentHash(parent.after, sourceLang)
      const hashChanged = doc.hash !== nextHash
      const clearSnapshots = Object.hasOwn(doc, 'sourceBlockSnapshots')
      if (hashChanged) set.hash = nextHash
      if (clearSnapshots) unset.sourceBlockSnapshots = ''
      if (hashChanged || clearSnapshots) {
        if (rows.length === 0) {
          rows.push({
            collection,
            id: String(doc._id),
            title: doc.title ?? '',
            path: '$',
            status: 'converted',
            before: {},
            after: {},
            unsupported: [],
            warnings: ['Updated fresh AI translation hash/sourceBlockSnapshots for migrated Plate parent'],
            diff: null,
          })
        } else {
          rows[0].warnings.push('Updated fresh AI translation hash/sourceBlockSnapshots for migrated Plate parent')
        }
      }
    } else if (rows.length > 0) {
      rows[0].warnings.push('Preserved existing stale AI translation hash (did not match pre-migration parent hash)')
    }
  }

  return { rows, set, unset }
}

// Preserve BSON types and field absence in the backup. Compare the same
// fields at write time, including the history array before using its indexes.
export function originalFields(doc, collection) {
  const fields = MANAGED_FIELDS_BY_COLLECTION[collection] ?? richFields
  return Object.fromEntries(fields.filter((key) => Object.hasOwn(doc, key)).map((key) => [key, doc[key]]))
}

function markdownReport(report) {
  const lines = [`# Lexical → Plate · ${report.mode}`, '', `数据库 ${report.db}，共有 ${report.documents.length} 项。`]
  if (report.backup) lines.push('', `原始字段备份 ${report.backup}`)
  for (const row of report.documents) {
    lines.push('', `## ${row.collection} / ${row.id} / ${row.path}`, '',
      `${JSON.stringify(row.title)} · ${row.status} · ${row.write}`, '',
      `节点计数 ${JSON.stringify(row.before)} → ${JSON.stringify(row.after)}`, '',
      `Markdown 差异 ${row.diff ? JSON.stringify(row.diff) : '未生成'}`)
    if (row.error) lines.push('', `错误 ${row.error}`)
    for (const entry of row.unsupported) lines.push('', `- ${entry.path} · ${entry.type} · ${entry.reason}`)
    for (const warning of row.warnings) lines.push('', `- ${warning}`)
  }
  return lines.join('\n') + '\n'
}

// Atomic crash-safe backup write:
// - initial creation uses O_CREAT|O_EXCL (flag: 'wx') directly on backupPath so concurrent
//   runs fail immediately with EEXIST (no existsSync/rename TOCTOU race);
// - subsequent updates to that owned backup file write a unique temp file with wx+flush
//   then atomically replace backupPath via renameSync so an interrupted write never truncates.
export async function writeAtomicBackupFile(
  backupPath,
  content,
  seq,
  {
    initial = false,
    writeFileFn = writeFile,
    writeFileSyncFn = writeFileSync,
    renameFn = renameSync,
    unlinkFn = unlinkSync,
  } = {},
) {
  if (initial) {
    writeFileSyncFn(backupPath, content, { flag: 'wx', flush: true, mode: 0o600 })
    return
  }
  const tmpPath = `${backupPath}.tmp-${process.pid}-${seq}`
  try {
    await writeFileFn(tmpPath, content, { flag: 'wx', flush: true, mode: 0o600 })
    renameFn(tmpPath, backupPath)
  } catch (error) {
    try {
      unlinkFn(tmpPath)
    } catch {}
    throw error
  }
}

export async function migrateDatabase(db, { report: dir, write = false, convertOptions = {} }, log = console.log) {
  const stamp = new Date().toISOString().replaceAll(':', '-')
  const output = { db: db.databaseName, mode: write ? 'write' : 'dry-run', documents: [] }
  const pending = []
  const migratedParents = new Map()

  for (const collection of collections) {
    const lexical = { contentFormat: 'lexical' }
    let filter = lexical
    if (collection === 'drafts') {
      filter = { $or: [lexical, { history: { $elemMatch: { ...lexical, isFullSnapshot: true } } }] }
    } else if (collection === 'ai_translations' && migratedParents.size > 0) {
      filter = { $or: [lexical, { refId: { $in: [...migratedParents.keys()] } }] }
    }

    const projection = { title: 1, text: 1, contentFormat: 1, content: 1 }
    if (parentCollections.has(collection)) {
      projection.subtitle = 1
      projection.summary = 1
      projection.tags = 1
      projection.meta = 1
    }
    if (collection === 'drafts') projection.history = 1
    if (collection === 'ai_translations') {
      projection.refId = 1
      projection.lang = 1
      projection.sourceLang = 1
      projection.hash = 1
      projection.sourceBlockSnapshots = 1
    }

    // Preserve exact BSON types (e.g. Double(1.0) vs Int32(1)) for lossless EJSON backup & rollback.
    for await (const doc of db.collection(collection).find(filter, {
      projection,
      promoteValues: false,
      promoteLongs: false,
    })) {
      const { rows, set, unset } = planDocument(collection, doc, migratedParents, convertOptions)
      for (const row of rows) {
        row.write = row.status === 'blocked' ? 'skipped' : write ? 'pending' : 'dry-run'
        output.documents.push(row)
      }
      if (parentCollections.has(collection) && set.contentFormat === 'plate' && set.content) {
        migratedParents.set(String(doc._id), {
          before: doc,
          after: { ...doc, contentFormat: 'plate', content: set.content, text: set.text },
        })
      }
      if (write && (Object.keys(set).length || Object.keys(unset).length)) {
        const original = originalFields(doc, collection)
        pending.push({
          collection,
          id: doc._id,
          original,
          migrated: applyMigrationUpdateToCopy(original, set, unset, collection),
          status: 'pending',
          set,
          unset,
          rows,
        })
      }
    }
  }

  await mkdir(dir, { recursive: true, mode: 0o700 })
  const fileOptions = { mode: 0o600, flag: 'wx', flush: true }
  const backupPath = pending.length ? join(dir, `backup-${stamp}.json`) : null
  let backupSeq = 0
  const persistBackup = async (initial = false) => {
    if (!backupPath) return
    const documents = pending.map(({ collection, id, original, migrated, status }) => ({
      collection,
      _id: id,
      status,
      applied: status === 'applied',
      ...(status === 'cas-conflict' ? { casConflict: true } : {}),
      original,
      migrated,
    }))
    const payload = BSON.EJSON.stringify({ db: db.databaseName, documents }, { relaxed: false })
    await writeAtomicBackupFile(backupPath, payload, ++backupSeq, { initial })
  }

  if (backupPath) {
    output.backup = `backup-${stamp}.json`
    await persistBackup(true)
  }
  try {
    for (const entry of pending) {
      const { collection, id, original, set, unset, rows } = entry
      const filter = { _id: id }
      const managedKeys = MANAGED_FIELDS_BY_COLLECTION[collection] ?? richFields
      for (const key of managedKeys)
        filter[key] = Object.hasOwn(original, key) ? { $eq: original[key], $exists: true } : { $exists: false }
      const changed = rows.filter((row) => row.write === 'pending')
      // Atomically mark `attempting` BEFORE updateOne so crash/dropped ACK is distinguishable
      // from unattempted `pending` entries and explicit `cas-conflict` rejections.
      entry.status = 'attempting'
      await persistBackup(false)
      // A network failure after updateOne may have reached Mongo already.
      for (const row of changed) row.write = 'unconfirmed'
      const updateOp = {
        ...(Object.keys(set).length ? { $set: set } : {}),
        ...(Object.keys(unset).length ? { $unset: unset } : {}),
      }
      const result = await db.collection(collection).updateOne(filter, updateOp)
      const committed =
        result.matchedCount === 1 &&
        (result.modifiedCount == null || result.modifiedCount === 1)
      for (const row of changed) row.write = committed ? 'written' : 'conflict'
      if (!committed) {
        entry.status = 'cas-conflict'
        await persistBackup(false)
        throw new Error(`${collection}/${id} 在备份后发生变动，已停止写入。`)
      }
      entry.status = 'applied'
      await persistBackup(false)
    }
  } finally {
    for (const row of output.documents) log(JSON.stringify(row))
    await writeFile(join(dir, `report-${stamp}.json`), JSON.stringify(output, null, 2) + '\n', fileOptions)
    await writeFile(join(dir, `report-${stamp}.md`), markdownReport(output), fileOptions)
  }
  return output
}

if (import.meta.main) {
  let client
  try {
    const args = options(process.argv.slice(2))
    client = new MongoClient(args.mongo, { serverSelectionTimeoutMS: 5000 })
    await client.connect()
    await migrateDatabase(client.db(args.db), args)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    await client?.close()
  }
}
