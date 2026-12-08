// 不用 AI 接口、由人（或 Agent）翻译 Markdown 文章 / 手记 / 页面，写进 Core 的 ai_translations，
// 哈希调用 Core 自己的代码计算，写入后给订阅了 TRANSLATION_CREATE / TRANSLATION_UPDATE 的 Webhook 发事件。
// 默认连本地开发库（pnpm dev 的 Mongo 27018、shrio-import-20261014），MONGO / DB 环境变量可改。
import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { MongoClient } from 'mongodb'
import type { Db } from 'mongodb'
import { test } from 'vitest'

import { ContentFormat } from '~/shared/types/content-format.type'
import { computeContentHash } from '~/utils/content.util'
import { md5 } from '~/utils/tool.util'
import { findArticle, type Article } from './source'

const mode = process.env.MT_MODE
const ids = (process.env.MT_IDS ?? '').split(',').filter(Boolean)
const langs = (process.env.MT_LANGS ?? '').split(',').filter(Boolean)
const dir = resolve(__dirname, '../../../../.local/manual-translation')

// 与 Core 的 BaseTranslationService.toArticleContent 相同：没有的字段是 undefined
function source(doc: Record<string, any>) {
  return {
    title: doc.title,
    text: doc.text,
    subtitle: doc.subtitle ?? undefined,
    summary: doc.summary ?? undefined,
    tags: doc.tags,
    contentFormat: doc.contentFormat,
    content: doc.content,
  }
}

function extract({ refType, doc }: Article, id: string) {
  const content = source(doc)
  const file = resolve(dir, `${id}.source.json`)
  writeFileSync(
    file,
    `${JSON.stringify({ refType, title: content.title, subtitle: content.subtitle, summary: content.summary, tags: content.tags, contentFormat: content.contentFormat, text: content.text }, null, 2)}\n`,
  )
  console.log(`extract ${id} → ${file}`)
}

function build({ doc }: Article, translated: Record<string, any>) {
  const content = source(doc)
  if (!translated.text) throw new Error('Markdown 原文需要 text')
  return {
    title: translated.title ?? content.title,
    subtitle: translated.subtitle ?? content.subtitle,
    summary: translated.summary ?? content.summary,
    tags: translated.tags ?? content.tags,
    text: translated.text,
    contentFormat: content.contentFormat ?? ContentFormat.Markdown,
    hash: computeContentHash(content, 'zh'),
    sourceMetaHashes: {
      title: md5(content.title),
      subtitle: content.subtitle ? md5(content.subtitle) : undefined,
      summary: content.summary ? md5(content.summary) : undefined,
      tags: content.tags?.length ? md5(content.tags.join('|||')) : undefined,
    },
  }
}

// 和 Core 发 Webhook 的方式相同：请求体 JSON，HMAC-SHA256（密钥是该 Webhook 记录的 secret）放在 X-Webhook-Signature256
async function notify(db: Db, event: string, payload: unknown) {
  const hooks = await db
    .collection('webhooks')
    .find({ enabled: true, events: event })
    .toArray()
  for (const hook of hooks) {
    const body = JSON.stringify(payload)
    const signature = createHmac('sha256', hook.secret)
      .update(body)
      .digest('hex')
    const response = await fetch(hook.payloadUrl, {
      method: 'POST',
      body,
      headers: {
        'content-type': 'application/json',
        'x-webhook-event': event,
        'x-webhook-signature256': signature,
      },
    }).catch((error) => error)
    console.log(
      `webhook ${event} → ${hook.payloadUrl}：${response instanceof Error ? response.message : response.status}`,
    )
  }
}

test('manual translation', async () => {
  if (!['extract', 'apply', 'check', 'refresh'].includes(mode ?? '')) {
    throw new Error('MT_MODE 要是 extract、apply、check 或 refresh')
  }
  mkdirSync(dir, { recursive: true })
  const client = await MongoClient.connect(
    process.env.MONGO ?? 'mongodb://127.0.0.1:27018',
  )
  const db = client.db(process.env.DB ?? 'shrio-import-20261014')
  const translations = db.collection('ai_translations')
  try {
    if (mode === 'refresh') await notify(db, 'CONTENT_REFRESH', 'restore_done')
    for (const id of ids) {
      const article = await findArticle(db, id)
      if (mode === 'extract') {
        extract(article, id)
        continue
      }
      for (const lang of langs) {
        const existing = await translations.findOne({
          refId: id,
          refType: article.refType,
          lang,
        })
        if (mode === 'check') {
          const content = source(article.doc)
          const hash = computeContentHash(
            content,
            existing?.sourceLang ?? 'zh',
          )
          console.log(
            `check ${id} ${lang}: 库里 ${existing?.hash} / 重算 ${hash} → ${existing?.hash === hash ? '一致' : '不一致'}`,
          )
          continue
        }
        if (existing && !process.env.MT_FORCE) {
          console.log(`skip ${id} ${lang}：已有译文（MT_FORCE=1 覆盖）`)
          continue
        }
        const file = resolve(dir, `${id}.${lang}.json`)
        if (!existsSync(file)) throw new Error(`缺少译文文件 ${file}`)
        const built = build(article, JSON.parse(readFileSync(file, 'utf8')))
        const result = await translations.findOneAndUpdate(
          { refId: id, refType: article.refType, lang },
          {
            $set: {
              ...built,
              sourceLang: 'zh',
              sourceModified:
                article.doc.modified ?? article.doc.created ?? undefined,
              aiModel: process.env.MT_MODEL ?? 'claude-opus-5-5',
              aiProvider: 'manual',
            },
            $setOnInsert: { created: new Date() },
          },
          { upsert: true, returnDocument: 'after' },
        )
        console.log(`apply ${id} ${lang}：${built.title}`)
        await notify(
          db,
          existing ? 'TRANSLATION_UPDATE' : 'TRANSLATION_CREATE',
          {
            id: String(result?._id),
            refId: id,
            refType: article.refType,
            lang,
            title: built.title,
          },
        )
      }
    }
  } finally {
    await client.close()
  }
})
