import { createEnvelope, validateDocument } from '@suzuri/editor/schema'
import { describe, expect, it, vi } from 'vitest'

import { PlateTranslationStrategy } from '~/modules/ai/ai-translation/strategies/plate-translation.strategy'
import { ContentFormat } from '~/shared/types/content-format.type'

const source = JSON.stringify(
  createEnvelope({
    children: [
      { type: 'heading', level: 2, children: [{ text: '安装' }] },
      {
        type: 'paragraph',
        children: [
          { text: '先运行 ' },
          { text: 'pnpm install', code: true },
          { text: '，再' },
          { text: '启动', bold: true },
          { text: '。' },
        ],
      },
      { type: 'codeBlock', language: 'ts', children: [{ text: 'const 名字 = 1' }] },
    ],
  } as any),
)

const article = {
  title: '入门',
  text: '',
  subtitle: '副标题',
  summary: '摘要',
  tags: ['前端', '工具'],
  contentFormat: ContentFormat.Plate,
  content: source,
}

function setup(drop: string[] = []) {
  const strategy = new PlateTranslationStrategy()
  const calls: Record<string, string>[] = []
  vi.spyOn(strategy as any, 'callChunkTranslation').mockImplementation(
    async (_lang: unknown, chunk: any) => {
      calls.push(chunk.textEntries)
      const translations: Record<string, string> = {}
      for (const [id, text] of Object.entries<string>(chunk.textEntries)) {
        if (!drop.includes(text)) {
          translations[id] = text
            .split('|||')
            .map((part) => `EN·${part}`)
            .join('|||')
        }
      }
      return { sourceLang: 'zh', translations }
    },
  )
  return { strategy, calls }
}

const translate = (strategy: PlateTranslationStrategy, content = article) =>
  strategy.translate(
    content as any,
    'en',
    {} as any,
    { model: 'm', provider: 'p' },
    {},
  )

describe('PlateTranslationStrategy', () => {
  it('translates text leaves and metadata, never inline code or code blocks', async () => {
    const { strategy, calls } = setup()
    const result = await translate(strategy)

    const sent = Object.values(calls[0])
    expect(sent).toContain('先运行 ')
    expect(sent).not.toContain('pnpm install')
    expect(sent).not.toContain('const 名字 = 1')

    const doc = JSON.parse(result.content!).document
    expect(doc.children[0].children[0].text).toBe('EN·安装')
    expect(doc.children[1].children.map((leaf: any) => leaf.text)).toEqual([
      'EN·先运行 ',
      'pnpm install',
      'EN·，再',
      'EN·启动',
      'EN·。',
    ])
    expect(doc.children[1].children[3].bold).toBe(true)
    expect(doc.children[2].children[0].text).toBe('const 名字 = 1')

    expect(result).toMatchObject({
      sourceLang: 'zh',
      title: 'EN·入门',
      subtitle: 'EN·副标题',
      summary: 'EN·摘要',
      tags: ['EN·前端', 'EN·工具'],
      contentFormat: ContentFormat.Plate,
      aiModel: 'm',
      aiProvider: 'p',
    })
    expect(result.text).toContain('## EN·安装')
    expect(result.text).toContain('`pnpm install`')
    expect(validateDocument(result.content!, { requireEnvelope: true }).ok).toBe(
      true,
    )
  })

  it('keeps the original text of a segment the model left out', async () => {
    const { strategy } = setup(['。'])
    const result = await translate(strategy)
    const leaves = JSON.parse(result.content!).document.children[1].children
    expect(leaves[4].text).toBe('。')
  })

  it('restamps a source envelope whose fingerprint drifted', async () => {
    const { strategy } = setup()
    const stale = JSON.parse(source)
    const fingerprint = stale.schema.fingerprint
    stale.schema.fingerprint = 'fnv1a64:0000000000000000'
    const result = await translate(strategy, {
      ...article,
      content: JSON.stringify(stale),
    })
    expect(JSON.parse(result.content!).schema.fingerprint).toBe(fingerprint)
  })

  it('translates only metadata when the body has no text', async () => {
    const { strategy, calls } = setup()
    const empty = JSON.stringify(
      createEnvelope({ children: [{ type: 'paragraph', children: [{ text: '' }] }] }),
    )
    const result = await translate(strategy, { ...article, content: empty })
    expect(calls).toHaveLength(1)
    expect(Object.keys(calls[0])).toEqual([
      '__title__',
      '__subtitle__',
      '__summary__',
      '__tags__',
    ])
    expect(result.title).toBe('EN·入门')
  })

  it('handles Phase B nodes: skips kbd/linkCard/footnoteReference and translates details, tabs, rich callout, footnotes, and styled text', async () => {
    const phaseBSource = JSON.stringify(
      createEnvelope({
        children: [
          {
            type: 'paragraph',
            textAlign: 'center',
            children: [
              { text: '彩色文本', color: '#e0a6e8' },
              { text: '2', script: 'sup' },
              { text: '⌘K', kbd: true },
              { type: 'footnoteReference', ref: '1', children: [{ text: '' }] },
            ],
          },
          {
            type: 'callout',
            variant: 'note',
            icon: 'ℹ️',
            children: [
              { type: 'paragraph', children: [{ text: '提示段落' }] },
              { type: 'codeBlock', language: 'ts', children: [{ text: 'const keep = 1' }] },
            ],
          },
          {
            type: 'details',
            children: [
              { type: 'summary', children: [{ text: '折叠标题' }] },
              { type: 'paragraph', children: [{ text: '折叠正文' }] },
            ],
          },
          {
            type: 'tabs',
            children: [
              {
                type: 'tabItem',
                label: 'Tab A',
                children: [{ type: 'paragraph', children: [{ text: '标签内容' }] }],
              },
            ],
          },
          {
            type: 'linkCard',
            url: 'https://example.com',
            title: 'Untouched Card',
            children: [{ text: '' }],
          },
          {
            type: 'footnoteDefinition',
            ref: '1',
            children: [{ type: 'paragraph', children: [{ text: '脚注内容' }] }],
          },
        ],
      } as any),
    )

    const { strategy, calls } = setup()
    const result = await translate(strategy, { ...article, content: phaseBSource })
    const sent = Object.values(calls[0])
    expect(sent).toContain('彩色文本')
    expect(sent).toContain('提示段落')
    expect(sent).toContain('折叠标题')
    expect(sent).toContain('折叠正文')
    expect(sent).toContain('标签内容')
    expect(sent).toContain('脚注内容')
    expect(sent).not.toContain('⌘K')
    expect(sent).not.toContain('const keep = 1')
    expect(sent).not.toContain('Untouched Card')

    const doc = JSON.parse(result.content!).document
    expect(doc.children[0].children[0]).toEqual({ text: 'EN·彩色文本', color: '#e0a6e8' })
    expect(doc.children[0].children[2]).toEqual({ text: '⌘K', kbd: true })
    expect(doc.children[1].children[1].children[0].text).toBe('const keep = 1')
    expect(doc.children[2].children[0].children[0].text).toBe('EN·折叠标题')
    expect(doc.children[3].children[0].children[0].children[0].text).toBe('EN·标签内容')
    expect(doc.children[4].title).toBe('Untouched Card')
    expect(doc.children[5].children[0].children[0].text).toBe('EN·脚注内容')
    expect(validateDocument(result.content!, { requireEnvelope: true }).ok).toBe(true)
  })

  it('handles Plate 54 & custom nodes: translates columns, spoiler, and ruby while skipping diagrams, media, embeds, and void tokens', async () => {
    const phaseCSource = JSON.stringify(
      createEnvelope({
        children: [
          { type: 'toc', children: [{ text: '' }] },
          {
            type: 'paragraph',
            children: [
              { text: '剧透文字', spoiler: true },
              { text: '和' },
              { type: 'ruby', ruby: 'にほんご', children: [{ text: '日本語' }] },
              { type: 'tag', value: 'KeepTag', children: [{ text: '' }] },
              { type: 'mention', ref: 'github:sin6626', label: 'sin6626', children: [{ text: '' }] },
              { type: 'date', value: '2026-11-29', children: [{ text: '' }] },
              { type: 'comment', content: '作者私密笔记', children: [{ text: '' }] },
            ],
          },
          {
            type: 'columnGroup',
            children: [
              { type: 'column', width: '50%', children: [{ type: 'paragraph', children: [{ text: '左栏正文' }] }] },
              { type: 'column', width: '50%', children: [{ type: 'paragraph', children: [{ text: '右栏正文' }] }] },
            ],
          },
          {
            type: 'gallery',
            layout: 'grid',
            columns: 2,
            items: [{ url: 'https://img.example/g1.webp', alt: 'G1' }],
            children: [{ text: '' }],
          },
          { type: 'codeBlock', language: 'mermaid', children: [{ text: 'graph LR\n  A --> B' }] },
          { type: 'excalidraw', data: { elements: [], state: {} }, children: [{ text: '' }] },
          { type: 'video', url: 'https://media.example/v.mp4', provider: 'file', children: [{ text: '' }] },
          { type: 'audio', url: 'https://media.example/a.mp3', children: [{ text: '' }] },
          { type: 'mediaEmbed', url: 'https://x.com/i/status/123456', provider: 'twitter', children: [{ text: '' }] },
        ],
      } as any),
    )

    const { strategy, calls } = setup()
    const result = await translate(strategy, { ...article, content: phaseCSource })
    const sent = Object.values(calls[0])
    expect(sent).toContain('剧透文字')
    expect(sent).toContain('日本語')
    expect(sent).toContain('左栏正文')
    expect(sent).toContain('右栏正文')
    expect(sent).not.toContain('KeepTag')
    expect(sent).not.toContain('sin6626')
    expect(sent).not.toContain('作者私密笔记')
    expect(sent).not.toContain('graph LR\n  A --> B')

    const doc = JSON.parse(result.content!).document
    expect(doc.children[1].children[0]).toEqual({ text: 'EN·剧透文字', spoiler: true })
    expect(doc.children[1].children[2]).toEqual({
      type: 'ruby',
      ruby: 'にほんご',
      children: [{ text: 'EN·日本語' }],
    })
    expect(doc.children[1].children[6].content).toBe('作者私密笔记')
    expect(doc.children[2].children[0].children[0].children[0].text).toBe('EN·左栏正文')
    expect(doc.children[2].children[1].children[0].children[0].text).toBe('EN·右栏正文')
    expect(doc.children[4].language).toBe('mermaid')
    expect(doc.children[4].children[0].text).toBe('graph LR\n  A --> B')
    expect(validateDocument(result.content!, { requireEnvelope: true }).ok).toBe(true)
  })
})
