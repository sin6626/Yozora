import type { IConfig } from '~/modules/configs/configs.interface'
import { camelcaseKeys } from '~/utils/tool.util'
import { createZodDto } from 'nestjs-zod'
import { z } from 'zod'

function normalizeBodyKeys(val: unknown): unknown {
  if (val === undefined || val === null) {
    return {}
  }
  if (typeof val === 'object' && !Array.isArray(val)) {
    return camelcaseKeys(val as Record<string, unknown>)
  }
  return val
}

/**
 * Config key schema
 */
export const ConfigKeySchema = z.object({
  key: z.string().min(1) as z.ZodType<keyof IConfig>,
})

export class ConfigKeyDto extends createZodDto(ConfigKeySchema) {}

/**
 * Email template type schema
 */
export const EmailTemplateTypeSchema = z.object({
  type: z.string(),
})

export class EmailTemplateTypeDto extends createZodDto(
  EmailTemplateTypeSchema,
) {}

/**
 * Email template body schema
 */
export const EmailTemplateBodySchema = z.object({
  source: z.string(),
})

export class EmailTemplateBodyDto extends createZodDto(
  EmailTemplateBodySchema,
) {}

/**
 * Notebook options update schema (supports camelCase and snake_case keys)
 */
export const UpdateNotebookOptionsSchema = z.preprocess(
  normalizeBodyKeys,
  z.object({
    repo: z.string().optional(),
    ref: z.string().optional(),
    token: z.string().optional(),
    clearToken: z.boolean().optional(),
    webhookSecret: z.string().optional(),
    clearWebhookSecret: z.boolean().optional(),
  }),
)

export class UpdateNotebookOptionsDto extends createZodDto(
  UpdateNotebookOptionsSchema,
) {}

/**
 * Notebook connection test schema
 */
export const TestNotebookConnectionSchema = z.preprocess(
  normalizeBodyKeys,
  z.object({
    repo: z.string().optional(),
    ref: z.string().optional(),
    token: z.string().optional(),
    clearToken: z.boolean().optional(),
  }),
)

export class TestNotebookConnectionDto extends createZodDto(
  TestNotebookConnectionSchema,
) {}

/**
 * Yuujinchou options update schema (supports camelCase and snake_case keys)
 */
export const UpdateYuujinchouOptionsSchema = UpdateNotebookOptionsSchema
export class UpdateYuujinchouOptionsDto extends createZodDto(
  UpdateYuujinchouOptionsSchema,
) {}

/**
 * Yuujinchou connection test schema
 */
export const TestYuujinchouConnectionSchema = TestNotebookConnectionSchema
export class TestYuujinchouConnectionDto extends createZodDto(
  TestYuujinchouConnectionSchema,
) {}

// Type exports
export type ConfigKeyInput = z.infer<typeof ConfigKeySchema>
export type EmailTemplateTypeInput = z.infer<typeof EmailTemplateTypeSchema>
export type EmailTemplateBodyInput = z.infer<typeof EmailTemplateBodySchema>
export type UpdateNotebookOptionsBody = z.infer<
  typeof UpdateNotebookOptionsSchema
>
export type TestNotebookConnectionBody = z.infer<
  typeof TestNotebookConnectionSchema
>
export type UpdateYuujinchouOptionsBody = z.infer<
  typeof UpdateYuujinchouOptionsSchema
>
export type TestYuujinchouConnectionBody = z.infer<
  typeof TestYuujinchouConnectionSchema
>
