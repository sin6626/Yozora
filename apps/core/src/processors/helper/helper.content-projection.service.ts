import { BadRequestException, Injectable } from '@nestjs/common'

import { ContentFormat } from '~/shared/types/content-format.type'
import {
  createEmptyPlateEnvelopeJson,
  isPlateEnvelope,
  projectPlateContent,
} from '~/utils/plate-content.util'

type ContentDocument = {
  contentFormat?: ContentFormat | string
  content?: string
  text?: string
}

@Injectable()
export class ContentProjectionService {
  // Autosave runs mid-edit (a new link starts as "https://") or before the body is typed,
  // so a Plate draft normalizes an empty body on create/format-switch and keeps any
  // well-formed envelope with its last good text; publish re-checks strictly.
  populateDraftText<T extends ContentDocument>(
    doc: T,
    existing?: ContentDocument,
  ): boolean {
    const format =
      doc.contentFormat ?? existing?.contentFormat ?? ContentFormat.Markdown
    const formatChanged =
      existing !== undefined &&
      doc.contentFormat !== undefined &&
      doc.contentFormat !== (existing.contentFormat ?? ContentFormat.Markdown)
    if (
      format === ContentFormat.Plate &&
      (doc.content == null || doc.content === '') &&
      (!existing?.content || formatChanged)
    ) {
      doc.content = createEmptyPlateEnvelopeJson()
      doc.text = ''
      return true
    }
    try {
      return this.projectText(doc, existing)
    } catch (error) {
      if (format !== ContentFormat.Plate || !isPlateEnvelope(doc.content)) {
        throw error
      }
      doc.text = existing?.text ?? ''
      return true
    }
  }

  populateText<T extends ContentDocument>(
    doc: T,
    existing?: ContentDocument,
  ): boolean {
    // Drafts can switch format. Publishing a draft updates its target here.
    if (
      existing?.contentFormat === ContentFormat.Lexical &&
      existing.content?.trim() &&
      doc.contentFormat !== undefined &&
      doc.contentFormat !== ContentFormat.Lexical
    ) {
      throw new BadRequestException(
        'Lexical content must be migrated before changing format',
      )
    }
    return this.projectText(doc, existing)
  }

  private projectText<T extends ContentDocument>(
    doc: T,
    existing?: ContentDocument,
  ): boolean {
    const format =
      doc.contentFormat ?? existing?.contentFormat ?? ContentFormat.Markdown
    const formatChanged =
      existing &&
      doc.contentFormat !== undefined &&
      doc.contentFormat !== (existing.contentFormat ?? ContentFormat.Markdown)

    if (format === ContentFormat.Markdown) {
      if (formatChanged && doc.text === undefined) {
        throw new BadRequestException(
          'text is required when switching to markdown',
        )
      }
      return false
    }
    if (
      existing &&
      doc.content === undefined &&
      doc.text === undefined &&
      !formatChanged
    ) {
      return false
    }
    if (format === ContentFormat.Lexical) {
      throw new BadRequestException(
        'Lexical content is read-only legacy data; migrate it to Plate first',
      )
    }
    const content =
      doc.content === undefined
        ? formatChanged
          ? undefined
          : existing?.content
        : doc.content
    if (!content) {
      throw new BadRequestException(
        `content is required when contentFormat is ${format}`,
      )
    }
    const projected = projectPlateContent(content)
    if (doc.content !== undefined) doc.content = projected.content
    doc.text = projected.text
    return true
  }
}
