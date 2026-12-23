/**
 * Reads the headers of a mailbox and changes nothing in it
 * (docs/imap-first.md I3, I4).
 */
import {
  cleanAddress,
  cleanAddresses,
  cleanListId,
  cleanMessageId,
  cleanText,
  MAX_REPLY_IDS,
  MAX_SUBJECT,
  messageIds,
  type MailHeaders,
} from "@myinboxreport/core"
import type { FetchMessageObject, ImapFlow, ListResponse } from "imapflow"
import PostalMime from "postal-mime"

/** What is asked for, by name. Nothing else of a message is requested. */
export const HEADERS = [
  "From",
  "To",
  "Cc",
  "Subject",
  "Message-ID",
  "In-Reply-To",
  "References",
  "List-Id",
  "List-Unsubscribe",
  "Auto-Submitted",
] as const

/** Messages asked for in one command. */
export const BATCH = 500
/** A header block larger than this is not parsed. */
export const MAX_HEADER_BYTES = 256 * 1024

const LEFT_OUT = new Set(["\\Junk", "\\Trash", "\\Drafts"])

export type Skipped = { ref: string; reason: string }

export type Progress = {
  folder: string
  read: number
  /** How many there are in the folders opened so far. */
  known: number
}

export type MailboxRead = {
  messages: MailHeaders[]
  skipped: Skipped[]
  folders: string[]
  /** False when the server names no Sent folder. */
  sentFolder: boolean
}

export async function readMailbox(
  client: ImapFlow,
  options: { since: number; onProgress?: (progress: Progress) => void }
): Promise<MailboxRead> {
  const all = await client.list()
  const folders = foldersToRead(all)
  const messages: MailHeaders[] = []
  const skipped: Skipped[] = []
  let known = 0

  for (const folder of folders) {
    const sent = folder.specialUse === "\\Sent"
    const lock = await client.getMailboxLock(folder.path, { readOnly: true })
    try {
      // `SINCE` works in whole days and in the server's zone, so ask from a
      // day earlier and hold each message to the exact time below.
      const since = new Date(options.since - 86_400_000)
      const found = await client.search({ since }, { uid: true })
      if (!found) throw new Error(`The server would not search ${folder.path}.`)
      known += found.length
      for (let at = 0; at < found.length; at += BATCH) {
        const batch = found.slice(at, at + BATCH)
        const missing = new Set(batch)
        for await (const item of client.fetch(
          batch,
          {
            uid: true,
            flags: true,
            internalDate: true,
            size: true,
            headers: [...HEADERS],
          },
          { uid: true }
        )) {
          missing.delete(item.uid)
          const ref = `${folder.path}:${item.uid}`
          const result = await toHeaders(item, ref, sent)
          if ("reason" in result) skipped.push(result)
          else if (result.receivedAt >= options.since) messages.push(result)
        }
        // Asked for and not sent: deleted while we read, or a server that
        // left it out. Either way it is said, not dropped.
        for (const uid of missing) {
          skipped.push({
            ref: `${folder.path}:${uid}`,
            reason: "The server did not return it.",
          })
        }
        options.onProgress?.({
          folder: folder.path,
          read: messages.length,
          known,
        })
      }
    } finally {
      lock.release()
    }
  }
  return {
    messages,
    skipped,
    folders: folders.map((f) => f.path),
    sentFolder: folders.some((f) => f.specialUse === "\\Sent"),
  }
}

/**
 * Every folder that can be opened but Junk, Trash and Drafts. Where one
 * folder holds all mail (Gmail), that one and Sent.
 */
export function foldersToRead(
  all: readonly Pick<ListResponse, "path" | "specialUse" | "flags">[]
): Pick<ListResponse, "path" | "specialUse">[] {
  const open = all.filter(
    (f) =>
      !f.flags.has("\\Noselect") &&
      !f.flags.has("\\NonExistent") &&
      !LEFT_OUT.has(f.specialUse ?? "")
  )
  const everything = open.find((f) => f.specialUse === "\\All")
  if (!everything) return open
  return open.filter((f) => f === everything || f.specialUse === "\\Sent")
}

async function toHeaders(
  item: FetchMessageObject,
  ref: string,
  sent: boolean
): Promise<MailHeaders | Skipped> {
  const at = new Date(item.internalDate ?? NaN).getTime()
  if (!Number.isFinite(at)) return { ref, reason: "It has no arrival date." }
  if (!item.headers) return { ref, reason: "The server sent no headers." }
  if (item.headers.length > MAX_HEADER_BYTES)
    return { ref, reason: "Its headers are too large to read." }

  let parsed
  try {
    parsed = await PostalMime.parse(item.headers)
  } catch {
    return { ref, reason: "Its headers could not be read." }
  }
  const from = parsed.from ? cleanAddress(parsed.from.address) : null
  const autoSubmitted = headerOf(parsed.headers, "auto-submitted")
  return {
    ref,
    messageId: cleanMessageId(parsed.messageId),
    replyTo: [
      ...new Set([
        ...messageIds(parsed.references),
        ...messageIds(parsed.inReplyTo),
      ]),
    ].slice(-MAX_REPLY_IDS),
    receivedAt: at,
    sizeBytes: item.size ?? 0,
    unread: !item.flags?.has("\\Seen"),
    from: from
      ? { address: from, name: cleanAddresses([parsed.from!])[0]?.name ?? "" }
      : null,
    to: cleanAddresses(flat(parsed.to)),
    cc: cleanAddresses(flat(parsed.cc)),
    subject: cleanText(parsed.subject, MAX_SUBJECT),
    listId: cleanListId(headerOf(parsed.headers, "list-id")),
    automated:
      headerOf(parsed.headers, "list-unsubscribe") !== undefined ||
      (autoSubmitted !== undefined && !/^\s*no\b/i.test(autoSubmitted)),
    sent,
  }
}

function headerOf(
  headers: readonly { key: string; value: string }[],
  key: string
): string | undefined {
  return headers.find((h) => h.key === key)?.value
}

type Mailbox = { address?: string; name?: string; group?: Mailbox[] }

/** `Team: a@…, b@…;` is a group: its members count, its name does not. */
function flat(list: Mailbox[] | undefined): Mailbox[] {
  return (list ?? []).flatMap((entry) => entry.group ?? [entry])
}
