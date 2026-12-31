import {
  Body,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common'
import { isValidObjectId } from 'mongoose'

import { ApiController } from '~/common/decorators/api-controller.decorator'
import { Auth } from '~/common/decorators/auth.decorator'
import { HTTPDecorators } from '~/common/decorators/http.decorator'
import { IsAuthenticated } from '~/common/decorators/role.decorator'
import { Lang } from '~/common/decorators/lang.decorator'
import { TranslateFields } from '~/common/decorators/translate-fields.decorator'
import { BizException } from '~/common/exceptions/biz.exception'
import { CannotFindException } from '~/common/exceptions/cant-find.exception'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { POST_SERVICE_TOKEN } from '~/constants/injection.constant'
import { TranslationService } from '~/processors/helper/helper.translation.service'
import { MongoIdDto } from '~/shared/dto/id.dto'
import { sanitizePlateDocForGuest } from '~/utils/plate-content.util'

import type { PostService } from '../post/post.service'
import { CategoryType } from './category.model'
import {
  CategoryDto,
  MultiCategoriesQueryDto,
  MultiQueryTagAndCategoryDto,
  PartialCategoryDto,
  SlugOrIdDto,
  TagByNameQueryDto,
} from './category.schema'
import { CategoryService } from './category.service'

@ApiController({ path: 'categories' })
export class CategoryController {
  constructor(
    private readonly categoryService: CategoryService,
    @Inject(POST_SERVICE_TOKEN)
    private readonly postService: PostService,
    private readonly translationService: TranslationService,
  ) {}

  @Get('/')
  @TranslateFields({
    path: '[].name',
    keyPath: 'category.name',
    idField: '_id',
  })
  async getCategories(
    @Query() query: MultiCategoriesQueryDto,
    @IsAuthenticated() isAuthenticated: boolean,
    @Lang() lang?: string,
  ) {
    // SinPersonalSpace: 访客只能看到/统计已发布文章，后台登录后不受影响。
    const visible = isAuthenticated ? {} : { isPublished: true }
    const { ids, joint, type = CategoryType.Category } = query // categories is category's mongo id
    if (ids) {
      const ignoreKeys = '-text -summary -isPublished -images -commentsIndex'
      const map: Record<string, any> = {}

      await Promise.all(
        ids.map(async (id) => {
          let posts: any[] = await this.postService.model
            .find({ categoryId: id, ...visible }, ignoreKeys)
            .sort({ created: -1 })
            .lean()

          if (lang && posts.length) {
            posts = await this.translatePostTitles(posts, lang)
          }
          if (!isAuthenticated && posts.length) {
            posts = posts.map((post) =>
              sanitizePlateDocForGuest(post, isAuthenticated),
            )
          }

          if (joint) {
            map[id] = posts
          } else {
            const category = await this.categoryService.findCategoryById(id)
            map[id] = { ...category, children: posts }
          }
        }),
      )

      return { entries: map }
    }
    return type === CategoryType.Category
      ? await this.categoryService.findAllCategory(visible)
      : await this.categoryService.getPostTagsSum(visible)
  }

  @Get('/tags/by-name')
  async getTagByName(
    @Query() { name }: TagByNameQueryDto,
    @IsAuthenticated() isAuthenticated: boolean,
    @Lang() lang?: string,
  ) {
    return this.findTagArticles(name, isAuthenticated, lang)
  }

  @Get('/:query')
  @TranslateFields({
    path: 'data.name',
    keyPath: 'category.name',
    idField: '_id',
  })
  async getCategoryById(
    @Param() { query }: SlugOrIdDto,
    @Query() { tag }: MultiQueryTagAndCategoryDto,
    @IsAuthenticated() isAuthenticated: boolean,
    @Lang() lang?: string,
  ) {
    const visible = isAuthenticated ? {} : { isPublished: true }
    if (!query) {
      throw new BizException(ErrorCodeEnum.InvalidParameter)
    }
    if (tag === true) {
      return this.findTagArticles(query, isAuthenticated, lang)
    }

    const isId = isValidObjectId(query)
    const res = isId
      ? await this.categoryService.model
          .findById(query)
          .sort({ created: -1 })
          .lean()
      : await this.categoryService.findBySlugOrTracked(query)

    if (!res) {
      throw new CannotFindException()
    }

    let children: any[] =
      (await this.categoryService.findCategoryPost(res._id.toHexString(), {
        ...visible,
        $and: [tag ? { tags: tag } : {}],
      })) || []

    if (lang && children.length) {
      children = await this.translatePostTitles(children, lang)
    }
    if (!isAuthenticated && children.length) {
      children = children.map((post) =>
        sanitizePlateDocForGuest(post, isAuthenticated),
      )
    }

    return { data: { ...res, children } }
  }

  private async findTagArticles(
    tagName: string,
    isAuthenticated: boolean,
    lang?: string,
  ) {
    const visible = isAuthenticated ? {} : { isPublished: true }
    let data = await this.categoryService.findArticleWithTag(tagName, visible)
    if (lang && data?.length) {
      data = await this.translatePostTitles(data, lang)
    }
    if (!isAuthenticated && data?.length) {
      data = data.map((post) =>
        sanitizePlateDocForGuest(post, isAuthenticated),
      )
    }
    return { tag: tagName, data }
  }

  private translatePostTitles(posts: any[], lang: string) {
    return this.translationService.translateList({
      items: posts,
      targetLang: lang,
      translationFields: ['title', 'translationMeta'] as const,
      getInput: (item: any) => ({
        id: item._id?.toString?.() ?? item.id ?? '',
        title: item.title ?? '',
        created: item.created,
        modified: item.modified,
      }),
      applyResult: (item: any, translation) => {
        if (!translation?.isTranslated) return item
        const plain =
          typeof item.toObject === 'function' ? item.toObject() : item
        return {
          ...plain,
          title: translation.title,
          isTranslated: true,
          translationMeta: translation.translationMeta,
        }
      },
    })
  }

  @Post('/')
  @Auth()
  @HTTPDecorators.Idempotence()
  async create(@Body() body: CategoryDto) {
    const { name, slug } = body
    return this.categoryService.create(name, slug!)
  }

  @Put('/:id')
  @Auth()
  async modify(@Param() params: MongoIdDto, @Body() body: CategoryDto) {
    const { type, slug, name } = body
    const { id } = params
    await this.categoryService.update(id, {
      slug,
      type,
      name,
    })
    return await this.categoryService.model.findById(id)
  }

  @Patch('/:id')
  @HttpCode(204)
  @Auth()
  async patch(@Param() params: MongoIdDto, @Body() body: PartialCategoryDto) {
    const { id } = params
    await this.categoryService.update(id, body)
    return
  }

  @Delete('/:id')
  @Auth()
  async deleteCategory(@Param() params: MongoIdDto) {
    const { id } = params

    return await this.categoryService.deleteById(id)
  }
}
