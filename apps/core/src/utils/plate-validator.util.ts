import { createHash } from 'node:crypto'
import {
  createSuzuriHeadlessEditor,
  isSuzuriEnvelope,
} from '@suzuri/editor/schema'
import type { SuzuriEnvelope } from '@suzuri/editor/schema'
import { LRUCache } from 'lru-cache'

export const UNCHANGED_CONTENT = Symbol('UNCHANGED_CONTENT')
export const NOT_COMPUTED = Symbol('NOT_COMPUTED')

const MAX_CACHEABLE_CONTENT_BYTES = 512 * 1024

export type CompiledSuzuriValidator = {
  identity: {
    kind: 'named'
    id: string
    version: number
    fingerprint: string
  }
  assertDocument: (doc: unknown) => void
}

let cachedSuzuriValidator: CompiledSuzuriValidator | null = null

/**
 * Reuses one headless Plate 54 editor per process instead of calling
 * `@suzuri/editor/schema`'s `validateDocument` (which compiles ~50 plugins twice
 * per call). `read.schema.identity()` is immutable and `assertDocument()` is
 * pure validation against the compiled schema.
 */
export function getSuzuriValidator(): CompiledSuzuriValidator {
  if (!cachedSuzuriValidator) {
    const editor = createSuzuriHeadlessEditor()
    const identity = editor.read.schema.identity()
    if (identity.kind !== 'named') {
      throw new Error('Expected named Suzuri schema identity')
    }
    const assertDocument: (doc: unknown) => void =
      editor.read.schema.assertDocument
    cachedSuzuriValidator = {
      identity: {
        kind: 'named',
        id: identity.id,
        version: identity.version,
        fingerprint: identity.fingerprint,
      },
      assertDocument,
    }
  }
  return cachedSuzuriValidator
}

export type SuzuriValidationResult =
  | { ok: true; envelope: SuzuriEnvelope; fingerprintUpdated: boolean }
  | { ok: false; error: string }

export function validateSuzuriEnvelope(raw: unknown): SuzuriValidationResult {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!isSuzuriEnvelope(parsed)) {
      return {
        ok: false,
        error: '文档必须为包含 { document, schema } 的完整信封格式',
      }
    }
    const schemaObj = parsed.schema as {
      kind?: unknown
      id: string
      version: number
      fingerprint: string
    }
    if (schemaObj.kind !== 'named') {
      return {
        ok: false,
        error: 'Schema 信封无效：schema.kind 必须为 "named"',
      }
    }
    const { identity, assertDocument } = getSuzuriValidator()
    if (schemaObj.id !== identity.id) {
      return {
        ok: false,
        error: `Schema ID 不匹配：期望 "${identity.id}"，实际 "${schemaObj.id}"`,
      }
    }
    if (schemaObj.version !== identity.version) {
      return {
        ok: false,
        error: `Schema 版本不匹配：期望 v${identity.version}，实际 v${schemaObj.version}`,
      }
    }
    const fingerprintUpdated = schemaObj.fingerprint !== identity.fingerprint
    assertDocument(parsed.document)
    const envelope: SuzuriEnvelope = {
      document: parsed.document,
      schema: {
        kind: 'named',
        id: identity.id,
        version: identity.version,
        fingerprint: identity.fingerprint,
      },
    }
    return { ok: true, envelope, fingerprintUpdated }
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : String(cause),
    }
  }
}

export type GuestContentCacheEntry =
  | { kind: 'lexical'; byteSize: number }
  | {
      kind: 'checked'
      rawValid: boolean
      safeContent:
        | string
        | typeof UNCHANGED_CONTENT
        | typeof NOT_COMPUTED
        | undefined
      reprojectedText: string | typeof NOT_COMPUTED
      byteSize: number
    }

const guestSanitizationCache = new LRUCache<string, GuestContentCacheEntry>({
  max: 256,
  maxSize: 8 * 1024 * 1024,
  sizeCalculation: (entry) => entry.byteSize,
})

/** Clears the in-process guest sanitization memoization cache (for tests & benchmarks). */
export function clearPlateSanitizationCacheForTest(): void {
  guestSanitizationCache.clear()
}

export function getGuestCacheKey(
  contentFormat: string | undefined,
  content: string,
): string | null {
  if (content.length > MAX_CACHEABLE_CONTENT_BYTES) return null
  const digest = createHash('sha256').update(content).digest('hex')
  return `${contentFormat ?? '*'}:${content.length}:${digest}`
}

export function readGuestSanitizationCache(
  key: string | null,
): GuestContentCacheEntry | undefined {
  return key ? guestSanitizationCache.get(key) : undefined
}

export function writeGuestSanitizationCache(
  key: string | null,
  entry: GuestContentCacheEntry,
): GuestContentCacheEntry {
  if (key) guestSanitizationCache.set(key, entry)
  return entry
}

export function estimateGuestEntryByteSize(
  safeContent:
    | string
    | typeof UNCHANGED_CONTENT
    | typeof NOT_COMPUTED
    | undefined,
  reprojectedText: string | typeof NOT_COMPUTED,
): number {
  return (
    128 +
    (typeof safeContent === 'string' ? safeContent.length * 2 : 0) +
    (typeof reprojectedText === 'string' ? reprojectedText.length * 2 : 0)
  )
}
