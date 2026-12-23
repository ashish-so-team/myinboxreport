/**
 * The boundary for what senders wrote (docs/imap-first.md §6). Everything
 * past this file may assume short, printable, well-formed values.
 */
import type { Address } from "./message"

export const MAX_SUBJECT = 300
export const MAX_NAME = 120
export const MAX_ADDRESS = 254
export const MAX_MESSAGE_ID = 512
export const MAX_REPLY_IDS = 50
export const MAX_ADDRESSES = 100

/**
 * Control characters, and the invisible ones that change direction or
 * width: a name written with them can show as somebody else's.
 */
const UNPRINTABLE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g

/** One line of printable text, at most `max` characters. */
export function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return ""
  // Cut before cleaning, so a 10 MB subject costs no more than a long one.
  const text = value
    .slice(0, max * 4)
    .replace(UNPRINTABLE, " ")
    .replace(/\s+/g, " ")
    .trim()
  return Array.from(text).slice(0, max).join("")
}

/** A plain `local@domain`, lower case, or null. */
export function cleanAddress(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_ADDRESS + 2) return null
  const address = value.trim().toLowerCase()
  if (address.length > MAX_ADDRESS) return null
  const at = address.lastIndexOf("@")
  if (at < 1 || at === address.length - 1) return null
  UNPRINTABLE.lastIndex = 0
  if (UNPRINTABLE.test(address) || /[\s<>,;:"\\]/.test(address)) return null
  return address
}

export function cleanAddresses(
  values: readonly { address?: unknown; name?: unknown }[]
): Address[] {
  const found = new Map<string, Address>()
  for (const value of values.slice(0, MAX_ADDRESSES)) {
    const address = cleanAddress(value.address)
    if (address === null || found.has(address)) continue
    found.set(address, { address, name: cleanText(value.name, MAX_NAME) })
  }
  return [...found.values()]
}

/** The first `<…>` in a `Message-ID`, brackets kept, or null. */
export function cleanMessageId(value: unknown): string | null {
  return messageIds(value)[0] ?? null
}

/** Every `<…>` in a header of ids, the nearest `MAX_REPLY_IDS` kept. */
export function messageIds(value: unknown): string[] {
  if (typeof value !== "string") return []
  // The nearest ids are last, so a header that is too long loses its start.
  const tail = value.slice(-MAX_REPLY_IDS * MAX_MESSAGE_ID)
  const ids = (tail.match(/<[^<>\s]+>/g) ?? []).filter(
    (id) => id.length <= MAX_MESSAGE_ID
  )
  return [...new Set(ids)].slice(-MAX_REPLY_IDS)
}

/** The identifier of a `List-Id`: `Weekly news <news.example.com>`. */
export function cleanListId(value: unknown): string | null {
  if (typeof value !== "string") return null
  const text = value.slice(0, 2000)
  const inside = /<([^<>]*)>\s*$/.exec(text)?.[1] ?? text
  return cleanText(inside, MAX_ADDRESS).toLowerCase() || null
}

const ROBOT =
  /^(?:.*[._+-])?(?:no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|notifications?|alerts?|newsletter)(?:[._+-].*)?$/

/** An address nobody reads replies at, by its own name. */
export function isRobotAddress(address: string): boolean {
  return ROBOT.test(address.slice(0, address.lastIndexOf("@")))
}
