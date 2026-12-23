import { describe, expect, test } from "bun:test"

import {
  cleanAddress,
  cleanAddresses,
  cleanListId,
  cleanMessageId,
  cleanText,
  isRobotAddress,
  MAX_ADDRESSES,
  MAX_REPLY_IDS,
  MAX_SUBJECT,
  messageIds,
} from "./normalise"

describe("text a sender wrote", () => {
  test("loses control and direction-changing characters", () => {
    expect(cleanText("a\u0000b\r\nc\u001b[31m", 100)).toBe("a b c [31m")
    expect(cleanText("invoice\u202efdp.exe", 100)).toBe("invoice fdp.exe")
    expect(cleanText("\u200b\ufeff  ", 100)).toBe("")
  })

  test("a 10 MB subject is cut, and quickly", () => {
    const started = performance.now()
    const text = cleanText(" x".repeat(5 * 1024 * 1024), MAX_SUBJECT)
    expect(text.length).toBeLessThanOrEqual(MAX_SUBJECT)
    expect(performance.now() - started).toBeLessThan(200)
  })

  test("is never cut through the middle of an emoji", () => {
    expect(cleanText("👍👍👍", 2)).toBe("👍👍")
  })

  test("anything that is not text is empty", () => {
    expect(cleanText(undefined, 10)).toBe("")
    expect(cleanText({ toString: () => "x" }, 10)).toBe("")
  })
})

describe("addresses", () => {
  test("are lower case and plain, or refused", () => {
    expect(cleanAddress(" Asha@Example.COM ")).toBe("asha@example.com")
    for (const bad of [
      "",
      "asha",
      "@example.com",
      "asha@",
      "a b@example.com",
      "a@example.com\r\nBcc: x@example.com",
      "a\u202e@example.com",
      `${"a".repeat(300)}@example.com`,
      null,
    ])
      expect(cleanAddress(bad)).toBeNull()
  })

  test("the same check gives the same answer twice", () => {
    expect(cleanAddress("a\u0000@example.com")).toBeNull()
    expect(cleanAddress("a\u0000@example.com")).toBeNull()
    expect(cleanAddress("a@example.com")).toBe("a@example.com")
  })

  test("a list is held to its limit, without repeats", () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({
      address: `p${i}@example.com`,
    }))
    expect(cleanAddresses(many)).toHaveLength(MAX_ADDRESSES)
    expect(
      cleanAddresses([
        { address: "A@example.com", name: "A" },
        { address: "a@example.com", name: "B" },
      ])
    ).toEqual([{ address: "a@example.com", name: "A" }])
  })
})

describe("message ids", () => {
  test("only bracketed ids count", () => {
    expect(cleanMessageId("<a@x> trailing")).toBe("<a@x>")
    expect(cleanMessageId("a@x")).toBeNull()
    expect(messageIds("<a@x> <b@x>\r\n <a@x>")).toEqual(["<a@x>", "<b@x>"])
  })

  test("a long chain keeps its nearest ids", () => {
    const chain = Array.from({ length: 5000 }, (_, i) => `<${i}@x>`).join(" ")
    const ids = messageIds(chain)
    expect(ids).toHaveLength(MAX_REPLY_IDS)
    expect(ids.at(-1)).toBe("<4999@x>")
  })

  test("a header of open brackets is read quickly", () => {
    const started = performance.now()
    expect(messageIds("<".repeat(5_000_000))).toEqual([])
    expect(performance.now() - started).toBeLessThan(500)
  })
})

test("a List-Id is its identifier, not its description", () => {
  expect(cleanListId('"Weekly" <News.example.com>')).toBe("news.example.com")
  expect(cleanListId("news.example.com")).toBe("news.example.com")
  expect(cleanListId("<>")).toBeNull()
  expect(cleanListId(undefined)).toBeNull()
})

test("addresses nobody reads are known by name", () => {
  for (const robot of [
    "noreply@example.com",
    "no-reply@example.com",
    "account-no-reply@example.com",
    "notifications+abc@example.com",
    "mailer-daemon@example.com",
  ])
    expect(isRobotAddress(robot)).toBe(true)
  for (const person of [
    "asha@example.com",
    "hello@example.com",
    "alertson@example.com",
    "norepl@example.com",
  ])
    expect(isRobotAddress(person)).toBe(false)
})
