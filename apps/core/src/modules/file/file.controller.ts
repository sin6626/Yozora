import fs from 'node:fs/promises'
import path from 'node:path'

import {
  BadRequestException,
  Body,
  Delete,
  Get,
  Param,
  Patch,
  PayloadTooLargeException,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common'
import type { MultipartFile } from '@fastify/multipart'
import { Throttle } from '@nestjs/throttler'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { lookup } from 'mime-types'

import { ApiController } from '~/common/decorators/api-controller.decorator'
import { Auth } from '~/common/decorators/auth.decorator'
import { HTTPDecorators } from '~/common/decorators/http.decorator'
import { BizException } from '~/common/exceptions/biz.exception'
import { CannotFindException } from '~/common/exceptions/cant-find.exception'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import { STATIC_FILE_DIR } from '~/constants/path.constant'
import { ConfigsService } from '~/modules/configs/configs.service'
import { UploadService } from '~/processors/helper/helper.upload.service'
import { PagerDto } from '~/shared/dto/pager.dto'
import {
  generateFilename,
  generateFilePath,
  replaceFilenameTemplate,
} from '~/utils/filename-template.util'
import { S3Uploader } from '~/utils/s3.util'

import {
  BatchOrphanDeleteDto,
  FileQueryDto,
  FileUploadDto,
  RenameFileQueryDto,
} from './file.schema'
import { normalizeLiveMedia, sourceLimit } from './live-photo-media'
import { FileService } from './file.service'
import { FileReferenceService } from './file-reference.service'

export const IMAGE_UPLOAD_MAX_SIZE = 20 * 1024 * 1024
export const VIDEO_UPLOAD_MAX_SIZE = 80 * 1024 * 1024

interface ObjectStorageConfig {
  enable?: boolean
  endpoint?: string | null
  secretId?: string | null
  secretKey?: string | null
  bucket?: string | null
  region?: string
  customDomain?: string
  prefix?: string
}

interface ReadyObjectStorageConfig extends ObjectStorageConfig {
  enable: true
  endpoint: string
  secretId: string
  secretKey: string
  bucket: string
}

function isObjectStorageReady(
  config: ObjectStorageConfig,
): config is ReadyObjectStorageConfig {
  return Boolean(
    config.enable &&
      config.endpoint &&
      config.secretId &&
      config.secretKey &&
      config.bucket,
  )
}

function resolveVideoContentType(filename: string, mimetype?: string): string {
  const fromName = lookup(filename)
  if (typeof fromName === 'string' && fromName.startsWith('video/')) {
    return fromName
  }
  const normalizedMime = mimetype?.split(';')[0]?.trim().toLowerCase()
  if (normalizedMime && normalizedMime.startsWith('video/')) {
    return normalizedMime
  }
  return 'video/mp4'
}

async function readMultipartBuffer(
  file: MultipartFile,
  maxFileSize: number,
  limitMessage: string,
): Promise<Buffer> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  let exceeded = false

  for await (const chunk of file.file) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (file.file.truncated || totalBytes > maxFileSize) {
      exceeded = true
      chunks.length = 0
      continue
    }
    chunks.push(buf)
  }

  if (exceeded || file.file.truncated || totalBytes > maxFileSize) {
    throw new PayloadTooLargeException(limitMessage)
  }

  return Buffer.concat(chunks)
}

@ApiController(['objects', 'files'])
export class FileController {
  constructor(
    private readonly service: FileService,
    private readonly uploadService: UploadService,
    private readonly fileReferenceService: FileReferenceService,
    private readonly configsService: ConfigsService,
  ) {}

  @Delete('/orphans/batch')
  @Auth()
  async batchDeleteOrphans(@Body() body: BatchOrphanDeleteDto) {
    return this.fileReferenceService.batchDeleteOrphans(body)
  }

  @Get('/orphans/list')
  @Auth()
  async getOrphanFiles(@Query() query: PagerDto) {
    const { page = 1, size = 20 } = query
    const [files, total] = await Promise.all([
      this.fileReferenceService.model
        .find({ status: 'pending' })
        .sort({ created: -1 })
        .skip((page - 1) * size)
        .limit(size)
        .lean(),
      this.fileReferenceService.model.countDocuments({ status: 'pending' }),
    ])

    return {
      data: files.map((file) => ({
        id: file._id,
        fileName: file.fileName,
        fileUrl: file.fileUrl,
        created: file.created,
      })),
      pagination: {
        currentPage: page,
        totalPage: Math.ceil(total / size),
        size,
        total,
        hasNextPage: page * size < total,
        hasPrevPage: page > 1,
      },
    }
  }

  @Get('/orphans/count')
  @Auth()
  async getOrphanFilesCount() {
    const count = await this.fileReferenceService.getOrphanFilesCount()
    return { count }
  }

  @Post('/orphans/cleanup')
  @Auth()
  async cleanupOrphanFiles(@Query('maxAgeMinutes') maxAgeMinutes?: number) {
    return this.fileReferenceService.cleanupOrphanFiles(maxAgeMinutes || 60)
  }

  @Get('/:type')
  @Auth()
  async getTypes(@Query() query: PagerDto, @Param() params: FileUploadDto) {
    const { type = 'file' } = params
    // const { page, size } = query
    const dir = await this.service.getDir(type)
    return Promise.all(
      dir.map(async (name) => {
        const { birthtime } = await fs.stat(
          path.resolve(STATIC_FILE_DIR, type, name),
        )
        return {
          name,
          url: await this.service.resolveFileUrl(type, name),
          created: +birthtime,
        }
      }),
    ).then((data) => {
      return data.sort((a, b) => b.created - a.created)
    })
  }

  @Get('/:type/:name')
  @Throttle({
    default: {
      limit: 60,
      ttl: 60_000,
    },
  })
  @HTTPDecorators.Bypass
  async get(@Param() params: FileQueryDto, @Res() reply: FastifyReply) {
    const { type, name } = params
    const ext = path.extname(name)
    const mimetype = lookup(ext)

    try {
      const stream = await this.service.getFileStream(type, name)
      if (mimetype) {
        reply.type(mimetype)
        reply.header('cache-control', 'public, max-age=31536000')
        reply.header(
          'expires',
          new Date(Date.now() + 31536000 * 1000).toUTCString(),
        )
      }

      return reply.send(stream)
    } catch {
      throw new CannotFindException()
    }
  }

  @Post('/live-photo/normalize/:kind')
  @Auth()
  @HTTPDecorators.Bypass
  async prepareLivePhoto(@Param('kind') kind: string, @Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    if (kind !== 'image' && kind !== 'video') throw new BadRequestException('Expected image or video.')
    const cancel = new AbortController()
    const abort = () => cancel.abort()
    reply.raw.once('close', abort)
    try {
      const bytes = await normalizeLiveMedia(kind, () => this.uploadService.getAndValidMultipartField(req, {maxFileSize:sourceLimit[kind]}),
        AbortSignal.any([cancel.signal, AbortSignal.timeout(120_000)]))
      reply.header('Cache-Control','no-store')
      if (!bytes) return reply.code(204).send()
      return reply.code(200).type(kind === 'image' ? 'image/jpeg' : 'video/mp4').send(bytes)
    } finally { reply.raw.off('close', abort) }
  }

  @Post('/upload')
  @Auth()
  async upload(@Query() query: FileUploadDto, @Req() req: FastifyRequest) {
    const { type = 'file' } = query

    // 获取文件上传配置
    const uploadConfig = await this.configsService.get('fileUploadOptions')

    if (type === 'image' || type === 'video') {
      const config = await this.configsService.get('imageStorageOptions')
      const storageReady = isObjectStorageReady(config)

      if (type === 'image' && !storageReady) {
        throw new BizException(ErrorCodeEnum.ImageStorageNotConfigured)
      }

      if (storageReady) {
        const maxFileSize =
          type === 'video' ? VIDEO_UPLOAD_MAX_SIZE : IMAGE_UPLOAD_MAX_SIZE
        const limitMessage =
          type === 'video'
            ? '视频文件大小不能超过 80MB'
            : '图片文件大小不能超过 20MB'

        const file = await this.uploadService.getAndValidMultipartField(req, {
          maxFileSize,
        })

        const buffer = await readMultipartBuffer(file, maxFileSize, limitMessage)

        // 生成文件名（支持模板或默认随机名）
        const filename = generateFilename(uploadConfig, {
          originalFilename: file.filename,
          fileType: type,
        })

        // 处理 prefix 中的模板变量
        let prefixPath = ''
        if (config.prefix) {
          prefixPath = replaceFilenameTemplate(config.prefix, {
            originalFilename: file.filename,
            fileType: type,
          })
          prefixPath = prefixPath.replace(/\/+$/, '')
        }

        const objectKey = prefixPath ? `${prefixPath}/${filename}` : filename

        const s3Uploader = new S3Uploader({
          endpoint: config.endpoint,
          accessKey: config.secretId,
          secretKey: config.secretKey,
          bucket: config.bucket,
          region: config.region || 'auto',
        })
        if (config.customDomain) {
          s3Uploader.setCustomDomain(config.customDomain)
        }

        const contentType =
          type === 'video'
            ? resolveVideoContentType(file.filename, file.mimetype)
            : lookup(file.filename) || 'application/octet-stream'
        const s3Url = await s3Uploader.uploadBuffer(
          buffer,
          objectKey,
          contentType,
        )

        await this.fileReferenceService.createPendingReference(
          s3Url,
          filename,
          objectKey,
        )

        return { url: s3Url, name: filename }
      }
    }

    const localMaxFileSize =
      type === 'video' ? VIDEO_UPLOAD_MAX_SIZE : undefined
    const file = await this.uploadService.getAndValidMultipartField(
      req,
      localMaxFileSize !== undefined
        ? { maxFileSize: localMaxFileSize }
        : undefined,
    )

    // 生成文件名（可能包含子路径）
    const rawFilename = generateFilename(uploadConfig, {
      originalFilename: file.filename,
      fileType: type,
    })

    // 生成基础路径
    const basePath = generateFilePath(uploadConfig, {
      originalFilename: file.filename,
      fileType: type,
    })

    // 构建相对路径（相对于文件类型目录）
    let relativePath: string
    if (basePath === type || !basePath) {
      relativePath = rawFilename
    } else {
      const pathWithoutType = basePath.startsWith(`${type}/`)
        ? basePath.slice(Math.max(0, type.length + 1))
        : basePath
      relativePath = path.join(pathWithoutType, rawFilename)
    }

    await this.service.writeFile(type, relativePath, file.file)
    if (file.file.truncated) {
      await this.service.discardFile(type, relativePath)
      throw new PayloadTooLargeException(
        type === 'video' ? '视频文件大小不能超过 80MB' : '文件大小超出限制',
      )
    }
    const fileUrl = await this.service.resolveFileUrl(type, relativePath)

    return { url: fileUrl, name: path.basename(relativePath) }
  }

  @Put('/:type/:name')
  @Auth()
  async update(@Param() params: FileQueryDto, @Req() req: FastifyRequest) {
    const { type, name } = params
    const file = await this.uploadService.getAndValidMultipartField(req)
    await this.service.updateFile(type, name, file.file)
    const fileUrl = await this.service.resolveFileUrl(type, name)
    return { url: fileUrl, name }
  }

  @Delete('/:type/:name')
  @Auth()
  async delete(@Param() params: FileQueryDto) {
    const { type, name } = params
    await this.service.deleteFile(type, name)
  }

  @Auth()
  @Patch('/:type/:name/rename')
  async rename(
    @Param() params: FileQueryDto,
    @Query() query: RenameFileQueryDto,
  ) {
    const { type, name } = params
    const { new_name } = query
    await this.service.renameFile(type, name, new_name)
  }
}
