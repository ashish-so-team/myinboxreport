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

/** Messages asked for in one command, at most. */
export const BATCH = 500
/** How long a command's list of messages may be (RFC 2683 §3.2.1.5). */
const MAX_SET = 900
/** A header block larger than this is not parsed. */
export const MAX_HEADER_BYTES = 256 * 1024

/**
 * The read stopped, for a reason of ours to tell. Its text never holds the
 * server's words.
 */
export class ReadError extends Error {}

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
  const { other, shared } = client.namespaces ?? {}
  const folders = foldersToRead(all, {
    gmail: client.capabilities.has("X-GM-EXT-1"),
    // Other people's mail, on a server that shows it in the same list.
    notYours: [...(other || []), ...(shared || [])].map((n) => n.prefix),
  })
  const messages: MailHeaders[] = []
  const skipped: Skipped[] = []
  let known = 0

  for (const folder of folders) {
    const lock = await client.getMailboxLock(folder.path, { readOnly: true })
    try {
      const found = await searchAll(client, folder.path, options.since)
      known += found.length
      for (const batch of batches(found)) {
        for await (const { uid, item } of fetchEach(client, batch)) {
          const ref = `${folder.path}:${uid}`
          // Said, not dropped: it was deleted while we read, or the server
          // left it out.
          if (!item) {
            skipped.push({ ref, reason: "The server did not return it." })
            continue
          }
          // Left out by the search too, but not every server looks at both.
          if (item.flags?.has("\\Draft") || item.flags?.has("\\Deleted"))
            continue
          const result = await toHeaders(item, folder, ref)
          if ("reason" in result) skipped.push(result)
          else if (result.receivedAt >= options.since) messages.push(result)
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
    sentFolder: folders.some((f) => f.sent),
  }
}

/** Every message in the open folder since then, or an error. */
async function searchAll(
  client: ImapFlow,
  path: string,
  since: number
): Promise<number[]> {
  // A server may look at only so many messages for one command, newest
  // first, and say where it stopped (RFC 9738). Go on from there.
  let stoppedAt: number | undefined
  let limited = false
  const onLimit = (notice: { uid?: number }) => {
    limited = true
    stoppedAt = notice.uid
  }
  client.on("messageLimit", onLimit)
  try {
    const found = new Set<number>()
    let below = Infinity
    for (;;) {
      limited = false
      const uids = await client.search(
        {
          // `SINCE` works in whole days and in the server's zone, so ask
          // from a day earlier; each message is held to the exact time.
          since: new Date(since - 86_400_000),
          draft: false,
          deleted: false,
          ...(below < Infinity && { uid: `1:${below - 1}` }),
        },
        // Strict: an answer that is cut short or garbled is an error.
        { uid: true, strict: true }
      )
      if (!uids) throw new ReadError(`The server would not search ${path}.`)
      for (const uid of uids) found.add(uid)
      if (!limited) return [...found].sort((a, b) => a - b)
      if (stoppedAt === undefined || stoppedAt >= below)
        throw new ReadError(`The server searched only a part of ${path}.`)
      if (stoppedAt <= 1) return [...found].sort((a, b) => a - b)
      below = stoppedAt
    }
  } finally {
    client.off("messageLimit", onLimit)
  }
}

/** Sorted ids, cut so each command stays short: `1:500`, `7,9,12:40`. */
export function* batches(
  uids: readonly number[]
): Generator<{ uids: number[]; set: string }> {
  let from = 0
  while (from < uids.length) {
    let set = ""
    let at = from
    while (at < uids.length && at - from < BATCH) {
      let end = at
      while (
        end + 1 < uids.length &&
        end + 1 - from < BATCH &&
        uids[end + 1] === uids[end]! + 1
      )
        end++
      const range = end > at ? `${uids[at]}:${uids[end]}` : `${uids[at]}`
      if (set && set.length + 1 + range.length > MAX_SET) break
      set += set ? `,${range}` : range
      at = end + 1
    }
    yield { uids: uids.slice(from, at), set }
    from = at
  }
}

/**
 * Each message asked for, once, with what the server sent of it, or null.
 * A server may split one message over several answers, and may tell of a
 * change to another message in between.
 */
async function* fetchEach(
  client: ImapFlow,
  batch: { uids: number[]; set: string }
): AsyncGenerator<{ uid: number; item: FetchMessageObject | null }> {
  const waiting = new Map<number, FetchMessageObject | null>(
    batch.uids.map((uid) => [uid, null])
  )
  for await (const part of client.fetch(
    batch.set,
    {
      uid: true,
      flags: true,
      internalDate: true,
      size: true,
      headers: [...HEADERS],
    },
    { uid: true }
  )) {
    const held = waiting.get(part.uid)
    if (held === undefined) continue
    const item = held ?? part
    if (held) {
      item.flags = part.flags ?? held.flags
      item.internalDate = part.internalDate ?? held.internalDate
      item.size = part.size ?? held.size
      item.headers = part.headers ?? held.headers
      item.emailId = part.emailId ?? held.emailId
    }
    if (item.headers && item.internalDate && item.flags && item.size) {
      waiting.delete(part.uid)
      yield { uid: part.uid, item }
    } else waiting.set(part.uid, item)
  }
  for (const [uid, item] of waiting) yield { uid, item }
}

export type Folder = { path: string; sent: boolean }

/**
 * Every folder of the person's that can be opened, but Junk, Trash and
 * Drafts. On Gmail, All Mail and Sent: it holds each message once however
 * many labels it has. Any other server's "all mail" is a view over folders
 * already read, and can show the ones left out.
 */
export function foldersToRead(
  all: readonly Pick<ListResponse, "path" | "specialUse" | "flags">[],
  server: { gmail?: boolean; notYours?: readonly string[] } = {}
): Folder[] {
  const folders = all
    .filter(
      (f) =>
        !server.notYours?.some(
          (prefix) => prefix !== "" && `${f.path}/`.startsWith(prefix)
        )
    )
    .map((f) => {
      // `specialUse` names one folder for each role, and a mailbox can have
      // two for Trash. The flags hold what the server said of each, in
      // whichever case it writes them.
      const is = new Set([...f.flags].map((flag) => flag.toLowerCase()))
      if (f.specialUse) is.add(f.specialUse.toLowerCase())
      return { path: f.path, sent: is.has("\\sent"), is }
    })
    .filter(({ is }) => !LEFT_OUT.some((role) => is.has(role)))
  const everything = folders.filter((f) => f.is.has("\\all"))
  const read =
    server.gmail && everything.length
      ? folders.filter((f) => f.sent || everything.includes(f))
      : folders.filter((f) => !everything.includes(f))
  return read.map(({ path, sent }) => ({ path, sent }))
}

const LEFT_OUT = [
  "\\junk",
  "\\trash",
  "\\drafts",
  "\\noselect",
  "\\nonexistent",
]

async function toHeaders(
  item: FetchMessageObject,
  folder: Folder,
  ref: string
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
    folder: folder.path,
    serverId: item.emailId || null,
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
    sent: folder.sent,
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
