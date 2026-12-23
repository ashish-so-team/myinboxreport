/**
 * Which messages belong to one conversation, by the ids their headers
 * name. Never by subject: two invoices with one subject are two things.
 */
import type { MailHeaders } from "./message"

/** Groups of messages, each in order of arrival. */
export function conversations(
  messages: readonly MailHeaders[]
): MailHeaders[][] {
  // Union-find with loops, not recursion: a sender chooses how long a
  // chain is, and a long one must not run out of stack.
  const parent = messages.map((_, i) => i)
  const rootOf = (start: number): number => {
    let at = start
    while (parent[at] !== at) {
      const next = parent[parent[at]!]!
      parent[at] = next
      at = next
    }
    return at
  }

  // An id joins everything that names it, so two replies to a message we
  // never saw are still one conversation.
  const firstWith = new Map<string, number>()
  messages.forEach((message, i) => {
    const ids = message.messageId
      ? [message.messageId, ...message.replyTo]
      : message.replyTo
    for (const id of ids) {
      const other = firstWith.get(id)
      if (other === undefined) firstWith.set(id, i)
      else {
        const a = rootOf(i)
        const b = rootOf(other)
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b)
      }
    }
  })

  const groups = new Map<number, MailHeaders[]>()
  messages.forEach((message, i) => {
    const root = rootOf(i)
    const group = groups.get(root)
    if (group) group.push(message)
    else groups.set(root, [message])
  })
  return [...groups.values()].map((group) =>
    group.sort((a, b) => a.receivedAt - b.receivedAt)
  )
}
