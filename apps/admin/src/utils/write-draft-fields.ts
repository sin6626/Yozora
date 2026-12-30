import type { DraftModel, NoteSpecificData, PageSpecificData, PostSpecificData } from '~/models/draft'
import type { Image } from '~/models/base'
import type { ContentFormat } from '~/shared/types/base'
import type { DraftData } from '~/hooks/use-server-draft'
import { normalizePublicAt, serializeDateField } from './write-guards'

export interface DraftApplyResult {
  missingLegacyFields: boolean
}

function parseSpecific(raw: unknown): Record<string, any> | null {
  if (!raw) return null
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
      return null
    }
  }
  return typeof raw === 'object' ? (raw as Record<string, any>) : null
}

function applyCommonDraftFields(
  draft: DraftModel & { hasMeta?: boolean; hasImages?: boolean },
  target: {
    title: string
    text: string
    contentFormat: ContentFormat
    content: string
    images: Image[]
    meta?: Record<string, any>
  },
  isPartial?: boolean,
): DraftApplyResult {
  target.title = draft.title
  target.text = draft.text
  target.contentFormat = draft.contentFormat || 'markdown'
  target.content = draft.content || ''

  const hasImages =
    draft.hasImages !== undefined ? draft.hasImages : Array.isArray(draft.images)
  const hasMeta =
    draft.hasMeta !== undefined
      ? draft.hasMeta
      : Object.prototype.hasOwnProperty.call(draft, 'meta') &&
        draft.meta !== undefined

  if (hasImages) {
    target.images = Array.isArray(draft.images) ? draft.images : []
  } else if (!isPartial) {
    target.images = []
  }

  if (hasMeta) {
    target.meta = draft.meta === null ? undefined : draft.meta
  } else if (!isPartial) {
    target.meta = undefined
  }

  return {
    missingLegacyFields: Boolean(isPartial && (!hasMeta || !hasImages)),
  }
}

export interface PostDraftTarget {
  title: string
  text: string
  slug: string
  categoryId: string
  copyright: boolean
  tags: string[]
  summary: string
  pin: string | null
  pinOrder: number
  relatedId: string[]
  isPublished: boolean
  allowComment: boolean
  created?: string
  images: Image[]
  meta?: Record<string, any>
  contentFormat: ContentFormat
  content: string
}

export function buildPostDraftData(data: PostDraftTarget): DraftData {
  const typeSpecificData: PostSpecificData = {
    slug: data.slug,
    categoryId: data.categoryId,
    copyright: data.copyright,
    tags: data.tags,
    summary: data.summary,
    pin: data.pin || null,
    pinOrder: data.pinOrder,
    relatedId: data.relatedId,
    isPublished: data.isPublished,
    allowComment: data.allowComment,
    created: serializeDateField(data.created),
  }
  return {
    title: data.title,
    text: data.text,
    contentFormat: data.contentFormat,
    content: data.content,
    images: data.images,
    meta: data.meta ?? null,
    typeSpecificData,
  }
}

export function applyPostDraft(
  draft: DraftModel & { hasMeta?: boolean; hasImages?: boolean },
  target: PostDraftTarget,
  isPartial?: boolean,
): DraftApplyResult {
  const res = applyCommonDraftFields(draft, target, isPartial)
  const specific = parseSpecific(draft.typeSpecificData)
  if (specific) {
    if ('slug' in specific) {
      target.slug = specific.slug ?? ''
    } else if (!isPartial) {
      target.slug = ''
    }
    if ('categoryId' in specific && specific.categoryId) {
      target.categoryId = specific.categoryId
    }
    if ('copyright' in specific) {
      target.copyright = Boolean(specific.copyright)
    } else if (!isPartial) {
      target.copyright = true
    }
    if ('tags' in specific) {
      target.tags = Array.isArray(specific.tags) ? [...specific.tags] : []
    } else if (!isPartial) {
      target.tags = []
    }
    if ('summary' in specific) {
      target.summary = specific.summary ?? ''
    } else if (!isPartial) {
      target.summary = ''
    }
    if ('pin' in specific) {
      target.pin =
        typeof specific.pin === 'string' && specific.pin.trim()
          ? specific.pin
          : specific.pin
            ? new Date().toISOString()
            : null
    } else if (!isPartial) {
      target.pin = null
    }
    if ('pinOrder' in specific) {
      target.pinOrder = specific.pinOrder ?? 0
    } else if (!isPartial) {
      target.pinOrder = 1
    }
    if ('relatedId' in specific) {
      target.relatedId = Array.isArray(specific.relatedId)
        ? [...specific.relatedId]
        : []
    } else if (!isPartial) {
      target.relatedId = []
    }
    if ('isPublished' in specific) {
      target.isPublished = Boolean(specific.isPublished)
    } else if (!isPartial) {
      target.isPublished = true
    }
    if ('allowComment' in specific) {
      target.allowComment = Boolean(specific.allowComment)
    } else if (!isPartial) {
      target.allowComment = true
    }
    if ('created' in specific) {
      target.created = serializeDateField(specific.created) ?? undefined
    } else if (!isPartial) {
      target.created = undefined
    }
  }
  return res
}

export interface NoteDraftTarget {
  title: string
  text: string
  slug: string
  mood: string
  weather: string
  passwordEnabled: boolean
  password: string | null
  publicAt: Date | null
  bookmark: boolean
  location: string | null
  coordinates: { latitude: number; longitude: number } | null
  topicId: string | null | undefined
  isPublished: boolean
  allowComment: boolean
  created?: string
  images: Image[]
  meta?: Record<string, any>
  contentFormat: ContentFormat
  content: string
}

export function buildNoteDraftData(data: NoteDraftTarget): DraftData {
  const typeSpecificData: NoteSpecificData = {
    mood: data.mood,
    weather: data.weather,
    passwordEnabled: data.passwordEnabled,
    password: data.password,
    publicAt: serializeDateField(data.publicAt),
    bookmark: data.bookmark,
    location: data.location ?? '',
    coordinates: data.coordinates,
    topicId: data.topicId ?? null,
    slug: data.slug,
    isPublished: data.isPublished,
    allowComment: data.allowComment,
    created: serializeDateField(data.created),
  }
  return {
    title: data.title,
    text: data.text,
    contentFormat: data.contentFormat,
    content: data.content,
    images: data.images,
    meta: data.meta ?? null,
    typeSpecificData,
  }
}

export function applyNoteDraft(
  draft: DraftModel & { hasMeta?: boolean; hasImages?: boolean },
  target: NoteDraftTarget,
  isPartial?: boolean,
): DraftApplyResult {
  const res = applyCommonDraftFields(draft, target, isPartial)
  const specific = parseSpecific(draft.typeSpecificData)
  if (specific) {
    if ('slug' in specific) {
      target.slug = specific.slug ?? ''
    } else if (!isPartial) {
      target.slug = ''
    }
    if ('mood' in specific) {
      target.mood = specific.mood ?? ''
    } else if (!isPartial) {
      target.mood = ''
    }
    if ('weather' in specific) {
      target.weather = specific.weather ?? ''
    } else if (!isPartial) {
      target.weather = ''
    }
    if ('password' in specific) {
      target.password = specific.password ?? null
    } else if (!isPartial) {
      target.password = null
    }
    if ('passwordEnabled' in specific) {
      target.passwordEnabled = Boolean(specific.passwordEnabled)
    } else if ('password' in specific) {
      target.passwordEnabled =
        typeof specific.password === 'string' &&
        specific.password.trim().length > 0
    } else if (!isPartial) {
      target.passwordEnabled = false
    }
    if ('publicAt' in specific) {
      target.publicAt = normalizePublicAt(specific.publicAt).value
    } else if (!isPartial) {
      target.publicAt = null
    }
    if ('bookmark' in specific) {
      target.bookmark = Boolean(specific.bookmark)
    } else if (!isPartial) {
      target.bookmark = false
    }
    if ('location' in specific) {
      target.location = specific.location ?? ''
    } else if (!isPartial) {
      target.location = ''
    }
    if ('coordinates' in specific) {
      target.coordinates = specific.coordinates ?? null
    } else if (!isPartial) {
      target.coordinates = null
    }
    if ('topicId' in specific) {
      target.topicId = specific.topicId ?? null
    } else if (!isPartial) {
      target.topicId = null
    }
    if ('isPublished' in specific) {
      target.isPublished = Boolean(specific.isPublished)
    } else if (!isPartial) {
      target.isPublished = true
    }
    if ('allowComment' in specific) {
      target.allowComment = Boolean(specific.allowComment)
    } else if (!isPartial) {
      target.allowComment = true
    }
    if ('created' in specific) {
      target.created = serializeDateField(specific.created) ?? undefined
    } else if (!isPartial) {
      target.created = undefined
    }
  }
  return res
}

export interface PageDraftTarget {
  title: string
  text: string
  slug: string
  subtitle: string
  order: number
  allowComment: boolean
  images: Image[]
  meta?: Record<string, any>
  contentFormat: ContentFormat
  content: string
}

export function buildPageDraftData(data: PageDraftTarget): DraftData {
  const typeSpecificData: PageSpecificData = {
    slug: data.slug,
    subtitle: data.subtitle,
    order: data.order,
    allowComment: data.allowComment,
  }
  return {
    title: data.title,
    text: data.text,
    contentFormat: data.contentFormat,
    content: data.content,
    images: data.images,
    meta: data.meta ?? null,
    typeSpecificData,
  }
}

export function applyPageDraft(
  draft: DraftModel & { hasMeta?: boolean; hasImages?: boolean },
  target: PageDraftTarget,
  isPartial?: boolean,
): DraftApplyResult {
  const res = applyCommonDraftFields(draft, target, isPartial)
  const specific = parseSpecific(draft.typeSpecificData)
  if (specific) {
    if ('slug' in specific) {
      target.slug = specific.slug ?? ''
    } else if (!isPartial) {
      target.slug = ''
    }
    if ('subtitle' in specific) {
      target.subtitle = specific.subtitle ?? ''
    } else if (!isPartial) {
      target.subtitle = ''
    }
    if ('order' in specific) {
      target.order = specific.order ?? 0
    } else if (!isPartial) {
      target.order = 0
    }
    if ('allowComment' in specific) {
      target.allowComment = Boolean(specific.allowComment)
    } else if (!isPartial) {
      target.allowComment = true
    }
  }
  return res
}
