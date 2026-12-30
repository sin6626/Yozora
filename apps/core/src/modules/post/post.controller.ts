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
import type { PipelineStage } from 'mongoose'

import { ApiController } from '~/common/decorators/api-controller.decorator'
import { Auth } from '~/common/decorators/auth.decorator'
import { HTTPDecorators, Paginator } from '~/common/decorators/http.decorator'
import type { IpRecord } from '~/common/decorators/ip.decorator'
import { IpLocation } from '~/common/decorators/ip.decorator'
import { Lang } from '~/common/decorators/lang.decorator'
import { IsAuthenticated } from '~/common/decorators/role.decorator'
import { TranslateFields } from '~/common/decorators/translate-fields.decorator'
import { CannotFindException } from '~/common/exceptions/cant-find.exception'
import { CountingService } from '~/processors/helper/helper.counting.service'
import {
  type ArticleTranslationInput,
  TranslationService,
} from '~/processors/helper/helper.translation.service'
import { MongoIdDto } from '~/shared/dto/id.dto'
import { addYearCondition } from '~/transformers/db-query.transformer'
import { applyContentPreference } from '~/utils/content.util'
import {
  augmentSelectForGuestSanitization,
  sanitizePlateDocForGuest,
  sanitizePlatePublicText,
  stripAddedGuestSelectFields,
  stripAuthorNotesFromPlateContent,
  stripLegacyPlateTagsFromText,
} from '~/utils/plate-content.util'
import { buildPostPublicPath } from '~/utils/url-slug.util'

import type { CategoryModel } from '../category/category.model'
import { PostModel, relatedPostsPopulate } from './post.model'
import {
  CategoryAndSlugDto,
  PartialPostDto,
  PostDetailQueryDto,
  PostDto,
  PostPagerDto,
  SetPostPublishStatusDto,
} from './post.schema'
import { PostService } from './post.service'

@ApiController('posts')
export class PostController {
  constructor(
    private readonly postService: PostService,
    private readonly countingService: CountingService,
    private readonly translationService: TranslationService,
  ) {}

  @Get('/')
  @Paginator
  @TranslateFields({
    path: 'docs[].category.name',
    keyPath: 'category.name',
    idField: '_id',
  })
  async getPaginate(
    @Query() query: PostPagerDto,
    @IsAuthenticated() isAuthenticated: boolean,
    @Lang() lang?: string,
  ) {
    const {
      size,
      select,
      page,
      year,
      sortBy,
      sortOrder,
      truncate,
      categoryIds,
    } = query
    const { select: effectiveSelect, addedFields } =
      augmentSelectForGuestSanitization(select, isAuthenticated)

    return this.postService.model
      .aggregatePaginate(
        this.postService.model.aggregate(
          [
            {
              $match: {
                ...addYearCondition(year),
                // 非认证用户只能看到已发布的文章
                ...(isAuthenticated ? {} : { isPublished: true }),
                // 分类筛选
                ...(categoryIds?.length
                  ? {
                      categoryId: {
                        $in: categoryIds.map(
                          (id) =>
                            new this.postService.model.base.Types.ObjectId(id),
                        ),
                      },
                    }
                  : {}),
              },
            },
            // @see https://stackoverflow.com/questions/54810712/mongodb-sort-by-field-a-if-field-b-null-otherwise-sort-by-field-c
            {
              $addFields: {
                sortField: {
                  // create a new field called "sortField"
                  $cond: {
                    // and assign a value that depends on
                    if: { $ne: ['$pin', null] }, // whether "b" is not null
                    then: '$pinOrder', // in which case our field shall hold the value of "a"
                    else: '$$REMOVE',
                  },
                },
              },
            },
            {
              $sort: sortBy
                ? {
                    [sortBy]: sortOrder as any,
                  }
                : {
                    sortField: -1, // sort by our computed field
                    pin: -1,
                    created: -1, // and then by the "created" field
                  },
            },
            {
              $project: {
                sortField: 0, // remove "sort" field if needed
              },
            },
            effectiveSelect && {
              $project: {
                ...effectiveSelect
                  .split(' ')
                  .map((s) => s.trim())
                  .filter(Boolean)
                  .reduce(
                    (acc, field) => {
                      acc[field] = 1
                      return acc
                    },
                    {} as Record<string, 1>,
                  ),
              },
            },
            {
              $lookup: {
                from: 'categories',
                localField: 'categoryId',
                foreignField: '_id',
                as: 'category',
              },
            },
            {
              $unwind: {
                path: '$category',
                preserveNullAndEmptyArrays: true,
              },
            },
          ].filter(Boolean) as PipelineStage[],
        ),
        {
          limit: size,
          page,
        },
      )
      .then(async (res) => {
        const translationInputs: ArticleTranslationInput[] = []
        for (const doc of res.docs) {
          if (doc.meta && typeof doc.meta === 'string') {
            doc.meta = JSON.safeParse(doc.meta as string) || doc.meta
          }

          if (lang && typeof doc.text === 'string') {
            translationInputs.push({
              id: doc._id?.toString?.() ?? doc.id ?? String(doc._id),
              title: doc.title,
              text: doc.text,
              summary: doc.summary,
              tags: doc.tags,
              meta: doc.meta,
              contentFormat: doc.contentFormat,
              content: doc.content,
              modified: doc.modified,
              created: doc.created,
            })
          }
        }

        const finalizeOriginalText = (doc: (typeof res.docs)[number]) => {
          const safeText =
            !isAuthenticated && typeof doc.text === 'string'
              ? (sanitizePlatePublicText(
                  doc.text,
                  doc.content,
                  doc.contentFormat,
                ) ?? doc.text)
              : doc.text
          doc.text =
            truncate && typeof safeText === 'string'
              ? safeText.slice(0, truncate)
              : safeText
          return doc
        }

        if (lang && translationInputs.length) {
          const translationResults =
            await this.translationService.translateArticleList({
              articles: translationInputs,
              targetLang: lang,
            })

          res.docs = res.docs.map((doc) => {
            const docId = doc._id?.toString?.() ?? doc.id ?? String(doc._id)
            const translation = translationResults.get(docId)
            if (!translation?.isTranslated) {
              return finalizeOriginalText(doc)
            }

            const translatedFormat =
              translation.contentFormat ?? doc.contentFormat
            let translatedText = translation.text
            if (!isAuthenticated && typeof translatedText === 'string') {
              translatedText =
                typeof translation.content === 'string'
                  ? (sanitizePlatePublicText(
                      translatedText,
                      translation.content,
                      translatedFormat,
                    ) ?? '')
                  : stripLegacyPlateTagsFromText(translatedText)
            }
            if (truncate && typeof translatedText === 'string') {
              translatedText = translatedText.slice(0, truncate)
            }

            return {
              ...doc,
              title: translation.title,
              text: translatedText,
              summary: translation.summary,
              tags: translation.tags,
              ...(translation.content && {
                content: translation.content,
                contentFormat: translatedFormat,
              }),
              isTranslated: translation.isTranslated,
              translationMeta: translation.translationMeta,
            }
          })
        } else {
          for (const doc of res.docs) {
            finalizeOriginalText(doc)
          }
        }

        if (!isAuthenticated && res.docs.length) {
          const stripContent = !addedFields.includes('content')
          res.docs = res.docs.map((doc) => {
            let nextDoc = doc
            if (stripContent && typeof doc.content === 'string') {
              const safeContent = stripAuthorNotesFromPlateContent(
                doc.content,
                doc.contentFormat,
              )
              if (safeContent !== doc.content) {
                const plain =
                  typeof (doc as { toObject?: () => Record<string, unknown> })
                    .toObject === 'function'
                    ? (
                        doc as { toObject: () => Record<string, unknown> }
                      ).toObject()
                    : { ...doc }
                if (safeContent === undefined) delete plain.content
                else plain.content = safeContent
                nextDoc = plain as typeof doc
              }
            }
            return stripAddedGuestSelectFields(nextDoc, addedFields)
          })
        }

        return res
      })
  }

  @Get('/get-url/:slug')
  async getBySlug(
    @Param('slug') slug: string,
    @IsAuthenticated() isAuthenticated: boolean,
  ) {
    if (typeof slug !== 'string') {
      throw new CannotFindException()
    }
    const condition = isAuthenticated ? { slug } : { slug, isPublished: true }
    const doc = await this.postService.model
      .findOne(condition)
      .populate('category')
    if (!doc || !doc.category) {
      throw new CannotFindException()
    }

    return {
      path: buildPostPublicPath((doc.category as CategoryModel).slug, doc.slug),
    }
  }

  @Get('/:id')
  @TranslateFields({
    path: 'category.name',
    keyPath: 'category.name',
    idField: '_id',
  })
  async getById(
    @Param() params: MongoIdDto,
    @IsAuthenticated() isAuthenticated: boolean,
  ) {
    const { id } = params
    const doc = await this.postService.model
      .findById(id)
      .populate('category')
      .populate(relatedPostsPopulate(isAuthenticated))
    if (!doc) {
      throw new CannotFindException()
    }

    // 非认证用户只能查看已发布的文章
    if (!isAuthenticated && !doc.isPublished) {
      throw new CannotFindException()
    }

    return sanitizePlateDocForGuest(doc, isAuthenticated)
  }

  @Get('/latest')
  @TranslateFields({
    path: 'category.name',
    keyPath: 'category.name',
    idField: '_id',
  })
  async getLatest(
    @IpLocation() ip: IpRecord,
    @IsAuthenticated() isAuthenticated: boolean,
    @Lang() lang?: string,
  ) {
    const query: any = {}

    // 非认证用户只能看到已发布的文章
    if (!isAuthenticated) {
      query.isPublished = true
    }

    const last = await this.postService.model
      .findOne(query)
      .sort({ created: -1 })
      .lean({ getters: true, autopopulate: true })
    if (!last) {
      throw new CannotFindException()
    }
    return this.getByCateAndSlug(
      {
        category: (last.category as CategoryModel).slug,
        slug: last.slug,
      },
      {} as any,
      ip,
      isAuthenticated,
      lang,
    )
  }

  @Get('/:category/:slug')
  @TranslateFields({
    path: 'category.name',
    keyPath: 'category.name',
    idField: '_id',
  })
  async getByCateAndSlug(
    @Param() params: CategoryAndSlugDto,
    @Query() query: PostDetailQueryDto,
    @IpLocation() { ip }: IpRecord,
    @IsAuthenticated() isAuthenticated?: boolean,
    @Lang() lang?: string,
  ) {
    const { category, slug } = params
    const postDocument = await this.postService.getPostBySlug(
      category,
      slug,
      isAuthenticated,
    )
    if (!postDocument) {
      throw new CannotFindException()
    }

    // 非认证用户只能查看已发布的文章
    if (!isAuthenticated && !postDocument.isPublished) {
      throw new CannotFindException()
    }

    const liked = await this.countingService.getThisRecordIsLiked(
      postDocument.id,
      ip,
    )

    const baseData = postDocument.toObject()
    const translationResult = await this.translationService.translateArticle({
      articleId: postDocument.id,
      targetLang: lang,
      allowHidden: Boolean(isAuthenticated),
      originalData: {
        title: baseData.title,
        text: baseData.text,
        summary: baseData.summary,
        tags: baseData.tags,
      },
    })

    return applyContentPreference(
      sanitizePlateDocForGuest(
        {
          ...baseData,
          title: translationResult.title,
          text: translationResult.text,
          summary: translationResult.summary,
          tags: translationResult.tags,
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
      ),
      query.prefer,
    )
  }

  @Post('/')
  @Auth()
  @HTTPDecorators.Idempotence()
  async create(@Body() body: PostDto) {
    return await this.postService.create({
      ...(body as unknown as PostModel),
      modified: null,
      slug: body.slug,
      related: body.relatedId as any,
    })
  }

  @Put('/:id')
  @Auth()
  async update(@Param() params: MongoIdDto, @Body() body: PostDto) {
    return await this.postService.updateById(
      params.id,
      body as unknown as PostModel,
    )
  }

  @Patch('/:id')
  @Auth()
  async patch(@Param() params: MongoIdDto, @Body() body: PartialPostDto) {
    await this.postService.updateById(
      params.id,
      body as unknown as Partial<PostModel>,
    )
    return
  }

  @Delete('/:id')
  @Auth()
  async deletePost(@Param() params: MongoIdDto) {
    const { id } = params
    await this.postService.deletePost(id)

    return
  }

  @Patch('/:id/publish')
  @Auth()
  async setPublishStatus(
    @Param() params: MongoIdDto,
    @Body() body: SetPostPublishStatusDto,
  ) {
    await this.postService.updateById(params.id, {
      isPublished: body.isPublished,
    })
    return { success: true }
  }
}
