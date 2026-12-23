/** The report: counts over headers, and nothing a model decided (§5). */
import type { MailHeaders } from "./message"
import { isRobotAddress } from "./normalise"
import { conversations } from "./threads"

export type Waiting = {
  address: string
  name: string
  subject: string
  /** When the oldest message still without an answer arrived. */
  since: number
  /** How many they have sent since your last answer. */
  messages: number
}

export type Person = {
  address: string
  name: string
  /** Messages from them. */
  received: number
  /** Your messages with them in To or Cc. */
  sent: number
  /** Of theirs, how many a later message of yours followed. */
  answered: number
  /** The middle time from their message to your answer; null without one. */
  replyMs: number | null
}

export type Sender = {
  /** The list's id, or the address. */
  key: string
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
  const messages = once(input.messages)

  // Yours: the address signed in with, and what the Sent folder sent as.
  const mine = new Set([input.me.toLowerCase()])
  for (const m of messages) if (m.sent && m.from) mine.add(m.from.address)
  const isMine = (m: MailHeaders) =>
    m.sent || (m.from !== null && mine.has(m.from.address))
  const isAutomated = (m: MailHeaders) =>
    m.automated ||
    m.listId !== null ||
    m.from === null ||
    isRobotAddress(m.from.address)

  const received = messages.filter((m) => !isMine(m))
  const own = messages.filter(isMine)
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

  const { waiting, answeredBy } = answers(messages, isMine, isAutomated, mine)

  return {
    since,
    until,
    received: received.length,
    sent: own.length,
    fromPeople: received.length - robots.length,
    automated: robots.length,
    unread: received.filter((m) => m.unread).length,
    bytes: messages.reduce((sum, m) => sum + m.sizeBytes, 0),
    waiting,
    people: people(received, own, isAutomated, answeredBy),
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
    noSentMail: own.length === 0,
  }
}

/**
 * One of each message: Gmail holds one under several labels, and a copy to
 * yourself is in Sent and in the inbox. The Sent copy is the one kept, as
 * it says who wrote it.
 */
function once(messages: readonly MailHeaders[]): MailHeaders[] {
  const kept = new Map<string, MailHeaders>()
  for (const m of messages) {
    const key = m.messageId ?? m.ref
    const held = kept.get(key)
    if (!held || (m.sent && !held.sent)) kept.set(key, m)
  }
  return [...kept.values()]
}

type Answered = { answered: number; times: number[] }

function answers(
  messages: readonly MailHeaders[],
  isMine: (m: MailHeaders) => boolean,
  isAutomated: (m: MailHeaders) => boolean,
  mine: ReadonlySet<string>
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
      // Your message answers everyone who wrote since your last one. Each
      // person's wait is counted once, from the first of theirs.
      const timed = new Set<string>()
      for (const theirs of open) {
        const address = theirs.from!.address
        const held = answeredBy.get(address) ?? { answered: 0, times: [] }
        held.answered++
        if (!timed.has(address)) {
          timed.add(address)
          held.times.push(m.receivedAt - theirs.receivedAt)
        }
        answeredBy.set(address, held)
      }
      open = []
    }

    // Mail you are only copied on is not waiting on you. An address of
    // yours in neither To nor Cc is an alias or a Bcc, so it counts.
    const asked = open.filter((m) => {
      const inTo = m.to.some((a) => mine.has(a.address))
      const inCc = m.cc.some((a) => mine.has(a.address))
      return inTo || !inCc
    })
    const first = asked[0]
    const last = asked.at(-1)
    if (!first || !last) continue
    waiting.push({
      address: last.from!.address,
      name: last.from!.name,
      subject: last.subject,
      since: first.receivedAt,
      messages: asked.length,
    })
  }
  waiting.sort((a, b) => b.since - a.since)
  return { waiting, answeredBy }
}

function people(
  received: readonly MailHeaders[],
  own: readonly MailHeaders[],
  isAutomated: (m: MailHeaders) => boolean,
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
  for (const m of own) {
    for (const a of [...m.to, ...m.cc]) {
      if (a.address === m.from?.address || isRobotAddress(a.address)) continue
      personAt(a.address, a.name).sent++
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
    let sender = found.get(key)
    if (!sender) {
      sender = {
        key,
        address: m.from?.address ?? "",
        name: m.from?.name ?? "",
        received: 0,
        unread: 0,
        bytes: 0,
      }
      found.set(key, sender)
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
