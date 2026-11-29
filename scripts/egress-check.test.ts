import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { cspProblems, sourceProblems } from "./egress-check"

test("the policy the site ships passes", () => {
  const headers = readFileSync(
    join(import.meta.dir, "../apps/web/public/_headers"),
    "utf8"
  )
  const policy = /Content-Security-Policy:\s*(.+)/.exec(headers)![1]!
  expect(cspProblems(policy)).toEqual([])
})

test("a host outside the allow-list in connect-src is refused", () => {
  expect(
    cspProblems("default-src 'self'; connect-src 'self' https://evil.example")
  ).toEqual([
    "connect-src names https://evil.example, which is not in ALLOWED_HOSTS (scripts/egress-check.ts)",
  ])
})

test("any other directive naming an origin is refused", () => {
  expect(cspProblems("script-src 'self' cdn.example.com")).toEqual([
    "script-src names another origin (cdn.example.com); only connect-src may, and only for a provider or a model",
  ])
  expect(cspProblems("img-src *")).toEqual(["img-src allows any origin (*)"])
  expect(cspProblems("font-src https:")).toEqual([
    "font-src allows any origin (https:)",
  ])
})

test("local sources, nonces and hashes pass", () => {
  expect(
    cspProblems(
      "script-src 'self' 'unsafe-inline' 'nonce-abc' 'sha256-xyz'; img-src 'self' data: blob:; upgrade-insecure-requests"
    )
  ).toEqual([])
})

test("a request to a literal outside URL is refused, however it is made", () => {
  for (const code of [
    'fetch("https://telemetry.example/v1", { body })',
    "navigator.sendBeacon('https://t.example/e', data)",
    "new WebSocket(`wss://live.example/socket`)",
    'xhr.open("POST", "https://collect.example/")',
    'importScripts("https://cdn.example/lib.js")',
  ]) {
    expect(sourceProblems(code).length, code).toBe(1)
  }
})

test("a relative request passes", () => {
  expect(sourceProblems('fetch("/api.json"); fetch(url)')).toEqual([])
})

test("an element loading from another origin is refused", () => {
  expect(sourceProblems('<img src="https://pixel.example/p.gif" />')).toEqual([
    "<img> loads https://pixel.example/p.gif from another origin",
  ])
  expect(
    sourceProblems('<script src="//cdn.example/x.js"></script>').length
  ).toBe(1)
  expect(
    sourceProblems('<link rel="stylesheet" href="https://fonts.example/css" />')
      .length
  ).toBe(1)
})

test("a navigation link to another site is not a request", () => {
  expect(
    sourceProblems(
      '<Link href="https://github.com/x">repo</Link><a href="https://example.com">x</a>'
    )
  ).toEqual([])
})

test("next/script is refused", () => {
  expect(sourceProblems('import Script from "next/script"')).toEqual([
    "imports next/script; no third-party script runs on a page that holds mail",
  ])
})

test("a remote module, an off-origin form and a CSS url are refused", () => {
  expect(
    sourceProblems('await import("https://cdn.example/m.js")').length
  ).toBe(1)
  expect(
    sourceProblems('<form action="https://collect.example/" method="post">')
      .length
  ).toBe(1)
  expect(
    sourceProblems(".x { background: url(https://pixel.example/p.gif) }")
  ).toEqual([
    "a stylesheet loads https://pixel.example/p.gif from another origin",
  ])
  expect(sourceProblems('.x { background: url("/local.svg") }')).toEqual([])
})
