import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { Test } from '@nestjs/testing'
import { getModelForClass } from '@typegoose/typegoose'
import { Types } from 'mongoose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { RequestContext } from '~/common/contexts/request.context'
import { BizException } from '~/common/exceptions/biz.exception'
import { BusinessEvents, EventScope } from '~/constants/business-event.constant'
import { CollectionRefTypes } from '~/constants/db.constant'
import { POST_SERVICE_TOKEN } from '~/constants/injection.constant'
import { ActivityService } from '~/modules/activity/activity.service'
import { AuthService } from '~/modules/auth/auth.service'
import { CategoryModel } from '~/modules/category/category.model'
import { CommentController } from '~/modules/comment/comment.controller'
import { CommentReplyMailType } from '~/modules/comment/comment.enum'
import { CommentLifecycleService } from '~/modules/comment/comment.lifecycle.service'
import { CommentModel, CommentState } from '~/modules/comment/comment.model'
import { CommentRefTypesSchema } from '~/modules/comment/comment.schema'
import { CommentService } from '~/modules/comment/comment.service'
import { CommentSpamFilterService } from '~/modules/comment/comment.spam-filter'
import { YuujinchouCommentWhitelistService } from '~/modules/comment/yuujinchou-comment-whitelist.service'
import { ConfigsService } from '~/modules/configs/configs.service'
import { NoteModel } from '~/modules/note/note.model'
import { NoteService } from '~/modules/note/note.service'
import { OwnerService } from '~/modules/owner/owner.service'
import { PageModel } from '~/modules/page/page.model'
import { PostModel } from '~/modules/post/post.model'
import { ReaderService } from '~/modules/reader/reader.service'
import { RecentlyModel } from '~/modules/recently/recently.model'
import { ServerlessService } from '~/modules/serverless/serverless.service'
import { DatabaseService } from '~/processors/database/database.service'
import { GatewayService } from '~/processors/gateway/gateway.service'
import { WebEventsGateway } from '~/processors/gateway/web/events.gateway'
import { BarkPushService } from '~/processors/helper/helper.bark.service'
import { CountingService } from '~/processors/helper/helper.counting.service'
import { EmailService } from '~/processors/helper/helper.email.service'
import { EventManagerService } from '~/processors/helper/helper.event.service'
import { RedisService } from '~/processors/redis/redis.service'
import type { BizIncomingMessage } from '~/transformers/get-req.transformer'
import { getModelToken } from '~/transformers/model.transformer'
import { normalizeRefType } from '~/utils/database.util'
import { scheduleManager } from '~/utils/schedule.util'

const ALLOWED_REF_ID = '65f000000000000000000001'
const CLOSED_REF_ID = '65f000000000000000000002'
const ROTATED_OLD_REF_ID = '65f000000000000000000003'
const ROTATED_NEW_REF_ID = '65f000000000000000000004'
const UNKNOWN_REF_ID = '65f0000000000000000000ff'

function makeIndex(characters: Array<Record<string, unknown>>) {
  return {
    version: 1,
    generatedAt: '2026-12-16T18:00:00+08:00',
    characters,
  }
}

describe('YuujinchouCommentWhitelistService (B3)', () => {
  const originalFetch = globalThis.fetch
  const originalLocalDir = process.env.SHIN_FRIENDS_LOCAL_DIR
  const originalEnvRepo = process.env.SHIN_FRIENDS_GITHUB_REPO
  const originalEnvToken = process.env.SHIN_FRIENDS_GITHUB_TOKEN
  let tempDirs: string[] = []

  const makeTempFriendsDir = (indexObj: unknown) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'shin-friends-core-test-'))
    tempDirs.push(dir)
    mkdirSync(path.join(dir, 'friends'), { recursive: true })
    writeFileSync(
      path.join(dir, 'friends', 'index.json'),
      JSON.stringify(indexObj),
      'utf8',
    )
    return dir
  }

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.useRealTimers()
    if (originalLocalDir === undefined) delete process.env.SHIN_FRIENDS_LOCAL_DIR
    else process.env.SHIN_FRIENDS_LOCAL_DIR = originalLocalDir
    if (originalEnvRepo === undefined) delete process.env.SHIN_FRIENDS_GITHUB_REPO
    else process.env.SHIN_FRIENDS_GITHUB_REPO = originalEnvRepo
    if (originalEnvToken === undefined) delete process.env.SHIN_FRIENDS_GITHUB_TOKEN
    else process.env.SHIN_FRIENDS_GITHUB_TOKEN = originalEnvToken
    for (const d of tempDirs) {
      rmSync(d, { recursive: true, force: true })
    }
    tempDirs = []
  })

  it('reads SHIN_FRIENDS_LOCAL_DIR, hot-reloads on mtime change, and keeps only commentRefId -> boolean', async () => {
    const dir = makeTempFriendsDir(
      makeIndex([
        {
          slug: 'kuon-shin',
          visibility: 'public',
          allowComment: true,
          commentRefId: ALLOWED_REF_ID,
          passwordHash: 'scrypt$should-never-stay-in-memory',
          name: '久遠 真',
        },
        {
          slug: 'closed-friend',
          visibility: 'locked',
          allowComment: false,
          commentRefId: CLOSED_REF_ID,
          passwordHash: 'scrypt$secret-hash-2',
        },
      ]),
    )
    process.env.SHIN_FRIENDS_LOCAL_DIR = dir

    const configsService = { get: vi.fn() } as unknown as ConfigsService
    const whitelist = new YuujinchouCommentWhitelistService(configsService)

    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(true)
    expect(await whitelist.isAllowed(CLOSED_REF_ID)).toBe(false)
    expect(await whitelist.isAllowed(UNKNOWN_REF_ID)).toBe(false)
    expect(await whitelist.isAllowed('not-a-hex-id')).toBe(false)

    // Memory must not retain passwordHash or character body fields
    const serializedState = JSON.stringify(whitelist, (_k, v) =>
      v instanceof Map ? Object.fromEntries(v) : v,
    )
    expect(serializedState).not.toContain('should-never-stay-in-memory')
    expect(serializedState).not.toContain('secret-hash-2')
    expect(serializedState).not.toContain('久遠')

    // Simulate lock/rotate: rewrite friends/index.json with new ref id & touch mtime
    const indexPath = path.join(dir, 'friends', 'index.json')
    writeFileSync(
      indexPath,
      JSON.stringify(
        makeIndex([
          {
            slug: 'kuon-shin',
            visibility: 'locked',
            allowComment: true,
            commentRefId: ROTATED_NEW_REF_ID,
          },
        ]),
      ),
      'utf8',
    )
    // Ensure mtime differs even on fast filesystems
    const future = new Date(Date.now() + 5000)
    const { utimesSync } = await import('node:fs')
    utimesSync(indexPath, future, future)

    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(false)
    expect(await whitelist.isAllowed(ROTATED_NEW_REF_ID)).toBe(true)
  })

  it('enforces GitHub TTL <= 60s, miss throttle >= 30s, singleflight, fallback on error, and OPTION_UPDATE clear', async () => {
    delete process.env.SHIN_FRIENDS_LOCAL_DIR
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T10:00:00.000Z'))

    let fetchStage = 1
    let resolveDeferred: (() => void) | null = null
    const fetchMock = vi.fn(async () => {
      if (fetchStage === 1) {
        await new Promise<void>((r) => {
          resolveDeferred = r
        })
        return new Response(
          JSON.stringify(
            makeIndex([
              {
                slug: 'kuon-shin',
                visibility: 'public',
                allowComment: true,
                commentRefId: ALLOWED_REF_ID,
              },
            ]),
          ),
          { status: 200 },
        )
      }
      if (fetchStage === 2) {
        return new Response(
          JSON.stringify(
            makeIndex([
              {
                slug: 'kuon-shin',
                visibility: 'public',
                allowComment: true,
                commentRefId: ALLOWED_REF_ID,
              },
              {
                slug: 'new-friend',
                visibility: 'public',
                allowComment: true,
                commentRefId: ROTATED_NEW_REF_ID,
              },
            ]),
          ),
          { status: 200 },
        )
      }
      throw new TypeError('network down')
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const configsService = {
      get: vi.fn().mockResolvedValue({
        repo: 'sin6626/shin-friends',
        ref: 'main',
        token: 'github_pat_test_whitelist_123456',
      }),
    } as unknown as ConfigsService

    const whitelist = new YuujinchouCommentWhitelistService(configsService)

    // Concurrent calls share singleflight fetch
    const p1 = whitelist.isAllowed(ALLOWED_REF_ID)
    const p2 = whitelist.isAllowed(ALLOWED_REF_ID)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    resolveDeferred!()
    expect(await Promise.all([p1, p2])).toEqual([true, true])

    // Miss within 30s must NOT trigger another GitHub fetch (anti-amplification)
    fetchStage = 2
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await whitelist.isAllowed(ROTATED_NEW_REF_ID)).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Miss after >= 30s triggers forced refresh and picks up new character
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await whitelist.isAllowed(ROTATED_NEW_REF_ID)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // After TTL (> 60s), if GitHub fails, keep stale whitelist (no 500)
    fetchStage = 3
    await vi.advanceTimersByTimeAsync(65_000)
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // OPTION_UPDATE for yuujinchouOptions clears cache; when unreachable and never loaded, returns false safely (no 500)
    whitelist.handleOptionUpdate({ key: 'yuujinchouOptions' })
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(false)
  })

  it('P1-2(1): enforces 30s failure cooldown when initial or post-TTL GitHub fetch fails', async () => {
    delete process.env.SHIN_FRIENDS_LOCAL_DIR
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-16T11:00:00.000Z'))

    let failMode = true
    const fetchMock = vi.fn(async () => {
      if (failMode) {
        return new Response('not found', { status: 404 })
      }
      return new Response(
        JSON.stringify(
          makeIndex([
            {
              slug: 'kuon-shin',
              visibility: 'public',
              allowComment: true,
              commentRefId: ALLOWED_REF_ID,
            },
          ]),
        ),
        { status: 200 },
      )
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const configsService = {
      get: vi.fn().mockResolvedValue({
        repo: 'sin6626/shin-friends',
        ref: 'main',
        token: 'github_pat_test_cooldown_123456',
      }),
    } as unknown as ConfigsService

    const whitelist = new YuujinchouCommentWhitelistService(configsService)

    // Initial failure: consecutive random IDs within 30s must NOT trigger repeated GitHub fetches
    expect(await whitelist.isAllowed(UNKNOWN_REF_ID)).toBe(false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await whitelist.isAllowed('65f0000000000000000000aa')).toBe(false)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await whitelist.isAllowed('65f0000000000000000000bb')).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // After >= 30s cooldown, recovery fetch runs and succeeds
    failMode = false
    await vi.advanceTimersByTimeAsync(20_000)
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // After TTL (> 60s), if GitHub fails again, keep stale table AND throttle repeated calls for 30s
    failMode = true
    await vi.advanceTimersByTimeAsync(65_000)
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(await whitelist.isAllowed(UNKNOWN_REF_ID)).toBe(false)
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // OPTION_UPDATE clears cooldown so next request fetches immediately
    failMode = false
    whitelist.handleOptionUpdate({ key: 'yuujinchouOptions' })
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('P1-2(2): prevents stale inflight GitHub response from overwriting cache after OPTION_UPDATE', async () => {
    delete process.env.SHIN_FRIENDS_LOCAL_DIR

    let resolveStaleFetch: ((res: Response) => void) | null = null
    let callCount = 0
    const fetchMock = vi.fn(async () => {
      callCount += 1
      if (callCount === 1) {
        return await new Promise<Response>((resolve) => {
          resolveStaleFetch = resolve
        })
      }
      return new Response(
        JSON.stringify(
          makeIndex([
            {
              slug: 'new-repo-friend',
              visibility: 'public',
              allowComment: true,
              commentRefId: ROTATED_NEW_REF_ID,
            },
          ]),
        ),
        { status: 200 },
      )
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    let currentRepo = 'sin6626/old-repo'
    const configsService = {
      get: vi.fn(async () => ({
        repo: currentRepo,
        ref: 'main',
        token: 'github_pat_test_generation_123456',
      })),
    } as unknown as ConfigsService

    const whitelist = new YuujinchouCommentWhitelistService(configsService)

    // Start slow fetch against old repo
    const stalePromise = whitelist.isAllowed(ALLOWED_REF_ID)
    await vi.waitFor(() => {
      expect(resolveStaleFetch).not.toBeNull()
    })

    // While inflight, admin updates yuujinchouOptions -> OPTION_UPDATE clears cache & bumps generation
    currentRepo = 'sin6626/new-repo'
    whitelist.handleOptionUpdate({ key: 'yuujinchouOptions' })

    // Old inflight response finally resolves with ALLOWED_REF_ID
    resolveStaleFetch!(
      new Response(
        JSON.stringify(
          makeIndex([
            {
              slug: 'stale-friend',
              visibility: 'public',
              allowComment: true,
              commentRefId: ALLOWED_REF_ID,
            },
          ]),
        ),
        { status: 200 },
      ),
    )
    await stalePromise

    // Stale result must NOT pollute cache; next call fetches new repo
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(false)
    expect(await whitelist.isAllowed(ROTATED_NEW_REF_ID)).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('P1-2(3): clears local cache when index.json is deleted/corrupted and clears residual state when switching back to GitHub mode', async () => {
    const dir = makeTempFriendsDir(
      makeIndex([
        {
          slug: 'kuon-shin',
          visibility: 'public',
          allowComment: true,
          commentRefId: ALLOWED_REF_ID,
        },
      ]),
    )
    const indexPath = path.join(dir, 'friends', 'index.json')
    process.env.SHIN_FRIENDS_LOCAL_DIR = dir

    const configsService = {
      get: vi.fn().mockResolvedValue({ repo: '', ref: '', token: '' }),
    } as unknown as ConfigsService
    const whitelist = new YuujinchouCommentWhitelistService(configsService)

    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(true)

    // Corrupt JSON -> must immediately clear stale whitelist and reject
    writeFileSync(indexPath, '{corrupted-json', 'utf8')
    const { utimesSync, unlinkSync } = await import('node:fs')
    const t1 = new Date(Date.now() + 5000)
    utimesSync(indexPath, t1, t1)
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(false)

    // Restore valid index -> allowed again
    writeFileSync(
      indexPath,
      JSON.stringify(
        makeIndex([
          {
            slug: 'kuon-shin',
            visibility: 'public',
            allowComment: true,
            commentRefId: ALLOWED_REF_ID,
          },
        ]),
      ),
      'utf8',
    )
    const t2 = new Date(Date.now() + 10000)
    utimesSync(indexPath, t2, t2)
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(true)

    // Delete index.json (ENOENT) -> must immediately clear stale whitelist and reject
    unlinkSync(indexPath)
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(false)

    // Restore valid index, then unset SHIN_FRIENDS_LOCAL_DIR to switch back to GitHub mode
    writeFileSync(
      indexPath,
      JSON.stringify(
        makeIndex([
          {
            slug: 'kuon-shin',
            visibility: 'public',
            allowComment: true,
            commentRefId: ALLOWED_REF_ID,
          },
        ]),
      ),
      'utf8',
    )
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(true)

    delete process.env.SHIN_FRIENDS_LOCAL_DIR
    expect(await whitelist.isAllowed(ALLOWED_REF_ID)).toBe(false)
  })
})

describe('Yuujinchou Comment Safety & B1/B2/R3 Integration (Isolated Memory Mongo)', () => {
  const commentModel = getModelForClass(CommentModel)
  const categoryModel = getModelForClass(CategoryModel)
  const postModel = getModelForClass(PostModel)
  const noteModel = getModelForClass(NoteModel)
  const pageModel = getModelForClass(PageModel)
  const recentlyModel = getModelForClass(RecentlyModel)

  let commentService: CommentService
  let commentController: CommentController
  let lifecycleService: CommentLifecycleService
  let activityService: ActivityService

  const mockEmit = vi.fn()
  const mockBroadcast = vi.fn()
  const mockSendMail = vi.fn()
  const mockReadTemplate = vi.fn().mockResolvedValue('<p><%= text %></p>')
  const mockBarkPush = vi.fn()
  const mockRedisClean = vi.fn()
  const mockWhitelistIsAllowed = vi.fn<(id: string) => Promise<boolean>>()

  beforeEach(async () => {
    vi.clearAllMocks()
    await commentModel.deleteMany({})
    await postModel.deleteMany({})
    mockWhitelistIsAllowed.mockImplementation(async (id: string) => {
      return id.toLowerCase() === ALLOWED_REF_ID
    })

    const mockDatabaseService = {
      getModelByRefType: vi.fn((type: string) => {
        switch (String(type).toLowerCase()) {
          case CollectionRefTypes.Post:
            return postModel
          case CollectionRefTypes.Note:
            return noteModel
          case CollectionRefTypes.Page:
            return pageModel
          case CollectionRefTypes.Recently:
            return recentlyModel
          default:
            return undefined
        }
      }),
      findGlobalById: vi.fn(async (id: string) => {
        const post = await postModel.findById(id).lean()
        if (post) return { type: CollectionRefTypes.Post, document: post }
        return null
      }),
    }

    const mockConfigsService = {
      get: vi.fn(async (key: string) => {
        if (key === 'commentOptions') {
          return {
            disableComment: false,
            allowGuestComment: true,
            commentShouldAudit: false,
            recordIpLocation: false,
          }
        }
        if (key === 'mailOptions') {
          return {
            enable: true,
            from: 'bot@sin6626.me',
            smtp: { user: 'bot@sin6626.me' },
          }
        }
        if (key === 'url') {
          return {
            webUrl: 'https://sin6626.me',
            adminUrl: 'https://admin.sin6626.me/',
          }
        }
        if (key === 'barkOptions') {
          return { enable: true, enableComment: true }
        }
        return {}
      }),
      waitForConfigReady: vi.fn(async () => ({
        url: {
          webUrl: 'https://sin6626.me',
          adminUrl: 'https://admin.sin6626.me/',
        },
        seo: { title: 'Yozora' },
        mailOptions: {
          enable: true,
          from: 'bot@sin6626.me',
          smtp: { user: 'bot@sin6626.me' },
        },
      })),
    }

    const mockOwnerService = {
      getOwner: vi.fn().mockResolvedValue({
        name: 'Sin',
        username: 'sin',
        avatar: 'https://sin6626.me/avatar.png',
      }),
      getOwnerInfo: vi.fn().mockResolvedValue({
        name: 'Sin',
        username: 'sin',
        mail: 'owner@sin6626.me',
        avatar: 'https://sin6626.me/avatar.png',
      }),
      getSiteOwnerOrMocked: vi.fn().mockResolvedValue({
        name: 'Sin',
        username: 'sin',
      }),
      isOwnerName: vi.fn().mockResolvedValue(false),
    }

    const moduleRef = await Test.createTestingModule({
      controllers: [CommentController],
      providers: [
        CommentService,
        CommentLifecycleService,
        ActivityService,
        { provide: getModelToken(CommentModel.name), useValue: commentModel },
        { provide: getModelToken('ActivityModel'), useValue: { find: vi.fn() } },
        { provide: getModelToken('NoteModel'), useValue: noteModel },
        { provide: getModelToken('PostModel'), useValue: postModel },
        { provide: DatabaseService, useValue: mockDatabaseService },
        { provide: ConfigsService, useValue: mockConfigsService },
        { provide: OwnerService, useValue: mockOwnerService },
        {
          provide: ReaderService,
          useValue: {
            findReaderInIds: vi.fn().mockResolvedValue([]),
            findPublicReaderInIds: vi.fn().mockResolvedValue([]),
          },
        },
        {
          provide: EventManagerService,
          useValue: { emit: mockEmit, broadcast: mockBroadcast },
        },
        {
          provide: EmailService,
          useValue: {
            send: mockSendMail,
            readTemplate: mockReadTemplate,
            registerEmailType: vi.fn(),
          },
        },
        {
          provide: CommentSpamFilterService,
          useValue: { checkSpam: vi.fn().mockResolvedValue(false) },
        },
        {
          provide: ServerlessService,
          useValue: { model: { findOne: vi.fn() } },
        },
        {
          provide: BarkPushService,
          useValue: { push: mockBarkPush },
        },
        {
          provide: RedisService,
          useValue: { cleanCatch: mockRedisClean },
        },
        {
          provide: YuujinchouCommentWhitelistService,
          useValue: { isAllowed: mockWhitelistIsAllowed },
        },
        { provide: CountingService, useValue: {} },
        { provide: WebEventsGateway, useValue: {} },
        { provide: GatewayService, useValue: {} },
        { provide: POST_SERVICE_TOKEN, useValue: {} },
        { provide: NoteService, useValue: {} },
        { provide: AuthService, useValue: {} },
      ],
    }).compile()

    commentService = moduleRef.get(CommentService)
    commentController = moduleRef.get(CommentController)
    lifecycleService = moduleRef.get(CommentLifecycleService)
    activityService = moduleRef.get(ActivityService)
  })

  it('normalizes Yuujinchou ref type in database.util and CommentRefTypesSchema', () => {
    expect(normalizeRefType('Yuujinchou')).toBe(CollectionRefTypes.Yuujinchou)
    expect(CommentRefTypesSchema.parse({ ref: 'Yuujinchou' })).toEqual({
      ref: CollectionRefTypes.Yuujinchou,
    })
    expect(CommentRefTypesSchema.parse({ ref: 'yuujinchou' })).toEqual({
      ref: CollectionRefTypes.Yuujinchou,
    })
  })

  it('B1: excludes Yuujinchou from getRecentComment(), handles mixed getComments() without 500, and pins without populate(ref)', async () => {
    await categoryModel.deleteMany({})
    const category = await categoryModel.create({
      name: 'Tech',
      slug: 'tech',
    })
    const post = await postModel.create({
      title: 'Existing Post Title',
      slug: 'existing-post',
      text: 'hello post',
      categoryId: category._id,
    })

    const postComment = await commentModel.create({
      author: 'Reader A',
      mail: 'a@example.com',
      text: 'Comment on post',
      ref: post._id,
      refType: CollectionRefTypes.Post,
      state: CommentState.Read,
      isWhispers: false,
    })

    const yuujinchouComment = await commentModel.create({
      author: 'Friend B',
      mail: 'b@example.com',
      text: 'Comment on yuujinchou',
      ref: new Types.ObjectId(ALLOWED_REF_ID),
      refType: CollectionRefTypes.Yuujinchou,
      state: CommentState.Read,
      isWhispers: false,
    })

    // 1. ActivityService.getRecentComment() must exclude Yuujinchou and not throw MissingSchemaError
    const recent = await activityService.getRecentComment()
    expect(recent).toHaveLength(1)
    expect(recent[0].text).toBe('Comment on post')
    expect(recent[0].title).toBe('Existing Post Title')

    // 2. CommentService.getComments() mixed page must NOT 500 and must keep Post ref populated
    const page = await commentService.getComments({
      page: 1,
      size: 10,
      state: CommentState.Read,
    })
    expect(page.docs).toHaveLength(2)
    const serialized = JSON.parse(JSON.stringify(page.docs))
    const foundPostRow = serialized.find(
      (d: any) => d.refType === CollectionRefTypes.Post,
    )
    const foundYuujinchouRow = serialized.find(
      (d: any) => d.refType === CollectionRefTypes.Yuujinchou,
    )
    expect(foundPostRow.ref).toMatchObject({
      title: 'Existing Post Title',
      slug: 'existing-post',
    })
    expect(String(foundYuujinchouRow.ref)).toBe(ALLOWED_REF_ID)

    // 3. CommentController.modifyCommentState({ pin: true }) works for both Yuujinchou and Post
    await expect(
      commentController.modifyCommentState(
        { id: yuujinchouComment._id.toString() },
        { pin: true },
      ),
    ).resolves.toBeUndefined()
    await expect(
      commentController.modifyCommentState(
        { id: postComment._id.toString() },
        { pin: true },
      ),
    ).resolves.toBeUndefined()

    const pinnedY = await commentModel.findById(yuujinchouComment._id).lean()
    const pinnedP = await commentModel.findById(postComment._id).lean()
    expect(pinnedY?.pin).toBe(true)
    expect(pinnedP?.pin).toBe(true)
  })

  it('B2 + R3: emits ONLY TO_SYSTEM_ADMIN (0 visitor broadcasts) across create, reply, edit, delete, and degrades email/Bark safely', async () => {
    const req = { isAuthenticated: false, isGuest: true } as BizIncomingMessage
    const res = {} as ServerResponse

    // Create comment on allowed Yuujinchou ref
    const created = await RequestContext.run(new RequestContext(req, res), () =>
      commentService.createComment(
        ALLOWED_REF_ID,
        {
          author: 'Friend Guest',
          mail: 'guest@example.com',
          text: 'Hello Kuon Shin',
        },
        CollectionRefTypes.Yuujinchou,
      ),
    )

    // Read back via getCommentsByRefId
    const readBack = await commentService.getCommentsByRefId(ALLOWED_REF_ID, {
      page: 1,
      size: 10,
      isAuthenticated: false,
      commentShouldAudit: false,
    })
    expect(readBack.docs).toHaveLength(1)
    expect(readBack.docs[0].text).toBe('Hello Kuon Shin')

    // Intercept scheduleManager to run immediately
    const origBatch = scheduleManager.batch
    const origSchedule = scheduleManager.schedule
    const pendingTasks: Array<Promise<unknown>> = []
    scheduleManager.batch = ((fn: () => Promise<void> | void) => {
      pendingTasks.push(Promise.resolve(fn()))
    }) as any
    scheduleManager.schedule = (() => {}) as any

    try {
      await lifecycleService.afterCreateComment(
        created._id.toString(),
        { ip: '127.0.0.1' },
        false,
      )
      await Promise.all(pendingTasks)
    } finally {
      scheduleManager.batch = origBatch
      scheduleManager.schedule = origSchedule
    }

    const createCalls = mockBroadcast.mock.calls.filter(
      ([ev]) => ev === BusinessEvents.COMMENT_CREATE,
    )
    expect(createCalls.length).toBeGreaterThanOrEqual(1)
    for (const [, , opts] of createCalls) {
      expect(opts?.scope).toBe(EventScope.TO_SYSTEM_ADMIN)
    }

    // Reply as guest & as authenticated owner -> BOTH must emit ONLY TO_SYSTEM_ADMIN
    mockBroadcast.mockClear()
    const replyGuest = await RequestContext.run(new RequestContext(req, res), () =>
      commentService.replyComment(created._id.toString(), {
        author: 'Friend Reply',
        mail: 'reply@example.com',
        text: 'Nice to meet you',
      }),
    )
    await lifecycleService.afterReplyComment(replyGuest, { ip: '127.0.0.1' }, false)
    await lifecycleService.afterReplyComment(replyGuest, { ip: '127.0.0.1' }, true)

    expect(mockBroadcast).toHaveBeenCalledTimes(2)
    for (const [ev, , opts] of mockBroadcast.mock.calls) {
      expect(ev).toBe(BusinessEvents.COMMENT_CREATE)
      expect(opts?.scope).toBe(EventScope.TO_SYSTEM_ADMIN)
    }

    // Edit -> COMMENT_UPDATE must emit ONLY TO_SYSTEM_ADMIN
    mockBroadcast.mockClear()
    await commentService.editComment(created._id.toString(), 'Edited text')
    expect(mockBroadcast).toHaveBeenCalledWith(
      BusinessEvents.COMMENT_UPDATE,
      { id: created._id.toString(), text: 'Edited text' },
      { scope: EventScope.TO_SYSTEM_ADMIN },
    )

    // Delete -> COMMENT_DELETE must emit ONLY TO_SYSTEM_ADMIN for Yuujinchou
    mockEmit.mockClear()
    await commentController.deleteComment({ id: created._id.toString() })
    expect(mockEmit).toHaveBeenCalledWith(
      BusinessEvents.COMMENT_DELETE,
      { id: created._id.toString() },
      { scope: EventScope.TO_SYSTEM_ADMIN, nextTick: true },
    )

    // Delete on normal Post comment still emits TO_SYSTEM_VISITOR (zero regression)
    const postComment = await commentModel.create({
      author: 'Normal Guest',
      mail: 'norm@example.com',
      text: 'Normal comment',
      ref: new Types.ObjectId(),
      refType: CollectionRefTypes.Post,
      state: CommentState.Read,
    })
    mockEmit.mockClear()
    await commentController.deleteComment({ id: postComment._id.toString() })
    expect(mockEmit).toHaveBeenCalledWith(
      BusinessEvents.COMMENT_DELETE,
      { id: postComment._id.toString() },
      { scope: EventScope.TO_SYSTEM_VISITOR, nextTick: true },
    )

    // Safe email & Bark degradation (no getModelByRefType crash, no locked slug leaked)
    await expect(
      lifecycleService.sendEmail(created, CommentReplyMailType.Owner),
    ).resolves.toBeUndefined()
    await lifecycleService.pushCommentEvent(created)
    expect(mockBarkPush).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining('友人帐'),
      }),
    )
    expect(mockSendMail).not.toHaveBeenCalled() // isDev=true in vitest logs instead of real SMTP
  })

  it('rejects unknown, closed, rotated old commentRefId on create & reply, AND rejects authenticated owner on non-whitelisted Yuujinchou ID', async () => {
    const guestReq = { isAuthenticated: false, isGuest: true } as BizIncomingMessage
    const ownerReq = { isAuthenticated: true, isGuest: false } as BizIncomingMessage
    const res = {} as ServerResponse

    // 1. Unknown & closed IDs rejected by allowComment and createComment
    expect(
      await commentService.allowComment(UNKNOWN_REF_ID, CollectionRefTypes.Yuujinchou),
    ).toBe(false)
    expect(
      await commentService.allowComment(CLOSED_REF_ID, CollectionRefTypes.Yuujinchou),
    ).toBe(false)
    expect(
      await commentService.allowComment(ALLOWED_REF_ID, CollectionRefTypes.Yuujinchou),
    ).toBe(true)

    await expect(
      RequestContext.run(new RequestContext(guestReq, res), () =>
        commentService.createComment(
          UNKNOWN_REF_ID,
          { author: 'Guest', mail: 'g@example.com', text: 'probe' },
          CollectionRefTypes.Yuujinchou,
        ),
      ),
    ).rejects.toThrow(BizException)

    // 2. Authenticated owner MUST also be rejected even via controller path (which bypasses allowComment)
    await expect(
      RequestContext.run(new RequestContext(ownerReq, res), () =>
        commentController.readerComment(
          { id: UNKNOWN_REF_ID },
          { text: 'owner controller probe' } as any,
          true,
          'owner-reader-id',
          { ip: '127.0.0.1', agent: 'test' } as any,
          { ref: CollectionRefTypes.Yuujinchou },
        ),
      ),
    ).rejects.toThrow(BizException)
    await expect(
      RequestContext.run(new RequestContext(ownerReq, res), () =>
        commentService.createComment(
          UNKNOWN_REF_ID,
          { author: 'Sin', mail: 'sin@example.com', text: 'owner probe' },
          CollectionRefTypes.Yuujinchou,
        ),
      ),
    ).rejects.toThrow(BizException)

    // 3. Reply rejected after commentRefId is closed or rotated
    const parent = await commentModel.create({
      author: 'Old Guest',
      mail: 'old@example.com',
      text: 'before rotate',
      ref: new Types.ObjectId(ROTATED_OLD_REF_ID),
      refType: CollectionRefTypes.Yuujinchou,
      state: CommentState.Read,
    })

    await expect(
      RequestContext.run(new RequestContext(guestReq, res), () =>
        commentService.replyComment(parent._id.toString(), {
          author: 'Attacker',
          mail: 'atk@example.com',
          text: 'reply on rotated id',
        }),
      ),
    ).rejects.toThrow(BizException)
  })
})
