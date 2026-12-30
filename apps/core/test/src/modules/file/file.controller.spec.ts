import { Readable } from 'node:stream'

import Fastify from 'fastify'
import FastifyMultipart from '@fastify/multipart'
import { HttpException, PayloadTooLargeException } from '@nestjs/common'
import type { MultipartFile } from '@fastify/multipart'
import type { FastifyRequest } from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BizException } from '~/common/exceptions/biz.exception'
import { ErrorCodeEnum } from '~/constants/error-code.constant'
import {
  FileController,
  IMAGE_UPLOAD_MAX_SIZE,
  VIDEO_UPLOAD_MAX_SIZE,
} from '~/modules/file/file.controller'
import { FileQuerySchema, FileUploadSchema } from '~/modules/file/file.schema'
import { UploadService } from '~/processors/helper/helper.upload.service'
import { S3Uploader } from '~/utils/s3.util'

const defaultUploadConfig = {
  enableCustomNaming: false,
  filenameTemplate: '{Y}{m}{d}/{md5-16}{ext}',
  pathTemplate: '{type}',
}

const readyS3Config = {
  enable: true,
  endpoint: 'https://r2.example.com',
  secretId: 'test-access-key',
  secretKey: 'test-secret-key',
  bucket: 'blog-media',
  region: 'auto',
  customDomain: 'https://cdn.example.com',
  prefix: 'media/{type}',
}

const disabledS3Config = {
  enable: false,
  endpoint: '',
  secretId: '',
  secretKey: '',
  bucket: '',
  region: 'auto',
  customDomain: '',
  prefix: '',
}

function makeMockPart(options: {
  filename: string
  mimetype?: string
  data: Buffer
  truncated?: boolean
}): MultipartFile {
  const stream = Readable.from([options.data]) as MultipartFile['file']
  stream.truncated = Boolean(options.truncated)
  return {
    type: 'file',
    fieldname: 'file',
    filename: options.filename,
    encoding: '7bit',
    mimetype: options.mimetype ?? 'application/octet-stream',
    file: stream,
    fields: {},
    toBuffer: async () => options.data,
  }
}

function createControllerHarness(options: {
  imageStorageOptions?: Record<string, unknown>
  fileUploadOptions?: Record<string, unknown>
  uploadService?: UploadService
} = {}) {
  const fileService = {
    writeFile: vi.fn(async (_type: string, _name: string, stream: Readable) => {
      const chunks: Buffer[] = []
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      }
      return Buffer.concat(chunks)
    }),
    discardFile: vi.fn(async () => undefined),
    resolveFileUrl: vi.fn(
      async (type: string, name: string) =>
        `https://api.example.com/objects/${type}/${name}`,
    ),
  }
  const uploadService =
    options.uploadService ??
    ({
      getAndValidMultipartField: vi.fn(),
    } as unknown as UploadService)
  const fileReferenceService = {
    createPendingReference: vi.fn(async () => ({})),
  }
  const configsService = {
    get: vi.fn(async (key: string) => {
      if (key === 'fileUploadOptions') {
        return options.fileUploadOptions ?? defaultUploadConfig
      }
      if (key === 'imageStorageOptions') {
        return options.imageStorageOptions ?? readyS3Config
      }
      return {}
    }),
  }

  const controller = new FileController(
    fileService as any,
    uploadService as any,
    fileReferenceService as any,
    configsService as any,
  )

  return {
    controller,
    fileService,
    uploadService,
    fileReferenceService,
    configsService,
  }
}

function buildMultipartRequest(
  filename: string,
  contentType: string,
  payload: Buffer,
) {
  const boundary = '----YozoraVideoUploadTestBoundary'
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`,
  )
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`)
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([head, payload, tail]),
  }
}

describe('FileController video upload', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('accepts video alongside existing file types in upload and query schemas', () => {
    for (const type of ['icon', 'file', 'avatar', 'image', 'video']) {
      expect(FileUploadSchema.safeParse({ type }).success).toBe(true)
      expect(
        FileQuerySchema.safeParse({ type, name: 'demo.mp4' }).success,
      ).toBe(true)
    }
    expect(FileUploadSchema.safeParse({ type: 'unknown' }).success).toBe(false)
  })

  it('uploads video to R2 with 80MB limit, video MIME type, prefix template, and pending reference', async () => {
    const uploadBufferSpy = vi
      .spyOn(S3Uploader.prototype, 'uploadBuffer')
      .mockImplementation(
        async (_buf, objectKey) => `https://cdn.example.com/${objectKey}`,
      )

    const { controller, uploadService, fileReferenceService, fileService } =
      createControllerHarness({
        imageStorageOptions: readyS3Config,
      })

    const payload = Buffer.from('fake-mp4-bytes')
    vi.mocked(uploadService.getAndValidMultipartField).mockResolvedValueOnce(
      makeMockPart({
        filename: 'year-end.mp4',
        mimetype: 'application/octet-stream',
        data: payload,
      }),
    )

    const result = await controller.upload(
      { type: 'video' } as any,
      {} as FastifyRequest,
    )

    expect(uploadService.getAndValidMultipartField).toHaveBeenCalledWith(
      expect.anything(),
      { maxFileSize: VIDEO_UPLOAD_MAX_SIZE },
    )
    expect(VIDEO_UPLOAD_MAX_SIZE).toBe(80 * 1024 * 1024)
    expect(uploadBufferSpy).toHaveBeenCalledOnce()
    const [uploadedBuf, objectKey, contentType] = uploadBufferSpy.mock.calls[0]
    expect(uploadedBuf.equals(payload)).toBe(true)
    expect(objectKey).toMatch(/^media\/video\/[^/]+\.mp4$/)
    expect(contentType).toBe('video/mp4')
    expect(result.url).toBe(`https://cdn.example.com/${objectKey}`)
    expect(result.name).toMatch(/\.mp4$/)
    expect(fileReferenceService.createPendingReference).toHaveBeenCalledWith(
      result.url,
      result.name,
      objectKey,
    )
    expect(fileService.writeFile).not.toHaveBeenCalled()
  })

  it.each([
    {
      filename: 'clip.mov',
      mimetype: 'application/octet-stream',
      expected: 'video/quicktime',
    },
    {
      filename: 'clip.webm',
      mimetype: 'application/octet-stream',
      expected: 'video/webm',
    },
    {
      filename: 'clip-no-ext',
      mimetype: 'video/mp4; codecs="avc1"',
      expected: 'video/mp4',
    },
    {
      filename: 'clip.unknown',
      mimetype: 'application/octet-stream',
      expected: 'video/mp4',
    },
  ])(
    'resolves valid video Content-Type ($expected) for $filename',
    async ({ filename, mimetype, expected }) => {
      const uploadBufferSpy = vi
        .spyOn(S3Uploader.prototype, 'uploadBuffer')
        .mockResolvedValue('https://cdn.example.com/media/video/test')

      const { controller, uploadService } = createControllerHarness({
        imageStorageOptions: readyS3Config,
      })

      vi.mocked(uploadService.getAndValidMultipartField).mockResolvedValueOnce(
        makeMockPart({
          filename,
          mimetype,
          data: Buffer.from('video-bytes'),
        }),
      )

      await controller.upload({ type: 'video' } as any, {} as FastifyRequest)
      expect(uploadBufferSpy).toHaveBeenCalledWith(
        expect.any(Buffer),
        expect.any(String),
        expected,
      )
    },
  )

  it('falls back to local storage with 80MB limit when R2 is disabled or incomplete', async () => {
    const uploadBufferSpy = vi.spyOn(S3Uploader.prototype, 'uploadBuffer')

    const { controller, uploadService, fileService, fileReferenceService } =
      createControllerHarness({
        imageStorageOptions: disabledS3Config,
      })

    const payload = Buffer.from('local-video-data')
    vi.mocked(uploadService.getAndValidMultipartField).mockResolvedValueOnce(
      makeMockPart({
        filename: 'local.mp4',
        mimetype: 'video/mp4',
        data: payload,
      }),
    )

    const result = await controller.upload(
      { type: 'video' } as any,
      {} as FastifyRequest,
    )

    expect(uploadService.getAndValidMultipartField).toHaveBeenCalledWith(
      expect.anything(),
      { maxFileSize: VIDEO_UPLOAD_MAX_SIZE },
    )
    expect(uploadBufferSpy).not.toHaveBeenCalled()
    expect(fileReferenceService.createPendingReference).not.toHaveBeenCalled()
    expect(fileService.writeFile).toHaveBeenCalledWith(
      'video',
      expect.stringMatching(/\.mp4$/),
      expect.anything(),
    )
    expect(result.url).toMatch(/^https:\/\/api\.example\.com\/objects\/video\//)
  })

  it('still rejects image uploads when R2 is not configured', async () => {
    const { controller } = createControllerHarness({
      imageStorageOptions: disabledS3Config,
    })

    await expect(
      controller.upload({ type: 'image' } as any, {} as FastifyRequest),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof BizException &&
        (err.getResponse() as { code?: number })?.code ===
          ErrorCodeEnum.ImageStorageNotConfigured,
    )
  })

  it('rejects oversized R2 video uploads with 413 without uploading or recording reference', async () => {
    const uploadBufferSpy = vi.spyOn(S3Uploader.prototype, 'uploadBuffer')

    const { controller, uploadService, fileReferenceService } =
      createControllerHarness({
        imageStorageOptions: readyS3Config,
      })

    vi.mocked(uploadService.getAndValidMultipartField).mockResolvedValueOnce(
      makeMockPart({
        filename: 'huge.mp4',
        mimetype: 'video/mp4',
        data: Buffer.from('truncated-stream'),
        truncated: true,
      }),
    )

    await expect(
      controller.upload({ type: 'video' } as any, {} as FastifyRequest),
    ).rejects.toBeInstanceOf(PayloadTooLargeException)

    expect(uploadBufferSpy).not.toHaveBeenCalled()
    expect(fileReferenceService.createPendingReference).not.toHaveBeenCalled()
  })

  it('discards truncated local fallback video and throws 413 when exceeding limit', async () => {
    const { controller, uploadService, fileService } = createControllerHarness({
      imageStorageOptions: disabledS3Config,
    })

    vi.mocked(uploadService.getAndValidMultipartField).mockResolvedValueOnce(
      makeMockPart({
        filename: 'huge-local.mp4',
        mimetype: 'video/mp4',
        data: Buffer.from('truncated-local'),
        truncated: true,
      }),
    )

    await expect(
      controller.upload({ type: 'video' } as any, {} as FastifyRequest),
    ).rejects.toBeInstanceOf(PayloadTooLargeException)

    expect(fileService.writeFile).toHaveBeenCalledOnce()
    expect(fileService.discardFile).toHaveBeenCalledWith(
      'video',
      expect.stringMatching(/\.mp4$/),
    )
    expect(fileService.resolveFileUrl).not.toHaveBeenCalled()
  })

  it('overrides Fastify global 6MB multipart limit for 7MB video while keeping 6MB cap for generic files', async () => {
    const uploadBufferSpy = vi
      .spyOn(S3Uploader.prototype, 'uploadBuffer')
      .mockImplementation(
        async (_buf, objectKey) => `https://cdn.example.com/${objectKey}`,
      )

    const app = Fastify()
    await app.register(FastifyMultipart, {
      limits: {
        fieldNameSize: 100,
        files: 1,
        fileSize: 6 * 1024 * 1024,
      },
    })

    let s3Enabled = true
    const realUploadService = new UploadService()
    const writtenBuffers: Buffer[] = []
    const fileService = {
      writeFile: vi.fn(async (_type: string, _name: string, stream: Readable) => {
        const chunks: Buffer[] = []
        for await (const chunk of stream) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        }
        writtenBuffers.push(Buffer.concat(chunks))
      }),
      discardFile: vi.fn(async () => undefined),
      resolveFileUrl: vi.fn(
        async (type: string, name: string) =>
          `https://api.example.com/objects/${type}/${name}`,
      ),
    }
    const fileReferenceService = {
      createPendingReference: vi.fn(async () => ({})),
    }
    const configsService = {
      get: vi.fn(async (key: string) => {
        if (key === 'fileUploadOptions') return defaultUploadConfig
        if (key === 'imageStorageOptions') {
          return s3Enabled ? readyS3Config : disabledS3Config
        }
        return {}
      }),
    }

    const controller = new FileController(
      fileService as any,
      realUploadService,
      fileReferenceService as any,
      configsService as any,
    )

    app.post('/files/upload', async (req) =>
      controller.upload(req.query as any, req),
    )
    app.setErrorHandler((err, _req, reply) => {
      const status =
        err instanceof HttpException
          ? err.getStatus()
          : (err as { statusCode?: number }).statusCode || 500
      reply.code(status).send({ message: err.message })
    })

    try {
      const sevenMb = Buffer.alloc(7 * 1024 * 1024, 0x56)

      // 1) 7MB video > 6MB global Fastify limit succeeds via R2
      const r2Res = await app.inject({
        method: 'POST',
        url: '/files/upload?type=video',
        ...buildMultipartRequest('over6m.mp4', 'video/mp4', sevenMb),
      })
      expect(r2Res.statusCode).toBe(200)
      expect(uploadBufferSpy).toHaveBeenCalledOnce()
      expect(uploadBufferSpy.mock.calls[0][0].length).toBe(sevenMb.length)
      expect(uploadBufferSpy.mock.calls[0][2]).toBe('video/mp4')
      expect(fileReferenceService.createPendingReference).toHaveBeenCalledOnce()

      // 2) 7MB video > 6MB global Fastify limit also succeeds on local fallback
      s3Enabled = false
      const localRes = await app.inject({
        method: 'POST',
        url: '/files/upload?type=video',
        ...buildMultipartRequest('over6m-local.mp4', 'video/mp4', sevenMb),
      })
      expect(localRes.statusCode).toBe(200)
      expect(writtenBuffers[0].length).toBe(sevenMb.length)
      expect(fileService.discardFile).not.toHaveBeenCalled()

      // 3) 7MB generic file (no maxFileSize override) hits Fastify global 6MB limit and returns 413
      const genericRes = await app.inject({
        method: 'POST',
        url: '/files/upload?type=file',
        ...buildMultipartRequest('too-large.bin', 'application/octet-stream', sevenMb),
      })
      expect(genericRes.statusCode).toBe(413)
      expect(fileService.discardFile).toHaveBeenCalledOnce()
    } finally {
      await app.close()
    }
  })

  it('keeps IMAGE_UPLOAD_MAX_SIZE at 20MB for image uploads', async () => {
    vi.spyOn(S3Uploader.prototype, 'uploadBuffer').mockResolvedValue(
      'https://cdn.example.com/media/image/a.png',
    )
    const { controller, uploadService } = createControllerHarness({
      imageStorageOptions: readyS3Config,
    })
    vi.mocked(uploadService.getAndValidMultipartField).mockResolvedValueOnce(
      makeMockPart({
        filename: 'a.png',
        mimetype: 'image/png',
        data: Buffer.from('png'),
      }),
    )

    await controller.upload({ type: 'image' } as any, {} as FastifyRequest)
    expect(uploadService.getAndValidMultipartField).toHaveBeenCalledWith(
      expect.anything(),
      { maxFileSize: IMAGE_UPLOAD_MAX_SIZE },
    )
    expect(IMAGE_UPLOAD_MAX_SIZE).toBe(20 * 1024 * 1024)
  })
})
