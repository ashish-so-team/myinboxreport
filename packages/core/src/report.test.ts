import { describe, expect, test } from "bun:test"

import type { MailHeaders } from "./message"
import { makeReport, type LocalTime } from "./report"
import { conversations } from "./threads"

const ME = "me@example.com"
const HOUR = 3_600_000
const START = Date.UTC(2026, 10, 1)

const utc = (at: number): LocalTime => {
  const d = new Date(at)
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    hour: d.getUTCHours(),
    weekday: d.getUTCDay(),
  }
}

let next = 0
function mail(
  from: string,
  hours: number,
  more: Partial<MailHeaders> = {}
): MailHeaders {
  const n = ++next
  return {
    ref: `INBOX:${n}`,
    messageId: `<${n}@example.com>`,
    replyTo: [],
    receivedAt: START + hours * HOUR,
    sizeBytes: 1000,
    unread: false,
    from: { address: from, name: "" },
    to: [{ address: ME, name: "" }],
    cc: [],
    subject: "Hello",
    listId: null,
    automated: false,
    sent: false,
    ...more,
  }
}
const answer = (
  to: MailHeaders,
  hours: number,
  more: Partial<MailHeaders> = {}
) =>
  mail(ME, hours, {
    sent: true,
    replyTo: [to.messageId!],
    to: [to.from!],
    ...more,
  })
const report = (messages: MailHeaders[]) =>
  makeReport({
    messages,
    me: ME,
    since: START,
    until: START + 40 * 24 * HOUR,
    timeOf: utc,
  })

describe("waiting on you", () => {
  test("a person without an answer is waiting; an answered one is not", () => {
    const a = mail("asha@example.com", 1)
    const b = mail("ben@example.com", 2)
    const r = report([a, b, answer(a, 5)])
    expect(r.waiting.map((w) => w.address)).toEqual(["ben@example.com"])
  })

  test("writing again after your answer is waiting again", () => {
    const a = mail("asha@example.com", 1)
    const yours = answer(a, 5)
    const again = mail("asha@example.com", 8, {
      replyTo: [yours.messageId!],
      subject: "One more thing",
    })
    const more = mail("asha@example.com", 9, { replyTo: [again.messageId!] })
    const r = report([more, again, yours, a])
    expect(r.waiting).toEqual([
      {
        address: "asha@example.com",
        name: "",
        subject: "Hello",
        since: again.receivedAt,
        messages: 2,
      },
    ])
  })

  test("lists, robots and mail you are only copied on are not", () => {
    const r = report([
      mail("news@example.com", 1, { listId: "news.example.com" }),
      mail("no-reply@example.com", 2),
      mail("shop@example.com", 3, { automated: true }),
      mail("asha@example.com", 4, {
        to: [{ address: "ben@example.com", name: "" }],
        cc: [{ address: ME, name: "" }],
      }),
    ])
    expect(r.waiting).toEqual([])
    expect(r.automated).toBe(3)
    expect(r.fromPeople).toBe(1)
  })

  test("mail to an alias in no header still counts", () => {
    const r = report([
      mail("asha@example.com", 1, {
        to: [{ address: "hello@example.com", name: "" }],
      }),
    ])
    expect(r.waiting).toHaveLength(1)
  })

  test("the same subject does not join two conversations", () => {
    const a = mail("asha@example.com", 1)
    const b = mail("asha@example.com", 2)
    expect(report([a, b, answer(a, 3)]).waiting).toHaveLength(1)
  })
})

describe("your people", () => {
  test("counts both ways and the middle time to answer", () => {
    const a = mail("asha@example.com", 0, {
      from: { address: "asha@example.com", name: "Asha" },
    })
    const b = mail("asha@example.com", 10)
    const c = mail("asha@example.com", 20)
    const r = report([a, b, c, answer(a, 1), answer(b, 14)])
    expect(r.people).toEqual([
      {
        address: "asha@example.com",
        name: "Asha",
        received: 3,
        sent: 2,
        answered: 2,
        replyMs: 2.5 * HOUR,
      },
    ])
  })

  test("two messages before one answer are one wait, from the first", () => {
    const a = mail("asha@example.com", 0)
    const b = mail("asha@example.com", 3, { replyTo: [a.messageId!] })
    const r = report([a, b, answer(b, 4)])
    expect(r.people[0]).toMatchObject({ answered: 2, replyMs: 4 * HOUR })
  })

  test("an alias found in Sent is you, not a correspondent", () => {
    const alias = { address: "hello@example.com", name: "" }
    const a = mail("asha@example.com", 0, { to: [alias] })
    const r = report([
      a,
      answer(a, 1, { from: alias }),
      mail("hello@example.com", 2, {
        to: [{ address: "asha@example.com", name: "" }],
      }),
    ])
    expect(r.sent).toBe(2)
    expect(r.people.map((p) => p.address)).toEqual(["asha@example.com"])
    expect(r.waiting).toEqual([])
  })
})

test("one message in two folders is counted once, as sent", () => {
  const inbox = mail(ME, 1, { messageId: "<same@example.com>" })
  const sent = { ...inbox, ref: "Sent:1", sent: true }
  const r = report([inbox, sent])
  expect([r.received, r.sent]).toEqual([0, 1])
})

test("messages without an id are all kept", () => {
  const r = report([
    mail("a@example.com", 1, { messageId: null }),
    mail("a@example.com", 2, { messageId: null }),
  ])
  expect(r.received).toBe(2)
})

test("senders: a list is one sender whatever address it uses", () => {
  const list = { listId: "news.example.com", sizeBytes: 5000 }
  const r = report([
    mail("a1@example.com", 1, { ...list, unread: true }),
    mail("a2@example.com", 2, list),
    mail("asha@example.com", 3),
  ])
  expect(r.senders).toHaveLength(1)
  expect(r.senders[0]).toMatchObject({
    key: "news.example.com",
    received: 2,
    unread: 1,
    bytes: 10_000,
  })
  expect(r.largest[0]!.key).toBe("news.example.com")
})

test("time is counted in the zone given, months without mail included", () => {
  const r = makeReport({
    messages: [mail("asha@example.com", 9)],
    me: ME,
    since: Date.UTC(2025, 11, 15),
    until: Date.UTC(2026, 11, 2),
    timeOf: utc,
  })
  expect(r.hours[9]).toBe(1)
  expect(r.weekdays[0]).toBe(1)
  expect(r.months).toHaveLength(13)
  expect(r.months[0]).toEqual({ month: "2025-12", received: 0 })
  expect(r.months.at(-2)).toEqual({ month: "2026-11", received: 1 })
})

test("an empty mailbox is a report of zeros", () => {
  const r = report([])
  expect(r).toMatchObject({ received: 0, sent: 0, noSentMail: true })
  expect(r.waiting).toEqual([])
})

test("a chain of 20,000 messages is one conversation, quickly", () => {
  const chain = Array.from({ length: 20_000 }, (_, i) =>
    mail("asha@example.com", i, {
      messageId: `<c${i}@example.com>`,
      replyTo: i ? [`<c${i - 1}@example.com>`] : [],
    })
  )
  const started = performance.now()
  expect(conversations(chain.toReversed())).toHaveLength(1)
  expect(performance.now() - started).toBeLessThan(1500)
})
