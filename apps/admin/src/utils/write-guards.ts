export type NotePasswordSubmitResult =
  | { ok: true; password: string | null }
  | { ok: false; error: string }

/**
 * 校验并解析手记提交时的密码字段：
 * - 关闭密码开关：显式返回 null（关闭加密）
 * - 开启密码开关：必须填写非空/非纯空白密码，否则直接阻断发布
 */
export function resolveNotePasswordForSubmit(
  passwordEnabled: boolean,
  password: string | null | undefined,
): NotePasswordSubmitResult {
  if (!passwordEnabled) {
    return { ok: true, password: null }
  }
  if (typeof password !== 'string' || password.trim().length === 0) {
    return {
      ok: false,
      error: '已开启密码保护，请输入非空密码，或先关闭「设定密码」开关',
    }
  }
  return { ok: true, password }
}

/**
 * 将接口或草稿载入的 publicAt 规范化为 Date | null：
 * - null / undefined / '' → { value: null, invalid: false }
 * - 合法 Date / ISO 字符串 / 时间戳 → { value: Date, invalid: false }
 * - 无法解析的非法值 → { value: null, invalid: true }
 */
export function normalizePublicAt(raw: unknown): {
  value: Date | null
  invalid: boolean
} {
  if (raw === null || raw === undefined || raw === '') {
    return { value: null, invalid: false }
  }
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime())
      ? { value: null, invalid: true }
      : { value: raw, invalid: false }
  }
  if (typeof raw === 'string' || typeof raw === 'number') {
    const parsed = new Date(raw)
    if (!Number.isNaN(parsed.getTime())) {
      return { value: parsed, invalid: false }
    }
  }
  return { value: null, invalid: true }
}

/**
 * 将任意 Date / ISO 字符串安全格式化为 ISO 字符串（用于草稿快照与脏检查），
 * 避免接口返回字符串时调用 .toISOString() 抛出 TypeError。
 */
export function serializeDateField(raw: unknown): string | null {
  const { value } = normalizePublicAt(raw)
  return value ? value.toISOString() : null
}
