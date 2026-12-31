import { Injectable } from '@nestjs/common'
import { Types } from 'mongoose'
import { BusinessEvents, EventScope } from '~/constants/business-event.constant'
import { FileReferenceType } from '~/modules/file/file-reference.model'
import { FileReferenceService } from '~/modules/file/file-reference.service'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { InjectModel } from '~/transformers/model.transformer'
import { scheduleManager } from '~/utils/schedule.util'
import { MurmurModel } from './murmur.model'

@Injectable()
export class MurmurService {
  constructor(
    @InjectModel(MurmurModel)
    private readonly murmurModel: MongooseModel<MurmurModel>,
    private readonly eventManager: EventManagerService,
    private readonly fileReferenceService: FileReferenceService,
  ) {}

  public get model() {
    return this.murmurModel
  }

  async getPaginated(
    page: number,
    size: number,
    cursor?: { beforeCreated?: Date; beforeId?: string },
  ) {
    if (cursor?.beforeCreated && cursor?.beforeId && Types.ObjectId.isValid(cursor.beforeId)) {
      const beforeOid = new Types.ObjectId(cursor.beforeId)
      const filter = {
        $or: [
          { created: { $lt: cursor.beforeCreated } },
          { created: cursor.beforeCreated, _id: { $lt: beforeOid } },
        ],
      }
      const [rows, total] = await Promise.all([
        this.murmurModel
          .find(filter)
          .sort({ created: -1, _id: -1 })
          .limit(size + 1)
          .lean(),
        this.murmurModel.countDocuments({}),
      ])
      const hasNextPage = rows.length > size
      const docs = hasNextPage ? rows.slice(0, size) : rows
      return {
        docs,
        totalDocs: total,
        limit: size,
        page: 1,
        totalPages: Math.max(1, Math.ceil(total / size)),
        hasPrevPage: true,
        hasNextPage,
        prevPage: null,
        nextPage: hasNextPage ? 2 : null,
        pagingCounter: 1,
      }
    }
    return this.murmurModel.paginate(
      {},
      { page, limit: size, sort: { created: -1, _id: -1 }, lean: true },
    )
  }

  getOne(id: string) {
    return this.murmurModel.findById(id).lean()
  }

  // 正文里的图片要登记为已引用，否则 Core 每小时的清理任务会把上传超过 60 分钟、没人引用的图片删掉。
  private syncImages(doc: { id: string; content: string }) {
    return this.fileReferenceService.updateReferencesForDocument({ text: doc.content }, doc.id, FileReferenceType.Murmur)
  }

  async create({ content, created }: { content: string; created?: Date }) {
    const doc = (await this.murmurModel.create({ content, ...(created ? { created } : {}) })).toObject()
    await this.syncImages(doc)
    scheduleManager.schedule(() =>
      this.eventManager.emit(BusinessEvents.MURMUR_CREATE, doc, { scope: EventScope.TO_SYSTEM_VISITOR }),
    )
    return doc
  }

  async update(id: string, content: string) {
    const doc = await this.murmurModel.findByIdAndUpdate(id, { content, modified: new Date() }, { returnDocument: 'after' }).lean()
    if (!doc) return null
    await this.syncImages(doc)
    scheduleManager.schedule(() =>
      this.eventManager.emit(BusinessEvents.MURMUR_UPDATE, doc, { scope: EventScope.TO_SYSTEM_VISITOR }),
    )
    return doc
  }

  async delete(id: string) {
    const { deletedCount } = await this.murmurModel.deleteOne({ _id: id })
    if (deletedCount !== 1) return false
    await this.fileReferenceService.removeReferencesForDocument(id, FileReferenceType.Murmur)
    scheduleManager.schedule(() =>
      this.eventManager.emit(BusinessEvents.MURMUR_DELETE, { id }, { scope: EventScope.TO_SYSTEM_VISITOR }),
    )
    return true
  }
}
