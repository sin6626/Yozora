import type { Image, Pager } from './base'

export enum DraftRefType {
  Post = 'posts',
  Note = 'notes',
  Page = 'pages',
}

export interface DraftHistoryModel {
  version: number
  title: string
  text: string
  contentFormat?: 'markdown' | 'lexical' | 'plate'
  content?: string
  images?: Image[]
  meta?: Record<string, any> | null
  hasMeta?: boolean
  hasImages?: boolean
  typeSpecificData?: Record<string, any>
  savedAt: string
}

export interface DraftModel {
  id: string
  refType: DraftRefType
  refId?: string
  title: string
  text: string
  contentFormat?: 'markdown' | 'lexical' | 'plate'
  content?: string
  images?: Image[]
  meta?: Record<string, any> | null
  hasMeta?: boolean
  hasImages?: boolean
  typeSpecificData?: Record<string, any>
  version: number
  updated: string
  created: string
  history: DraftHistoryModel[]
}

export interface DraftResponse {
  data: DraftModel[]
  pagination: Pager
}

export interface DraftHistoryListItem {
  version: number
  title: string
  savedAt: string
  /** 是否为全量快照，false 表示增量 diff */
  isFullSnapshot: boolean
  /** 指向最近的全量快照版本（用于无 diff 的去重） */
  refVersion?: number
  /** 当前版本基于哪个全量快照 */
  baseVersion?: number
}

// Type-specific data interfaces
export interface PostSpecificData {
  slug?: string
  categoryId?: string
  copyright?: boolean
  tags?: string[]
  summary?: string | null
  pin?: string | null
  pinOrder?: number
  relatedId?: string[]
  isPublished?: boolean
  allowComment?: boolean
  created?: string | null
}

export interface NoteSpecificData {
  slug?: string
  mood?: string
  weather?: string
  passwordEnabled?: boolean
  password?: string | null
  publicAt?: string | null
  bookmark?: boolean
  location?: string
  coordinates?: {
    latitude: number
    longitude: number
  } | null
  topicId?: string | null
  isPublished?: boolean
  allowComment?: boolean
  created?: string | null
}

export interface PageSpecificData {
  slug?: string
  subtitle?: string | null
  order?: number
  allowComment?: boolean
}

export type TypeSpecificData =
  | PostSpecificData
  | NoteSpecificData
  | PageSpecificData
