/**
 * Which messages belong to one conversation, by the ids their headers
 * name. Never by subject: two invoices with one subject are two things.
 */
import type { MailHeaders } from "./message"

/** Groups of messages, each in the order they were written. */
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
  return [...groups.values()].map(inOrder)
}

/**
 * By arrival, but never a reply before what it answers. Servers keep time
 * to the second and their clocks differ, so a quick answer can carry the
 * same time as the question, or an earlier one.
 */
function inOrder(group: MailHeaders[]): MailHeaders[] {
  if (group.length < 2) return group
  const byTime = [...group].sort((a, b) => a.receivedAt - b.receivedAt)
  // The first with each id: ids can repeat, and following every pair of
  // them would let a sender make this slow.
  const withId = new Map<string, number>()
  byTime.forEach((m, i) => {
    if (m.messageId && !withId.has(m.messageId)) withId.set(m.messageId, i)
  })
  const parentsOf = (i: number) =>
    byTime[i]!.replyTo.map((id) => withId.get(id)).filter(
      (at) => at !== undefined
    )

  const ordered: MailHeaders[] = []
  // Entered once each, so headers that name each other in a ring end too.
  const entered = new Set<number>()
  for (let start = 0; start < byTime.length; start++) {
    if (entered.has(start)) continue
    entered.add(start)
    const path = [{ at: start, parents: parentsOf(start) }]
    while (path.length) {
      const top = path.at(-1)!
      const parent = top.parents.shift()
      if (parent === undefined) {
        ordered.push(byTime[top.at]!)
        path.pop()
      } else if (!entered.has(parent)) {
        entered.add(parent)
        path.push({ at: parent, parents: parentsOf(parent) })
      }
    }
  }
  return ordered
}
