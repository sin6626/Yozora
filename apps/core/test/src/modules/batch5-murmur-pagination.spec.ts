import { Types } from 'mongoose'
import { describe, expect, it, vi } from 'vitest'

import { MurmurPagerSchema } from '~/modules/murmur/murmur.schema'
import { MurmurService } from '~/modules/murmur/murmur.service'

describe('Batch 5 Core regression (#59 murmur cursor pagination)', () => {
  function createInMemoryMurmurModel(
    initial: Array<{ _id: Types.ObjectId; id: string; content: string; created: Date }>,
  ) {
    let rows = [...initial]

    const sortDesc = (list: typeof rows) =>
      [...list].sort((a, b) => {
        const dt = b.created.valueOf() - a.created.valueOf()
        if (dt !== 0) return dt
        const idA = a._id.toHexString()
        const idB = b._id.toHexString()
        return idA < idB ? 1 : idA > idB ? -1 : 0
      })

    const matchCursorFilter = (doc: (typeof rows)[number], filter: any): boolean => {
      if (!filter || !Array.isArray(filter.$or)) return true
      return filter.$or.some((clause: any) => {
        if (clause.created && clause.created.$lt) {
          return doc.created.valueOf() < new Date(clause.created.$lt).valueOf()
        }
        if (clause.created && clause._id?.$lt) {
          return (
            doc.created.valueOf() === new Date(clause.created).valueOf() &&
            doc._id.toHexString() < clause._id.$lt.toHexString()
          )
        }
        return false
      })
    }

    return {
      removeById(id: string) {
        rows = rows.filter((r) => r.id !== id)
      },
      model: {
        paginate: vi.fn(async (_filter: any, opts: { page: number; limit: number }) => {
          const ordered = sortDesc(rows)
          const start = (opts.page - 1) * opts.limit
          const docs = ordered.slice(start, start + opts.limit)
          const totalDocs = ordered.length
          const totalPages = Math.max(1, Math.ceil(totalDocs / opts.limit))
          return {
            docs,
            totalDocs,
            limit: opts.limit,
            page: opts.page,
            totalPages,
            hasPrevPage: opts.page > 1,
            hasNextPage: opts.page < totalPages,
          }
        }),
        countDocuments: vi.fn(async () => rows.length),
        find: vi.fn((filter: any) => {
          let limitNum = Number.POSITIVE_INFINITY
          const chain: any = {
            sort: () => chain,
            limit: (n: number) => {
              limitNum = n
              return chain
            },
            lean: async () => {
              const matched = sortDesc(rows.filter((doc) => matchCursorFilter(doc, filter)))
              return matched.slice(0, limitNum)
            },
          }
          return chain
        }),
      },
    }
  }

  it('fetches the 21st murmur without skipping after deleting an item from page 1 (and handles deleting the tail anchor or equal timestamps)', async () => {
    // 21 murmurs; #20 and #21 share the exact same created timestamp to verify _id tie-breaking
    const baseTime = Date.UTC(2026, 4, 1, 12, 0, 0)
    const docs = Array.from({ length: 21 }, (_, idx) => {
      const rank = idx + 1 // 1 = newest, 21 = oldest
      const hex = (0x670000000000000000000100n - BigInt(rank)).toString(16).padStart(24, '0')
      const oid = new Types.ObjectId(hex)
      const created =
        rank >= 20
          ? new Date(baseTime - 20_000)
          : new Date(baseTime - rank * 1000)
      return {
        _id: oid,
        id: oid.toHexString(),
        content: `Murmur #${rank}`,
        created,
      }
    })

    const mem = createInMemoryMurmurModel(docs)
    const service = new MurmurService(mem.model as any, {} as any, {} as any)

    // 1. Initial page 1 (size 20): gets #1..#20, hasNextPage=true
    const page1 = await service.getPaginated(1, 20)
    expect(page1.docs).toHaveLength(20)
    expect(page1.hasNextPage).toBe(true)
    expect(page1.totalDocs).toBe(21)
    expect(page1.docs[0].content).toBe('Murmur #1')
    expect(page1.docs[19].content).toBe('Murmur #20')

    // 2. Delete #1 from page 1: old page=2 offset pagination would skip #21!
    // With cursor (beforeCreated, beforeId) from tail #20, #21 is returned accurately.
    mem.removeById(docs[0].id)
    const tail = page1.docs[19]
    const parsedParams = MurmurPagerSchema.parse({
      page: 1,
      size: 20,
      beforeCreated: tail.created.toISOString(),
      beforeId: tail.id,
    })
    const page2 = await service.getPaginated(parsedParams.page, parsedParams.size, {
      beforeCreated: parsedParams.beforeCreated,
      beforeId: parsedParams.beforeId,
    })
    expect(page2.docs.map((d: any) => d.content)).toEqual(['Murmur #21'])
    expect(page2.hasNextPage).toBe(false)
    expect(page2.totalDocs).toBe(20)

    // 3. Even if the tail anchor (#20) itself was deleted, using new tail (#19) still retrieves #21
    mem.removeById(docs[19].id)
    const newTail = page1.docs[18] // Murmur #19
    const afterTailDeleted = await service.getPaginated(1, 20, {
      beforeCreated: newTail.created,
      beforeId: newTail.id,
    })
    expect(afterTailDeleted.docs.map((d: any) => d.content)).toEqual(['Murmur #21'])
    expect(afterTailDeleted.hasNextPage).toBe(false)
  })

  it('rejects malformed beforeId cursor values in MurmurPagerSchema', () => {
    expect(() =>
      MurmurPagerSchema.parse({ page: 1, size: 20, beforeId: 'not-object-id' }),
    ).toThrow()
  })
})
