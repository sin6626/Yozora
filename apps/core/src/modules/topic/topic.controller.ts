import { Body, Delete, Get, HttpCode, Param, Patch, Put } from '@nestjs/common'
import slugify from 'slugify'

import { Auth } from '~/common/decorators/auth.decorator'
import { TranslateFields } from '~/common/decorators/translate-fields.decorator'
import { CannotFindException } from '~/common/exceptions/cant-find.exception'
import { ArticleTypeEnum } from '~/constants/article.constant'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { MongoIdDto } from '~/shared/dto/id.dto'
import { BaseCrudFactory } from '~/transformers/crud-factor.transformer'
import { InjectModel } from '~/transformers/model.transformer'

import { SlugTrackerService } from '../slug-tracker/slug-tracker.service'
import { TopicModel } from './topic.model'
import { TopicSlugParamsDto } from './topic.schema'

const topicTranslateFields = [
  { path: 'name', keyPath: 'topic.name' as const, idField: '_id' as const },
  {
    path: 'introduce',
    keyPath: 'topic.introduce' as const,
    idField: '_id' as const,
  },
]

const topicTranslateListFields = [
  { path: '[].name', keyPath: 'topic.name' as const, idField: '_id' as const },
  {
    path: '[].introduce',
    keyPath: 'topic.introduce' as const,
    idField: '_id' as const,
  },
]

export class TopicBaseController extends BaseCrudFactory({
  model: TopicModel,
}) {
  constructor(
    @InjectModel(TopicModel) _model: MongooseModel<TopicModel>,
    eventManager: EventManagerService,
    private readonly slugTrackerService: SlugTrackerService,
  ) {
    super(_model, eventManager)
  }

  private async trackSlugChange(id: string, nextSlug?: string) {
    if (!nextSlug) return
    const oldTopic = await this.model.findById(id).select('slug').lean()
    if (!oldTopic?.slug || oldTopic.slug === nextSlug) return
    await this.slugTrackerService.createTracker(
      oldTopic.slug,
      ArticleTypeEnum.Topic,
      id,
    )
  }

  @Get('/all')
  @TranslateFields(...topicTranslateListFields)
  async getAll() {
    return await this.model.find({}).sort({ created: -1 }).lean()
  }

  @Get('/slug/:slug')
  @TranslateFields(...topicTranslateFields)
  async getTopicByTopic(@Param() { slug: rawSlug }: TopicSlugParamsDto) {
    const normalizedSlug = slugify(rawSlug)
    const direct =
      (await this.model.findOne({ slug: rawSlug }).lean()) ||
      (normalizedSlug !== rawSlug
        ? await this.model.findOne({ slug: normalizedSlug }).lean()
        : null)
    if (direct) {
      return direct
    }

    const tracked =
      (await this.slugTrackerService.findTrackerBySlug(
        rawSlug,
        ArticleTypeEnum.Topic,
      )) ||
      (normalizedSlug !== rawSlug
        ? await this.slugTrackerService.findTrackerBySlug(
            normalizedSlug,
            ArticleTypeEnum.Topic,
          )
        : null)

    if (tracked) {
      const target = await this.model.findById(tracked.targetId).lean()
      if (target) {
        return target
      }
    }

    throw new CannotFindException()
  }

  @Put('/:id')
  @Auth()
  async update(@Body() body: Partial<TopicModel>, @Param() param: MongoIdDto) {
    if (typeof body?.slug === 'string') {
      await this.trackSlugChange(param.id, body.slug)
    }
    return await super.update(body, param)
  }

  @Patch('/:id')
  @Auth()
  @HttpCode(204)
  async patch(@Body() body: Partial<TopicModel>, @Param() param: MongoIdDto) {
    await this.update(body, param)
    return
  }

  @Delete('/:id')
  @Auth()
  @HttpCode(204)
  async delete(@Param() param: MongoIdDto) {
    await super.delete(param)
    await this.slugTrackerService.deleteAllTracker(param.id)
    return
  }

  @Get('/:id')
  @TranslateFields(...topicTranslateFields)
  async get(@Param() param: MongoIdDto) {
    return await this.model.findById(param.id).lean()
  }
}
