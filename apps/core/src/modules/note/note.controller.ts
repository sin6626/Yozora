import {
  Body,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common'
import type { QueryFilter } from 'mongoose'

import { ApiController } from '~/common/decorators/api-controller.decorator'
import { Auth } from '~/common/decorators/auth.decorator'
import { HTTPDecorators, Paginator } from '~/common/decorators/http.decorator'
import type { IpRecord } from '~/common/decorators/ip.decorator'
import { IpLocation } from '~/common/decorators/ip.decorator'
import { Lang } from '~/common/decorators/lang.decorator'
import { IsAuthenticated } from '~/common/decorators/role.decorator'
import { TranslateFields } from '~/common/decorators/translate-fields.decorator'
import { BizException } from '~/common/exceptions/biz.exception'
import { CannotFindException } from '~/common/exceptions/cant-find.exception'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { CountingService } from '~/processors/helper/helper.counting.service'
import {
  type ArticleTranslationInput,
  type TranslationMeta,
  TranslationService,
} from '~/processors/helper/helper.translation.service'
import { MongoIdDto } from '~/shared/dto/id.dto'
import { ContentFormat } from '~/shared/types/content-format.type'
import { addYearCondition } from '~/transformers/db-query.transformer'
import { applyContentPreference } from '~/utils/content.util'
import {
  augmentSelectForGuestSanitization,
  sanitizePlateDocForGuest,
  sanitizePlatePublicText,
  stripAddedGuestSelectFields,
  stripLegacyPlateTagsFromText,
} from '~/utils/plate-content.util'

import { DEFAULT_SUMMARY_LANG } from '../ai/ai.constants'
import { AiSummaryService } from '../ai/ai-summary/ai-summary.service'
import { NoteModel } from './note.model'
import {
  ListQueryDto,
  NidType,
  NoteDto,
  NotePasswordQueryDto,
  NoteQueryDto,
  NoteSlugDateParamsDto,
  NoteTopicPagerDto,
  PartialNoteDto,
  SetNotePublishStatusDto,
} from './note.schema'
import {
  listedNoteCondition,
  NoteService,
  publicNoteCondition,
} from './note.service'
import { isNoteVisibleToVisitors } from './note-visibility.util'

type NoteListItem = {
  _id?: { toString?: () => string } | string
  id?: string
  nid?: number
  title: string
  slug?: string
  created?: Date | null
  modified?: Date | null
  isPublished?: boolean
  isTranslated?: boolean
  translationMeta?: TranslationMeta
}

@ApiController({ path: 'notes' })
export class NoteController {
  constructor(
    private readonly noteService: NoteService,
    private readonly countingService: CountingService,

    private readonly translationService: TranslationService,
    private readonly aiSummaryService: AiSummaryService,
  ) {}

  private async buildPublicNoteResponse(
    current: NoteModel,
    isAuthenticated: boolean,
    query: NotePasswordQueryDto,
    ip: string,
    lang?: string,
  ) {
    const { password, single: isSingle, prefer } = query
    // 相邻手记：带密码的也连上，但只给标题等（redactLockedNotes）；定时公开的到点前不露
    const condition = isAuthenticated ? {} : listedNoteCondition()

    if (
      !isAuthenticated &&
      (!current.isPublished || this.noteService.checkNoteIsSecret(current))
    ) {
      throw new CannotFindException()
    }

    if (
      !this.noteService.checkPasswordToAccess(current, password) &&
      !isAuthenticated
    ) {
      throw new BizException(ErrorCodeEnum.NoteForbidden)
    }

    const liked = await this.countingService
      .getThisRecordIsLiked(current.id!, ip)
      .catch(() => false)

    const translationResult = await this.translationService.translateArticle({
      articleId: current.id!,
      targetLang: lang,
      allowHidden: Boolean(isAuthenticated || current.password),
      originalData: {
        title: current.title,
        text: current.text,
      },
    })

    const currentData = sanitizePlateDocForGuest(
      {
        ...current,
        title: translationResult.title,
        text: translationResult.text,
        ...(translationResult.content && {
          content: translationResult.content,
          contentFormat: translationResult.contentFormat,
        }),
        isTranslated: translationResult.isTranslated,
        translationMeta: translationResult.translationMeta,
        availableTranslations: translationResult.availableTranslations,
        liked,
      },
      isAuthenticated,
    )

    if (isSingle) {
      return applyContentPreference(currentData, prefer)
    }

    const select = '_id title nid id created modified slug'

    const prev = await this.noteService.model
      .findOne({
        ...condition,
        created: {
          $gt: current.created,
        },
      })
      .sort({ created: 1 })
      .select(select)
      .lean()
    const next = await this.noteService.model
      .findOne({
        ...condition,
        created: {
          $lt: current.created,
        },
      })
      .sort({ created: -1 })
      .select(select)
      .lean()
    if (currentData.password) {
      currentData.password = '*'
    }
    const [prevItem, nextItem] = isAuthenticated
      ? [prev, next]
      : await Promise.all([prev, next].map(async (item) => (item ? (await this.noteService.redactLockedNotes([item]))[0] : item)))
    return { data: applyContentPreference(currentData, prefer), next: nextItem, prev: prevItem }
  }

  @Get('/')
  @Paginator
  @TranslateFields(
    { path: 'docs[].mood', keyPath: 'note.mood' },
    { path: 'docs[].weather', keyPath: 'note.weather' },
    { path: 'docs[].topic.name', keyPath: 'topic.name', idField: '_id' },
    {
      path: 'docs[].topic.introduce',
      keyPath: 'topic.introduce',
      idField: '_id',
    },
  )
  async getNotes(
    @IsAuthenticated() isAuthenticated: boolean,
    @Query() query: NoteQueryDto,
    @Lang() lang?: string,
  ) {
    const { result, addedFields } = await this.findNotes(
      isAuthenticated,
      query,
      lang,
    )
    // 访客：带密码的只留标题等，放在最后做，摘要、译文都不会漏出来；同时剥离 Plate 私密注记
    if (!isAuthenticated && result.docs?.length) {
      const skipContent = addedFields.includes('content')
      result.docs = (await this.noteService.redactLockedNotes(result.docs)).map(
        (doc) =>
          stripAddedGuestSelectFields(
            sanitizePlateDocForGuest(doc, isAuthenticated, { skipContent }),
            addedFields,
          ),
      )
    } else if (
      isAuthenticated &&
      result.docs?.length &&
      typeof this.noteService.attachHasPasswordFlag === 'function'
    ) {
      result.docs = await this.noteService.attachHasPasswordFlag(result.docs)
    }
    return result
  }

  private async findNotes(isAuthenticated: boolean, query: NoteQueryDto, lang?: string) {
    const {
      size,
      select,
      page,
      sortBy,
      sortOrder,
      year,
      db_query,
      withSummary,
      excludeLocked,
    } = query
    const condition = {
      ...addYearCondition(year),
    }

    if (!isAuthenticated) {
      Object.assign(
        condition,
        excludeLocked ? publicNoteCondition() : listedNoteCondition(),
      )
    }

    // When withSummary, ensure text (and for guests, content + contentFormat) is fetched cleanly
    // without mixing positive & negative MongoDB projections; stripped back out after enrichment.
    let paginateSelect = isAuthenticated
      ? select
      : select?.replaceAll(/[+-]?(coordinates|location|password)/g, '')
    if (withSummary && paginateSelect && isAuthenticated) {
      const tokens = paginateSelect.trim().split(/\s+/).filter(Boolean)
      const isExclusion =
        tokens.length > 0 && tokens.every((token) => token.startsWith('-'))
      if (isExclusion) {
        const next = tokens.filter((token) => token !== '-text')
        paginateSelect = next.length ? next.join(' ') : undefined
      } else if (!tokens.some((token) => token.replace(/^\+/, '') === 'text')) {
        paginateSelect = `${paginateSelect} text`
      }
    }
    const { select: effectiveSelect, addedFields } =
      augmentSelectForGuestSanitization(paginateSelect, isAuthenticated, {
        forceText: Boolean(withSummary),
      })

    const result = await this.noteService.model.paginate(
      db_query ?? condition,
      {
        limit: size,
        page,
        select: effectiveSelect,
        sort: sortBy ? { [sortBy]: sortOrder || -1 } : { created: -1 },
      },
    )

    if (!result.docs.length) {
      return { result, addedFields }
    }

    if (withSummary && !lang) {
      await this.enrichDocsWithSummary(result)
      return { result, addedFields }
    }

    if (!lang) {
      return { result, addedFields }
    }

    const translationInputs: ArticleTranslationInput[] = []
    for (const doc of result.docs) {
      if (doc.meta && typeof doc.meta === 'string') {
        doc.meta = JSON.safeParse(doc.meta as string) || doc.meta
      }

      if (typeof doc.text === 'string') {
        translationInputs.push({
          id: doc._id?.toString?.() ?? doc.id ?? String(doc._id),
          title: doc.title,
          text: doc.text,
          meta: doc.meta as { lang?: string } | undefined,
          contentFormat: doc.contentFormat,
          content: doc.content,
          modified: doc.modified,
          created: doc.created,
        })
      }
    }

    if (!translationInputs.length) {
      if (withSummary) {
        await this.enrichDocsWithSummary(result, lang)
      }
      return { result, addedFields }
    }

    const translationResults =
      await this.translationService.translateArticleList({
        articles: translationInputs,
        targetLang: lang,
      })

    result.docs = result.docs.map((doc) => {
      const docId = doc._id?.toString?.() ?? doc.id ?? String(doc._id)
      const translation = translationResults.get(docId)
      if (!translation?.isTranslated) {
        return doc
      }

      doc.title = translation.title
      doc.text = translation.text
      if (translation.content) {
        doc.content = translation.content
        doc.contentFormat = doc.contentFormat ?? translation.contentFormat
      }
      ;(doc as { isTranslated?: boolean }).isTranslated =
        translation.isTranslated
      ;(doc as { translationMeta?: unknown }).translationMeta =
        translation.translationMeta
      return doc
    })

    if (withSummary) {
      await this.enrichDocsWithSummary(result, lang)
    }

    return { result, addedFields }
  }

  private async enrichDocsWithSummary(
    result: {
      docs: (NoteModel & {
        _id?: { toString: () => string }
        toObject?: () => Record<string, unknown>
      })[]
    },
    lang?: string,
  ) {
    const ids = result.docs.map((d) => d.id || d._id!.toString())
    const summaryEntries: Map<string, { summary: string; hash?: string }> =
      typeof this.aiSummaryService.batchGetSummaryEntriesByRefIds === 'function'
        ? await this.aiSummaryService.batchGetSummaryEntriesByRefIds(
            ids,
            lang || DEFAULT_SUMMARY_LANG,
          )
        : new Map(
            Array.from(
              (
                await this.aiSummaryService.batchGetSummariesByRefIds(
                  ids,
                  lang || DEFAULT_SUMMARY_LANG,
                )
              ).entries(),
            ).map(([refId, summary]) => [refId, { summary }]),
          )

    const plains = result.docs.map(
      (doc) =>
        (typeof doc.toObject === 'function' ? doc.toObject() : doc) as Record<
          string,
          unknown
        >,
    )
    const missingMetaIds = plains
      .filter(
        (plain) =>
          plain.contentFormat === undefined ||
          plain.text === undefined ||
          (plain.contentFormat === ContentFormat.Plate &&
            plain.content === undefined),
      )
      .map(
        (plain) =>
          (plain.id as string) ||
          (plain._id as { toString: () => string })?.toString(),
      )
      .filter(Boolean)

    const hydratedMeta = new Map<
      string,
      { text?: string; content?: string; contentFormat?: string }
    >()
    if (
      missingMetaIds.length &&
      typeof this.noteService.model.find === 'function'
    ) {
      const rows = await this.noteService.model
        .find({ _id: { $in: missingMetaIds } })
        .select('_id text content contentFormat')
        .lean()
      for (const row of rows as unknown as Array<Record<string, unknown>>) {
        const rowId =
          (row.id as string) ||
          (row._id as { toString: () => string })?.toString()
        if (rowId) {
          hydratedMeta.set(rowId, {
            text: row.text as string | undefined,
            content: row.content as string | undefined,
            contentFormat: row.contentFormat as string | undefined,
          })
        }
      }
    }

    const enriched = plains.map((plain) => {
      const docId =
        (plain.id as string) ||
        (plain._id as { toString: () => string })?.toString()
      const meta = hydratedMeta.get(docId)
      const sourceFormat =
        (plain.contentFormat as string | undefined) ?? meta?.contentFormat
      const sourceContent =
        (plain.content as string | undefined) ?? meta?.content
      const sourceText = (plain.text as string | undefined) ?? meta?.text
      const fallbackText =
        typeof sourceText === 'string'
          ? (sanitizePlatePublicText(
              sourceText,
              sourceContent,
              sourceFormat,
            ) ?? '')
          : ''
      const entry = summaryEntries.get(docId)
      const isPlateDoc = sourceFormat === ContentFormat.Plate
      let matchedSummary: string | undefined
      if (entry?.summary) {
        if (isPlateDoc) {
          const expectedHash =
            typeof this.aiSummaryService.computeContentHash === 'function'
              ? this.aiSummaryService.computeContentHash(fallbackText)
              : undefined
          if (expectedHash && entry.hash === expectedHash) {
            matchedSummary = stripLegacyPlateTagsFromText(entry.summary)
          }
        } else if (sourceFormat !== undefined || hydratedMeta.has(docId)) {
          matchedSummary = stripLegacyPlateTagsFromText(entry.summary)
        }
      }
      plain.summary = matchedSummary ?? fallbackText.slice(0, 150)
      delete plain.text
      delete plain.content
      return plain
    })

    ;(result as unknown as { docs: typeof enriched }).docs = enriched
  }

  @Get(':id')
  @TranslateFields(
    { path: 'mood', keyPath: 'note.mood' },
    { path: 'weather', keyPath: 'note.weather' },
  )
  async getOneNote(
    @Param() params: MongoIdDto,
    @IsAuthenticated() isAuthenticated: boolean,
  ) {
    const { id } = params

    const current = await this.noteService.model
      .findOne({
        _id: id,
      })
      .select(isAuthenticated ? '+password +location +coordinates' : '+password')
      .lean({ getters: true })
    if (!current) {
      throw new CannotFindException()
    }
    if (isAuthenticated) return current

    // 访客：未发布的当作不存在，加密和定时公开的与 /nid 一样拒绝（带密码要走 /nid），密码和位置永远不返回
    if (!current.isPublished) {
      throw new CannotFindException()
    }
    if (!isNoteVisibleToVisitors(current)) {
      throw new BizException(ErrorCodeEnum.NoteForbidden)
    }
    const { password: _password, ...visible } = current
    return sanitizePlateDocForGuest(visible, false)
  }

  @Get('/:year/:month/:day/:slug')
  @TranslateFields(
    { path: 'mood', keyPath: 'note.mood' },
    { path: 'weather', keyPath: 'note.weather' },
    { path: 'topic.name', keyPath: 'topic.name', idField: '_id' },
    { path: 'topic.introduce', keyPath: 'topic.introduce', idField: '_id' },
    { path: 'data.mood', keyPath: 'note.mood' },
    { path: 'data.weather', keyPath: 'note.weather' },
    { path: 'data.topic.name', keyPath: 'topic.name', idField: '_id' },
    {
      path: 'data.topic.introduce',
      keyPath: 'topic.introduce',
      idField: '_id',
    },
  )
  async getNoteByDateAndSlug(
    @Param() params: NoteSlugDateParamsDto,
    @IsAuthenticated() isAuthenticated: boolean,
    @Query() query: NotePasswordQueryDto,
    @IpLocation() { ip }: IpRecord,
    @Lang() lang?: string,
  ) {
    const { year, month, day, slug } = params
    const current = await this.noteService.findOneByDateAndSlug(
      year,
      month,
      day,
      slug,
      {
        includeLocation: isAuthenticated,
      },
    )

    if (!current || (!isAuthenticated && !current.isPublished)) {
      throw new CannotFindException()
    }

    return this.buildPublicNoteResponse(
      current as NoteModel,
      isAuthenticated,
      query,
      ip,
      lang,
    )
  }

  @Get('/list/:id')
  async getNoteList(
    @Query() query: ListQueryDto,
    @Param() params: MongoIdDto,
    @IsAuthenticated() isAuthenticated: boolean,
    @Lang() lang?: string,
  ) {
    const { size = 10 } = query
    const half = size >> 1
    const { id } = params
    const select = 'nid _id title slug created isPublished modified'
    const condition = isAuthenticated ? {} : listedNoteCondition()

    // 访客：带密码的也列出来但只给标题等（下面 redactLockedNotes）；定时公开的到点前连标题都不给
    const currentDocument = await this.noteService.model
      .findOne({ _id: id, ...condition })
      .select(select)
      .lean()

    if (!currentDocument) {
      return { data: [], size: 0 }
    }
    const prevList =
      half - 1 === 0
        ? []
        : await this.noteService.model
            .find(
              {
                created: {
                  $gt: currentDocument.created,
                },
                ...condition,
              },
              select,
            )
            .limit(half - 1)
            .sort({ created: 1 })
            .lean()
    const nextList = !half
      ? []
      : await this.noteService.model
          .find(
            {
              created: {
                $lt: currentDocument.created,
              },
              ...condition,
            },
            select,
          )
          .limit(half - 1)
          .sort({ created: -1 })
          .lean()
    let data = [...prevList, ...nextList, currentDocument] as NoteListItem[]
    data = data.sort(
      (a, b) => (b.created?.valueOf() ?? 0) - (a.created?.valueOf() ?? 0),
    )

    // 处理翻译
    data = await this.translationService.translateList({
      items: data,
      targetLang: lang,
      translationFields: ['title', 'translationMeta'] as const,
      getInput: (item) => ({
        id: item._id?.toString?.() ?? item.id ?? String(item._id),
        title: item.title,
        modified: item.modified,
        created: item.created,
      }),
      applyResult: (item, translation) => {
        if (translation?.isTranslated) {
          item.title = translation.title
          item.isTranslated = true
          item.translationMeta = translation.translationMeta
        }
        return item
      },
    })
    if (!isAuthenticated) data = await this.noteService.redactLockedNotes(data)

    return { data, size: data.length }
  }

  @Post('/')
  @HTTPDecorators.Idempotence()
  @Auth()
  async create(@Body() body: NoteDto) {
    return await this.noteService.create(body as unknown as NoteModel)
  }

  @Put('/:id')
  @Auth()
  async modify(@Body() body: NoteDto, @Param() params: MongoIdDto) {
    const updated = await this.noteService.updateById(
      params.id,
      body as unknown as NoteModel,
    )
    const note = await this.noteService.findOneByIdOrNid(params.id)
    if ((updated as any)?.draftPublishConflict && note) {
      const plain =
        typeof (note as any).toObject === 'function'
          ? (note as any).toObject()
          : note
      return { ...plain, draftPublishConflict: true }
    }
    return note
  }

  @Patch('/:id')
  @Auth()
  async patch(@Body() body: PartialNoteDto, @Param() params: MongoIdDto) {
    await this.noteService.updateById(
      params.id,
      body as unknown as Partial<NoteModel>,
    )
    return
  }

  @Delete(':id')
  @Auth()
  async deleteNote(@Param() params: MongoIdDto) {
    await this.noteService.deleteById(params.id)
  }

  @Get('/latest')
  @TranslateFields(
    { path: 'mood', keyPath: 'note.mood' },
    { path: 'weather', keyPath: 'note.weather' },
    { path: 'topic.name', keyPath: 'topic.name', idField: '_id' },
    { path: 'topic.introduce', keyPath: 'topic.introduce', idField: '_id' },
    { path: 'data.mood', keyPath: 'note.mood' },
    { path: 'data.weather', keyPath: 'note.weather' },
    { path: 'data.topic.name', keyPath: 'topic.name', idField: '_id' },
    {
      path: 'data.topic.introduce',
      keyPath: 'topic.introduce',
      idField: '_id',
    },
  )
  async getLatestOne(
    @IsAuthenticated() isAuthenticated: boolean,
    @Lang() lang?: string,
  ) {
    const result = await this.noteService.getLatestOne(
      isAuthenticated ? {} : this.noteService.publicNoteQueryCondition,
      isAuthenticated ? '+location +coordinates' : '-location -coordinates',
    )

    if (!result) return null
    const { latest, next } = result
    latest.text = this.noteService.checkNoteIsSecret(latest) ? '' : latest.text

    const translationResult = await this.translationService.translateArticle({
      articleId: latest.id!,
      targetLang: lang,
      allowHidden: Boolean(isAuthenticated),
      originalData: {
        title: latest.title,
        text: latest.text,
      },
    })

    return {
      data: sanitizePlateDocForGuest(
        {
          ...latest,
          title: translationResult.title,
          text: translationResult.text,
          ...(translationResult.content && {
            content: translationResult.content,
            contentFormat: translationResult.contentFormat,
          }),
          isTranslated: translationResult.isTranslated,
          translationMeta: translationResult.translationMeta,
          availableTranslations: translationResult.availableTranslations,
        },
        isAuthenticated,
      ),
      next,
    }
  }

  // C 端入口
  @Get('/nid/:nid')
  @TranslateFields(
    { path: 'mood', keyPath: 'note.mood' },
    { path: 'weather', keyPath: 'note.weather' },
    { path: 'topic.name', keyPath: 'topic.name', idField: '_id' },
    { path: 'topic.introduce', keyPath: 'topic.introduce', idField: '_id' },
    { path: 'data.mood', keyPath: 'note.mood' },
    { path: 'data.weather', keyPath: 'note.weather' },
    { path: 'data.topic.name', keyPath: 'topic.name', idField: '_id' },
    {
      path: 'data.topic.introduce',
      keyPath: 'topic.introduce',
      idField: '_id',
    },
  )
  async getNoteByNid(
    @Param() params: NidType,
    @IsAuthenticated() isAuthenticated: boolean,
    @Query() query: NotePasswordQueryDto,
    @IpLocation() { ip }: IpRecord,
    @Lang() lang?: string,
  ) {
    const { nid } = params
    const condition = isAuthenticated ? {} : { isPublished: true }
    const current: NoteModel | null = await this.noteService.model
      .findOne({
        nid,
        ...condition,
      })
      .select(`+password ${isAuthenticated ? '+location +coordinates' : ''}`)
      .lean({ getters: true, autopopulate: true })
    if (!current) {
      throw new CannotFindException()
    }

    return this.buildPublicNoteResponse(
      current,
      isAuthenticated,
      query,
      ip,
      lang,
    )
  }

  @Get('/topics/:id')
  @HTTPDecorators.Paginator
  @TranslateFields(
    { path: 'docs[].mood', keyPath: 'note.mood' },
    { path: 'docs[].weather', keyPath: 'note.weather' },
  )
  async getNotesByTopic(
    @Param() params: MongoIdDto,
    @Query() query: NoteTopicPagerDto,
    @IsAuthenticated() isAuthenticated: boolean,
    @Lang() lang?: string,
  ) {
    const { id } = params
    const {
      size,
      page,
      select = '_id title nid slug id created modified text',
      sortBy,
      sortOrder,
    } = query
    const { select: effectiveSelect, addedFields } =
      augmentSelectForGuestSanitization(select, isAuthenticated)
    const condition: QueryFilter<NoteModel> = isAuthenticated
      ? {}
      : listedNoteCondition()

    const result = await this.noteService.getNotePaginationByTopicId(
      id,
      {
        page,
        limit: size,
        select: effectiveSelect,
        sort: sortBy ? { [sortBy]: sortOrder } : undefined,
      },
      { ...condition },
    )

    // 处理翻译
    const translatedDocs = await this.translationService.translateList({
      items: result.docs as unknown as NoteListItem[],
      targetLang: lang,
      translationFields: ['title', 'translationMeta'] as const,
      getInput: (item) => ({
        id: item._id?.toString?.() ?? item.id ?? String(item._id),
        title: item.title,
        modified: item.modified,
        created: item.created,
      }),
      applyResult: (item, translation) => {
        delete (item as { text?: string }).text // 始终移除 text
        if (translation?.isTranslated) {
          item.title = translation.title
          item.isTranslated = true
          item.translationMeta = translation.translationMeta
        }
        return item
      },
    })
    result.docs = translatedDocs as typeof result.docs
    // 访客：带密码的只留标题等，访客用 select 多要正文也拿不到；同时剥离 Plate 私密注记
    if (!isAuthenticated) {
      const skipContent = addedFields.includes('content')
      result.docs = (await this.noteService.redactLockedNotes(result.docs)).map(
        (doc) =>
          stripAddedGuestSelectFields(
            sanitizePlateDocForGuest(doc, isAuthenticated, { skipContent }),
            addedFields,
          ),
      )
    }

    return result
  }

  @Patch('/:id/publish')
  @Auth()
  async setPublishStatus(
    @Param() params: MongoIdDto,
    @Body() body: SetNotePublishStatusDto,
  ) {
    await this.noteService.updateById(params.id, {
      isPublished: body.isPublished,
    })
    return { success: true }
  }
}
