import {
  buildExternalUrl,
  buildNotePublicPath,
  buildPostPublicPath,
} from '~/utils/url-slug'

export interface CommentReferenceInput {
  id?: string
  refType?: string
  ref?: any
}

export interface CommentReferenceInfo {
  title: string
  link: string
}

function summarizeThinkingContent(content: unknown): string {
  if (typeof content !== 'string') return '思考'
  const flat = content.replace(/\s+/g, ' ').trim()
  if (!flat) return '思考'
  return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat
}

function withCommentAnchor(url: string, commentId?: string): string {
  if (!url || !commentId) return url
  return `${url}#comment-${encodeURIComponent(commentId)}`
}

export function getCommentReferenceInfo(
  row: CommentReferenceInput,
  webUrl: string,
): CommentReferenceInfo {
  const ref = row.ref && typeof row.ref === 'object' ? row.ref : null
  switch (row.refType) {
    case 'posts': {
      const link =
        ref?.category?.slug && ref?.slug
          ? withCommentAnchor(
              buildExternalUrl(
                webUrl,
                buildPostPublicPath(ref.category.slug, ref.slug),
              ),
              row.id,
            )
          : ''
      return { title: ref?.title || '', link }
    }
    case 'notes': {
      const link =
        ref?.nid !== undefined
          ? withCommentAnchor(
              buildExternalUrl(
                webUrl,
                buildNotePublicPath({
                  nid: ref.nid,
                  slug: ref.slug,
                  created: ref.created,
                  locked: Boolean(ref.hasPassword || ref.password),
                }),
              ),
              row.id,
            )
          : ''
      return { title: ref?.title || '', link }
    }
    case 'pages': {
      const link = ref?.slug
        ? withCommentAnchor(
            buildExternalUrl(webUrl, `/${encodeURIComponent(ref.slug)}`),
            row.id,
          )
        : ''
      return { title: ref?.title || '', link }
    }
    case 'recentlies': {
      const refId = ref?.id || ref?._id
      const baseLink = refId
        ? buildExternalUrl(
            webUrl,
            `/thinking/${encodeURIComponent(String(refId))}`,
          )
        : buildExternalUrl(webUrl, '/thinking')
      return {
        title: summarizeThinkingContent(ref?.content),
        link: refId ? withCommentAnchor(baseLink, row.id) : baseLink,
      }
    }
    case 'yuujinchou': {
      return {
        title: '友人帐',
        link: withCommentAnchor(buildExternalUrl(webUrl, '/yuujinchou'), row.id),
      }
    }
    default:
      return { title: ref?.title || '', link: '' }
  }
}
