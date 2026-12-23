import { makeReport } from "@myinboxreport/core"
import { expect, test } from "bun:test"

import { printReport, size, span } from "./print"

const now = Date.UTC(2026, 11, 10)

test("an empty mailbox prints, and says what it can't count", () => {
  const report = makeReport({
    messages: [],
    me: "me@example.com",
    since: now,
    until: now,
  })
  const text = printReport(report, { skipped: 2, sentFolder: false }, now)
  expect(text).toContain("0 received, 0 sent")
  expect(text).toContain("names no Sent folder")
  expect(text).toContain("2 could not be read")
  expect(text).toContain("Nobody.")
  expect(text).toMatch(/Monday\s+0/)
  expect(text).toMatch(/2026-12\s+0/)
})

test("times and sizes read as a person would say them", () => {
  expect(span(20_000)).toBe("1 minute")
  expect(span(3 * 3_600_000)).toBe("3 hours")
  expect(span(72 * 3_600_000)).toBe("3 days")
  expect(size(10)).toBe("1 KB")
  expect(size(5 * 1024 ** 3)).toBe("5.0 GB")
})
