import type { SearchClient, SearchResponse } from '@algolia/client-search'
import { forwardRef, Inject, Injectable, Logger } from '@nestjs/common'
import { OnEvent } from '@nestjs/event-emitter'
import { CronExpression } from '@nestjs/schedule'
import { CronDescription } from '~/common/decorators/cron-description.decorator'
import { CronOnce } from '~/common/decorators/cron-once.decorator'
import { BizException } from '~/common/exceptions/biz.exception'
import { BusinessEvents } from '~/constants/business-event.constant'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { EventBusEvents } from '~/constants/event-bus.constant'
import { POST_SERVICE_TOKEN } from '~/constants/injection.constant'
import type { SearchDto } from '~/modules/search/search.schema'
import { DatabaseService } from '~/processors/database/database.service'
import type { Pagination } from '~/shared/interface/paginator.interface'
import { ContentFormat } from '~/shared/types/content-format.type'
import {
  sanitizePlatePublicText,
  stripLegacyPlateTagsFromText,
} from '~/utils/plate-content.util'
import { algoliasearch } from 'algoliasearch'
import { omit } from 'es-toolkit/compat'
import removeMdCodeblock from 'remove-md-codeblock'
import { ConfigsService } from '../configs/configs.service'
import { NoteService } from '../note/note.service'
import { PageService } from '../page/page.service'
import type { PostService } from '../post/post.service'
import {
  DEFAULT_ALGOLIA_MAX_SIZE_IN_BYTES,
  SEARCH_TEXT_WEIGHT,
  SEARCH_TITLE_WEIGHT,
} from './search.constants'
import { buildSearchKeywordRegexes } from './search-keyword.util'

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name)
  constructor(
    @Inject(forwardRef(() => NoteService))
    private readonly noteService: NoteService,

    @Inject(POST_SERVICE_TOKEN)
    private readonly postService: PostService,

    @Inject(forwardRef(() => PageService))
    private readonly pageService: PageService,

    private readonly configs: ConfigsService,
    private readonly databaseService: DatabaseService,
  ) {}

  async searchNote(searchOption: SearchDto, showHidden: boolean) {
    const { keyword, page = 1, size = 10 } = searchOption
    const select = '_id title created modified nid slug'
    const keywordArr = this.buildSearchKeywordRegexes(keyword)

    const matched = await this.noteService.model
      .find({
        $or: [{ title: { $in: keywordArr } }, { text: { $in: keywordArr } }],
        // SinPersonalSpace: 原条件 password $ne null 会排除所有未设密码的手记（password 为 null），
        // 访客搜索改为与公开手记列表相同的条件。
        ...(showHidden ? {} : this.noteService.publicNoteQueryCondition),
      })
      .select(`${select} text`)

    const sorted = this.applyWeightedSort(matched, keywordArr)
    // SinPersonalSpace: 先对全部匹配候选按相关度与确定性次序排好再分页，避免不同 size 返回不一致的前缀。
    // 控制器的 @HTTPDecorators.Paginator 会再转换一次，这里返回 mongoose-paginate-v2 同构结果。
    return this.paginateSortedDocs(sorted, page, size)
  }

  async searchPost(searchOption: SearchDto, isAuthenticated = false) {
    const { keyword, page = 1, size = 10 } = searchOption
    const select = '_id title created modified categoryId slug'
    const keywordArr = this.buildSearchKeywordRegexes(keyword)
    const matched = await this.postService.model
      .find({
        $or: [{ title: { $in: keywordArr } }, { text: { $in: keywordArr } }],
        // SinPersonalSpace: 原查询未过滤草稿，访客只能搜到已发布文章，与文章列表一致。
        ...(isAuthenticated ? {} : { isPublished: true }),
      })
      .select(`${select} text`)

    const sorted = this.applyWeightedSort(matched, keywordArr)
    return this.paginateSortedDocs(sorted, page, size)
  }

  public async getAlgoliaSearchClient() {
    const { algoliaSearchOptions } = await this.configs.waitForConfigReady()
    if (!algoliaSearchOptions.enable) {
      throw new BizException(ErrorCodeEnum.AlgoliaNotEnabled)
    }
    if (
      !algoliaSearchOptions.appId ||
      !algoliaSearchOptions.apiKey ||
      !algoliaSearchOptions.indexName
    ) {
      throw new BizException(ErrorCodeEnum.AlgoliaNotConfigured)
    }
    const client = algoliasearch(
      algoliaSearchOptions.appId,
      algoliaSearchOptions.apiKey,
    )
    return { client, indexName: algoliaSearchOptions.indexName }
  }

  async searchAlgolia(searchOption: SearchDto): Promise<
    | SearchResponse<{
        id: string
        text: string
        title: string
        type: 'post' | 'note' | 'page'
      }>
    | (Pagination<any> & {
        raw: SearchResponse<{
          id: string
          text: string
          title: string
          type: 'post' | 'note' | 'page'
        }>
      })
  > {
    const { keyword, size, page } = searchOption
    const { client, indexName } = await this.getAlgoliaSearchClient()

    const search = await client.searchSingleIndex<{
      id: string
      text: string
      title: string
      type: 'post' | 'note' | 'page'
    }>({
      indexName,
      searchParams: {
        query: keyword,
        page: page - 1,
        hitsPerPage: size,
        attributesToRetrieve: ['*'],
        snippetEllipsisText: '...',
        facets: ['*'],
      },
    })
    const hydrated = await Promise.all(
      search.hits.map(async (hit) => {
        const { type, objectID } = hit
        const model = this.databaseService.getModelByRefType(type as 'post')
        if (!model) return null
        const visibilityFilter =
          type === 'post'
            ? { isPublished: true }
            : type === 'note'
              ? (this.noteService.publicNoteQueryCondition ?? {
                  isPublished: true,
                })
              : {}
        const sourceDoc = await model
          .findOne({ _id: objectID, ...visibilityFilter })
          .select(
            '_id title created modified categoryId slug nid text content contentFormat',
          )
          .lean({
            getters: true,
            autopopulate: true,
          })
        // Drop stale/deleted/unpublished/hidden Algolia hits whose backing DB record is not publicly visible.
        if (!sourceDoc) return null
        const sanitizedHit = this.sanitizeAlgoliaHit(hit, sourceDoc as any)
        const listDoc = {
          ...omit(sourceDoc as unknown as Record<string, unknown>, [
            'text',
            'content',
            'contentFormat',
          ]),
          type,
        }
        return { sanitizedHit, listDoc }
      }),
    )

    const live = hydrated.filter(
      (item): item is NonNullable<typeof item> => item !== null,
    )
    search.hits = live.map((item) => item.sanitizedHit)
    if (searchOption.rawAlgolia) {
      return search
    }
    const data = live.map((item) => item.listDoc)
    const currentZeroPage = search.page ?? Math.max(0, page - 1)
    const totalPages = search.nbPages ?? 0
    return {
      data,
      raw: search,
      pagination: {
        currentPage: page,
        total: search.nbHits ?? 0,
        hasNextPage: totalPages > 0 && currentZeroPage + 1 < totalPages,
        hasPrevPage: totalPages > 0 && currentZeroPage > 0,
        size: search.hitsPerPage ?? size,
        totalPage: totalPages,
      },
    }
  }

  /**
   * @description 每天凌晨推送一遍 Algolia Search
   */
  @CronOnce(CronExpression.EVERY_DAY_AT_MIDNIGHT, {
    name: 'pushToAlgoliaSearch',
  })
  @CronDescription('推送到 Algolia Search')
  @OnEvent(EventBusEvents.PushSearch)
  async pushAllToAlgoliaSearch() {
    const configs = await this.configs.waitForConfigReady()
    if (!configs.algoliaSearchOptions.enable || isDev) {
      return
    }
    const { client, indexName } = await this.getAlgoliaSearchClient()

    this.logger.log('--> 开始推送到 Algolia')

    const documents = await this.buildAlgoliaIndexData()
    try {
      await Promise.all([
        client.replaceAllObjects({
          indexName,
          objects: documents,
        }),
        client.setSettings({
          indexName,
          indexSettings: {
            attributesToHighlight: ['text', 'title'],
          },
        }),
      ])

      this.logger.log('--> 推送到 algoliasearch 成功')
    } catch (error) {
      this.logger.error('algolia 推送错误')
      throw error
    }
  }

  async buildAlgoliaIndexData() {
    const combineDocuments = await Promise.all([
      this.postService.model
        .find()
        .select('title text content contentFormat categoryId category slug')
        .populate('category', 'name slug')
        .lean()

        .then((list) => {
          return list.map((data) => {
            const safeText =
              sanitizePlatePublicText(
                data.text,
                data.content,
                data.contentFormat,
              ) ?? ''
            return {
              ...omit(data, ['_id', 'content', 'contentFormat']),
              objectID: data._id,
              text: removeMdCodeblock(safeText),
              type: 'post',
            }
          })
        }),
      this.pageService.model
        .find({}, 'title text content contentFormat slug subtitle')
        .lean()
        .then((list) => {
          return list.map((data) => {
            const safeText =
              sanitizePlatePublicText(
                data.text,
                data.content,
                data.contentFormat,
              ) ?? ''
            return {
              ...omit(data, ['_id', 'content', 'contentFormat']),
              objectID: data._id,
              text: safeText,
              type: 'page',
            }
          })
        }),
      this.noteService.model
        .find(
          {
            isPublished: true,
            $or: [
              { password: undefined },
              { password: null },
              { password: { $exists: false } },
            ],
          },
          'title text content contentFormat nid',
        )
        .lean()
        .then((list) => {
          return list.map((data) => {
            const id = data.nid.toString()
            const safeText =
              sanitizePlatePublicText(
                data.text,
                data.content,
                data.contentFormat,
              ) ?? ''
            return {
              ...omit(data, ['_id', 'nid', 'content', 'contentFormat']),
              objectID: data._id,
              text: safeText,
              type: 'note',
              id,
            }
          })
        }),
    ])

    const { algoliaSearchOptions } = await this.configs.waitForConfigReady()

    return combineDocuments
      .flat()
      .map((item) =>
        adjustObjectSizeEfficiently(item, algoliaSearchOptions.maxTruncateSize),
      )
  }

  @OnEvent(BusinessEvents.POST_CREATE)
  @OnEvent(BusinessEvents.POST_UPDATE)
  async onPostCreate(post: { id: string }) {
    const data = await this.postService.model.findById(post.id).lean()

    if (!data) return

    this.executeAlgoliaSearchOperationIfEnabled(
      async ({ client, indexName }) => {
        const { algoliaSearchOptions } = await this.configs.waitForConfigReady()

        this.logger.log(
          `detect post created or update, save to algolia, data id:${data.id}`,
        )
        const safeText =
          sanitizePlatePublicText(
            data.text,
            data.content,
            data.contentFormat,
          ) ?? ''
        await client.saveObject({
          indexName,
          body: adjustObjectSizeEfficiently(
            {
              ...omit(data, ['_id', 'content', 'contentFormat']),
              text: safeText,
              objectID: data.id,
              id: data.id,
              type: 'post',
            },
            algoliaSearchOptions.maxTruncateSize,
          ),
        })
        this.logger.log(`save to algolia success, id: ${data.id}`)
      },
    )
  }

  @OnEvent(BusinessEvents.NOTE_CREATE)
  @OnEvent(BusinessEvents.NOTE_UPDATE)
  async onNoteCreate(note: { id: string }) {
    const data = await this.noteService.model.findById(note.id).lean()

    if (!data) return

    this.executeAlgoliaSearchOperationIfEnabled(
      async ({ client, indexName }) => {
        this.logger.log(
          `detect post created or update, save to algolia, data id:${data.id}`,
        )
        const { algoliaSearchOptions } = await this.configs.waitForConfigReady()
        const safeText =
          sanitizePlatePublicText(
            data.text,
            data.content,
            data.contentFormat,
          ) ?? ''

        await client.saveObject({
          indexName,
          body: adjustObjectSizeEfficiently(
            {
              ...omit(data, ['_id', 'content', 'contentFormat']),
              text: safeText,
              objectID: data.id,
              id: data.id,
              type: 'note',
            },
            algoliaSearchOptions.maxTruncateSize,
          ),
        })
        this.logger.log(`save to algolia success, id: ${data.id}`)
      },
    )
  }

  @OnEvent(BusinessEvents.POST_DELETE)
  @OnEvent(BusinessEvents.NOTE_DELETE)
  async onPostDelete({ id }: { id: string }) {
    await this.executeAlgoliaSearchOperationIfEnabled(
      async ({ client, indexName }) => {
        this.logger.log(`detect data delete, save to algolia, data id: ${id}`)

        await client.deleteObject({ indexName, objectID: id })
      },
    )
  }

  private async executeAlgoliaSearchOperationIfEnabled(
    caller: (ctx: { client: SearchClient; indexName: string }) => Promise<any>,
  ) {
    const configs = await this.configs.waitForConfigReady()
    if (!configs.algoliaSearchOptions.enable || isDev) {
      return
    }
    const { client, indexName } = await this.getAlgoliaSearchClient()
    return caller({ client, indexName })
  }

  private sanitizeAlgoliaResultTree(
    node: unknown,
    safeText: string,
  ): unknown {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) {
      return node.map((item) => this.sanitizeAlgoliaResultTree(item, safeText))
    }
    const record = node as Record<string, unknown>
    const copy: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(record)) {
      if (key === 'content' || key === 'contentFormat') continue
      if (key === 'text' && value && typeof value === 'object') {
        copy[key] = {
          ...(value as Record<string, unknown>),
          value: safeText,
          matchLevel: 'none',
          matchedWords: [],
        }
        continue
      }
      if (key === 'value' && typeof value === 'string') {
        const cleaned = stripLegacyPlateTagsFromText(value)
        copy[key] = cleaned
        if (cleaned !== value && Array.isArray(record.matchedWords)) {
          copy.matchedWords = []
        }
      } else if (key === 'matchedWords' && 'matchedWords' in copy) {
        continue
      } else {
        copy[key] = this.sanitizeAlgoliaResultTree(value, safeText)
      }
    }
    return copy
  }

  private sanitizeAlgoliaHit<T extends Record<string, any>>(
    hit: T,
    sourceDoc: {
      text?: string
      content?: string
      contentFormat?: string
    },
  ): T {
    if (!hit || typeof hit !== 'object') return hit
    const copy: Record<string, any> = { ...hit }
    const rawContent =
      typeof sourceDoc.content === 'string' ? sourceDoc.content : undefined
    const rawFormat =
      typeof sourceDoc.contentFormat === 'string'
        ? sourceDoc.contentFormat
        : undefined
    const sourceText = typeof sourceDoc.text === 'string' ? sourceDoc.text : ''

    delete copy.content
    delete copy.contentFormat

    // Always project text from the live DB record so format switches or stale Algolia entries cannot leak.
    const safeText =
      sanitizePlatePublicText(sourceText, rawContent, rawFormat) ?? ''
    copy.text = safeText

    if (copy._highlightResult) {
      copy._highlightResult = this.sanitizeAlgoliaResultTree(
        copy._highlightResult,
        safeText,
      )
    }
    if (copy._snippetResult) {
      copy._snippetResult = this.sanitizeAlgoliaResultTree(
        copy._snippetResult,
        safeText,
      )
    }
    return copy as T
  }

  private buildSearchKeywordRegexes(keyword: string) {
    return buildSearchKeywordRegexes(keyword)
  }

  private paginateSortedDocs<T>(docs: T[], rawPage: number, rawSize: number) {
    const size = Math.max(1, Math.trunc(rawSize || 10))
    const page = Math.max(1, Math.trunc(rawPage || 1))
    const totalDocs = docs.length
    const totalPages = totalDocs === 0 ? 0 : Math.ceil(totalDocs / size)
    const start = (page - 1) * size
    const pagedDocs = docs.slice(start, start + size)
    const hasPrevPage = totalPages > 0 && page > 1
    const hasNextPage = totalPages > 0 && page < totalPages
    return {
      docs: pagedDocs,
      totalDocs,
      limit: size,
      page,
      totalPages,
      hasPrevPage,
      hasNextPage,
      prevPage: hasPrevPage ? page - 1 : null,
      nextPage: hasNextPage ? page + 1 : null,
      pagingCounter: totalDocs === 0 ? 0 : start + 1,
    }
  }

  private applyWeightedSort<T extends Record<string, any>>(
    docs: T[],
    keywordRegexes: RegExp[],
  ) {
    const idOf = (doc: Record<string, any>) =>
      String(doc._id?.toHexString?.() ?? doc._id ?? doc.id ?? '')

    return docs
      .map((doc) =>
        typeof (doc as any).toObject === 'function'
          ? (doc as any).toObject()
          : doc,
      )
      .map((doc) => ({
        ...doc,
        __search_weight: this.calculateSearchWeight(doc, keywordRegexes),
      }))
      .sort((a, b) => {
        if (a.__search_weight !== b.__search_weight) {
          return b.__search_weight - a.__search_weight
        }
        const dateA = new Date(a.created ?? a.modified ?? 0).valueOf()
        const dateB = new Date(b.created ?? b.modified ?? 0).valueOf()
        if (dateA !== dateB) {
          return dateB - dateA
        }
        return idOf(b).localeCompare(idOf(a))
      })
      .map(({ __search_weight, text, ...rest }) => rest)
  }

  private calculateSearchWeight(
    doc: { title?: string; text?: string },
    keywordRegexes: RegExp[],
  ) {
    const title = doc.title ?? ''
    const text = doc.text ?? ''
    let score = 0
    // SinPersonalSpace: 先按命中了几个不同的词排序，同时包含全部关键词的排在前面，再比较次数权重。
    let matchedTerms = 0
    for (const keywordRegex of keywordRegexes) {
      const titleMatches = this.countKeywordMatches(title, keywordRegex)
      const textMatches = this.countKeywordMatches(text, keywordRegex)
      if (titleMatches + textMatches > 0) matchedTerms++
      score +=
        titleMatches * SEARCH_TITLE_WEIGHT + textMatches * SEARCH_TEXT_WEIGHT
    }
    return matchedTerms * 1_000_000 + score
  }

  private countKeywordMatches(text: string, keywordRegex: RegExp) {
    if (!text) return 0
    const safeRegex = new RegExp(keywordRegex.source, keywordRegex.flags)
    return text.match(safeRegex)?.length ?? 0
  }
}

function adjustObjectSizeEfficiently<T extends { text: string }>(
  originalObject: T,
  maxSizeInBytes: number = DEFAULT_ALGOLIA_MAX_SIZE_IN_BYTES,
): T {
  const objectToAdjust = structuredClone(originalObject)
  const text = objectToAdjust.text

  let low = 0
  let high = text.length
  let mid: number

  while (low <= high) {
    mid = Math.floor((low + high) / 2)
    objectToAdjust.text = text.slice(0, mid)
    const currentSize = new TextEncoder().encode(
      JSON.stringify(objectToAdjust),
    ).length

    if (currentSize > maxSizeInBytes) {
      high = mid - 1
    } else if (currentSize < maxSizeInBytes) {
      low = mid + 1
    } else {
      break
    }
  }

  while (
    new TextEncoder().encode(JSON.stringify(objectToAdjust)).length >
    maxSizeInBytes
  ) {
    objectToAdjust.text = objectToAdjust.text.slice(0, -1)
  }

  return objectToAdjust as T
}
