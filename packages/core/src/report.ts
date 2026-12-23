/** The report: counts over headers, and nothing a model decided (§5). */
import type { MailHeaders } from "./message"
import { isRobotAddress, mailboxOf } from "./normalise"
import { conversations } from "./threads"

export type Waiting = {
  address: string
  name: string
  subject: string
  /** When the oldest of theirs still without an answer arrived. */
  since: number
  /** How many of theirs in this conversation have no answer. */
  messages: number
}

export type Person = {
  address: string
  name: string
  /** Messages from them. */
  received: number
  /** Your messages with them in To or Cc. */
  sent: number
  /** Of theirs, how many you answered. */
  answered: number
  /** The middle time from their message to your answer; null without one. */
  replyMs: number | null
}

export type Sender = {
  /** The list's id, or the address. */
  key: string
  /** Empty, as is the name, for a list that many people write to. */
  address: string
  name: string
  received: number
  unread: number
  bytes: number
}

export type Report = {
  since: number
  until: number
  received: number
  sent: number
  fromPeople: number
  automated: number
  unread: number
  bytes: number
  waiting: Waiting[]
  people: Person[]
  senders: Sender[]
  /** Everyone and everything, by how much space their mail takes. */
  largest: Sender[]
  /** Received by hour of the day, 0 to 23. */
  hours: number[]
  /** Received by weekday, Sunday first. */
  weekdays: number[]
  /** Received by month, oldest first, months without mail included. */
  months: { month: string; received: number }[]
  /** No message of yours was found, so nothing can count as answered. */
  noSentMail: boolean
}

export type LocalTime = {
  year: number
  /** 1 to 12. */
  month: number
  hour: number
  /** 0 is Sunday. */
  weekday: number
}

/** The computer's own time zone. */
export function localTime(at: number): LocalTime {
  const date = new Date(at)
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    hour: date.getHours(),
    weekday: date.getDay(),
  }
}

export function makeReport(input: {
  messages: readonly MailHeaders[]
  /** The address signed in with. */
  me: string
  since: number
  until: number
  timeOf?: (at: number) => LocalTime
}): Report {
  const { since, until, timeOf = localTime } = input
  const messages = once(
    input.messages.filter((m) => m.receivedAt >= since && m.receivedAt <= until)
  )

  // Your addresses: the one signed in with, and what Sent sent as.
  const own = new Set([mailboxOf(input.me)])
  const hasSent = messages.some((m) => m.sent)
  for (const m of messages)
    if (m.sent && m.from) own.add(mailboxOf(m.from.address))
  const isYou: IsYou = (address) => own.has(mailboxOf(address))

  // Written by you: it was in Sent. A From address proves nothing, as
  // anyone can write yours there, so it counts only for lack of a Sent.
  const isMine = (m: MailHeaders) =>
    hasSent ? m.sent : m.from !== null && isYou(m.from.address)
  // From your own address but not in Sent is a form on your site, or a
  // device, or somebody pretending. None is a person waiting.
  const isAutomated = (m: MailHeaders) =>
    m.automated ||
    m.listId !== null ||
    m.from === null ||
    isRobotAddress(m.from.address) ||
    isYou(m.from.address)

  const received = messages.filter((m) => !isMine(m))
  const written = messages.filter(isMine)
  const robots = received.filter(isAutomated)

  const hours = Array<number>(24).fill(0)
  const weekdays = Array<number>(7).fill(0)
  const byMonth = new Map<string, number>()
  for (const m of received) {
    const t = timeOf(m.receivedAt)
    hours[t.hour]!++
    weekdays[t.weekday]!++
    const month = monthName(t.year, t.month)
    byMonth.set(month, (byMonth.get(month) ?? 0) + 1)
  }

  const { waiting, answeredBy } = answers(messages, isMine, isAutomated, isYou)

  return {
    since,
    until,
    received: received.length,
    sent: written.length,
    fromPeople: received.length - robots.length,
    automated: robots.length,
    unread: received.filter((m) => m.unread).length,
    bytes: messages.reduce((sum, m) => sum + m.sizeBytes, 0),
    waiting,
    people: people(received, written, isAutomated, isYou, answeredBy),
    senders: senders(robots).sort(
      (a, b) => b.received - a.received || compare(a.key, b.key)
    ),
    largest: senders(received).sort(
      (a, b) => b.bytes - a.bytes || compare(a.key, b.key)
    ),
    hours,
    weekdays,
    months: monthsBetween(timeOf(since), timeOf(until)).map((month) => ({
      month,
      received: byMonth.get(month) ?? 0,
    })),
    noSentMail: written.length === 0,
  }
}

type IsYou = (address: string) => boolean

/**
 * One of each message. Gmail holds one under several labels, which its own
 * id settles. Elsewhere a copy in another folder has the same Message-ID
 * and sender. In one folder, two with one Message-ID are two messages:
 * some programs send every alert with the same one.
 */
function once(messages: readonly MailHeaders[]): MailHeaders[] {
  const byServer = new Map<string, MailHeaders>()
  const rest: MailHeaders[] = []
  for (const m of messages) {
    if (m.serverId === null) rest.push(m)
    else if (!byServer.has(m.serverId) || m.sent) byServer.set(m.serverId, m)
  }

  const kept: MailHeaders[] = []
  const copies = new Map<string, Map<string, MailHeaders[]>>()
  for (const m of [...byServer.values(), ...rest]) {
    if (m.messageId === null) {
      kept.push(m)
      continue
    }
    const key = `${m.messageId} ${m.from?.address ?? ""}`
    let folders = copies.get(key)
    if (!folders) copies.set(key, (folders = new Map()))
    // Sent folders count as one place, whatever the server calls them.
    const place = m.sent ? SENT : m.folder
    const held = folders.get(place)
    if (held) held.push(m)
    else folders.set(place, [m])
  }
  for (const folders of copies.values()) {
    // A copy to yourself is in Sent and in the inbox. Sent is the one kept,
    // as it says who wrote it.
    const most =
      folders.get(SENT) ??
      [...folders.values()].reduce((a, b) => (b.length > a.length ? b : a))
    kept.push(...most)
  }
  return kept
}

/** Not a folder's name: those can't hold a line break. */
const SENT = "\n"

type Answered = { answered: number; times: number[] }

function answers(
  messages: readonly MailHeaders[],
  isMine: (m: MailHeaders) => boolean,
  isAutomated: (m: MailHeaders) => boolean,
  isYou: IsYou
): { waiting: Waiting[]; answeredBy: Map<string, Answered> } {
  const waiting: Waiting[] = []
  const answeredBy = new Map<string, Answered>()

  for (const conversation of conversations(messages)) {
    let open: MailHeaders[] = []
    for (const m of conversation) {
      if (!isMine(m)) {
        if (!isAutomated(m)) open.push(m)
        continue
      }
      // Your message answers the one it replies to, and what the people it
      // is sent to had asked you. Two people can write to you apart in one
      // conversation, and an answer to one is not an answer to the other.
      const to = new Set([...m.to, ...m.cc].map((a) => a.address))
      const repliesTo = m.replyTo.at(-1)
      const timed = new Set<string>()
      open = open.filter((theirs) => {
        const address = theirs.from!.address
        const direct =
          theirs.messageId !== null && theirs.messageId === repliesTo
        if (!direct && !(to.has(address) && asksYou(theirs, isYou))) return true
        const held = answeredBy.get(address) ?? { answered: 0, times: [] }
        held.answered++
        // Each person's wait is counted once, from the first of theirs.
        if (!timed.has(address)) {
          timed.add(address)
          held.times.push(Math.max(0, m.receivedAt - theirs.receivedAt))
        }
        answeredBy.set(address, held)
        return false
      })
    }

    const byPerson = new Map<string, Waiting>()
    for (const m of open) {
      if (!asksYou(m, isYou)) continue
      const { address, name } = m.from!
      const held = byPerson.get(address)
      byPerson.set(address, {
        address,
        name: name || (held?.name ?? ""),
        subject: m.subject,
        since: Math.min(m.receivedAt, held?.since ?? Infinity),
        messages: (held?.messages ?? 0) + 1,
      })
    }
    waiting.push(...byPerson.values())
  }
  waiting.sort((a, b) => a.since - b.since)
  return { waiting, answeredBy }
}

/**
 * Mail you are only copied on asks nothing of you. An address of yours in
 * neither To nor Cc is an alias or a Bcc, so that counts.
 */
function asksYou(m: MailHeaders, isYou: IsYou): boolean {
  return (
    m.to.some((a) => isYou(a.address)) || !m.cc.some((a) => isYou(a.address))
  )
}

function people(
  received: readonly MailHeaders[],
  written: readonly MailHeaders[],
  isAutomated: (m: MailHeaders) => boolean,
  isYou: IsYou,
  answeredBy: ReadonlyMap<string, Answered>
): Person[] {
  const found = new Map<string, Person>()
  const personAt = (address: string, name: string): Person => {
    let person = found.get(address)
    if (!person) {
      person = {
        address,
        name,
        received: 0,
        sent: 0,
        answered: answeredBy.get(address)?.answered ?? 0,
        replyMs: median(answeredBy.get(address)?.times ?? []),
      }
      found.set(address, person)
    }
    // What they call themselves wins over what others call them.
    if (!person.name) person.name = name
    return person
  }
  for (const m of received) {
    if (isAutomated(m)) continue
    personAt(m.from!.address, m.from!.name).received++
  }
  for (const m of written) {
    // Once a message, for somebody in both To and Cc.
    const to = new Map([...m.cc, ...m.to].map((a) => [a.address, a.name]))
    for (const [address, name] of to) {
      if (isYou(address) || isRobotAddress(address)) continue
      personAt(address, name).sent++
    }
  }
  return [...found.values()].sort(
    (a, b) =>
      b.received + b.sent - (a.received + a.sent) ||
      compare(a.address, b.address)
  )
}

function senders(messages: readonly MailHeaders[]): Sender[] {
  const found = new Map<string, Sender>()
  for (const m of messages) {
    const key = m.listId ?? m.from?.address ?? "(no sender)"
    const address = m.from?.address ?? ""
    const name = m.from?.name ?? ""
    let sender = found.get(key)
    if (!sender) {
      sender = { key, address, name, received: 0, unread: 0, bytes: 0 }
      found.set(key, sender)
    }
    // A list many people write to goes by its own name, not by the first
    // person's. A newsletter keeps one name, even from changing addresses.
    if (
      m.listId !== null &&
      (sender.name || sender.address) !== (name || address)
    ) {
      sender.name = ""
      sender.address = ""
    }
    sender.received++
    if (m.unread) sender.unread++
    sender.bytes += m.sizeBytes
  }
  return [...found.values()]
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const half = sorted.length >> 1
  return sorted.length % 2
    ? sorted[half]!
    : Math.round((sorted[half - 1]! + sorted[half]!) / 2)
}

function monthName(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`
}

function monthsBetween(from: LocalTime, to: LocalTime): string[] {
  const months: string[] = []
  let { year, month } = from
  while (year < to.year || (year === to.year && month <= to.month)) {
    months.push(monthName(year, month))
    if (++month > 12) {
      month = 1
      year++
    }
  }
  return months
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}
