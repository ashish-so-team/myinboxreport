#!/usr/bin/env bun
/**
 * Mail goes only where the person sent it (AGENTS.md, rule 5). This holds
 * the line a generic scanner cannot know about:
 *
 * - the Content-Security-Policy in apps/web/public/_headers names no host
 *   but those in ALLOWED_HOSTS, and only under connect-src: no third-party
 *   script, style, font, image or frame, ever;
 * - no source file makes a request (fetch, XMLHttpRequest, WebSocket,
 *   EventSource, sendBeacon, importScripts) to a literal URL outside
 *   ALLOWED_HOSTS;
 * - no source file loads a script, stylesheet, image or frame from another
 *   origin, and nothing imports `next/script`.
 *
 * The browser enforces the CSP; this keeps the CSP and the code honest
 * with each other. The PR that adds a mail source or a model adds its host
 * here and to connect-src, and nothing else. Pure parts are tested in
 * scripts/egress-check.test.ts.
 *
 *   bun scripts/egress-check.ts
 */

import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

/** Hosts a page may send a request to. Each one is a provider or a model the person chooses. */
export const ALLOWED_HOSTS: readonly string[] = []

/** CSP source expressions that name no other origin. */
const LOCAL_SOURCES = new Set([
  "'self'",
  "'none'",
  "'unsafe-inline'",
  "'unsafe-eval'",
  "'strict-dynamic'",
  "'wasm-unsafe-eval'",
  "data:",
  "blob:",
])

function hostOf(source: string): string | undefined {
  if (/^'nonce-|^'sha(256|384|512)-/.test(source)) return undefined
  if (LOCAL_SOURCES.has(source)) return undefined
  try {
    return new URL(source.includes("://") ? source : `https://${source}`)
      .hostname
  } catch {
    return source
  }
}

/** Every origin a CSP lets the page reach, and the problems with it. */
export function cspProblems(policy: string): string[] {
  const problems: string[] = []
  for (const directive of policy.split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/)
    if (!name) continue
    for (const source of sources) {
      if (source === "*" || source === "https:" || source === "http:") {
        problems.push(`${name} allows any origin (${source})`)
        continue
      }
      const host = hostOf(source)
      if (host === undefined) continue
      if (name !== "connect-src") {
        problems.push(
          `${name} names another origin (${source}); only connect-src may, and only for a provider or a model`
        )
      } else if (!ALLOWED_HOSTS.includes(host)) {
        problems.push(
          `connect-src names ${source}, which is not in ALLOWED_HOSTS (scripts/egress-check.ts)`
        )
      }
    }
  }
  return problems
}

const REQUEST =
  /\b(?:fetch|sendBeacon|importScripts|import|new\s+(?:WebSocket|EventSource|Worker|SharedWorker)|\.open)\s*\(\s*(?:["'`][A-Z]+["'`]\s*,\s*)?["'`]((?:https?|wss?):\/\/[^"'`\s]+)/g
const ELEMENT =
  /<(script|link|img|iframe|source|video|audio|embed|object|form)\b[^>]*?\b(?:src|href|data|srcSet|action)\s*=\s*\{?\s*["'`]((?:https?:)?\/\/[^"'`\s]+)/gi

/** What one source file reaches outside the page's own origin, and is not allowed to. */
export function sourceProblems(text: string): string[] {
  const problems: string[] = []
  for (const m of text.matchAll(REQUEST)) {
    const host = new URL(m[1]!.replace(/^ws/, "http")).hostname
    if (!ALLOWED_HOSTS.includes(host))
      problems.push(`requests ${m[1]}, which is not in ALLOWED_HOSTS`)
  }
  for (const m of text.matchAll(ELEMENT)) {
    if (
      m[1]!.toLowerCase() === "link" &&
      !/rel\s*=\s*["']?(stylesheet|preload|modulepreload|prefetch|preconnect|dns-prefetch|icon|manifest)/i.test(
        m[0]
      )
    )
      continue
    problems.push(`<${m[1]}> loads ${m[2]} from another origin`)
  }
  for (const m of text.matchAll(/url\(\s*["']?((?:https?:)?\/\/[^"')\s]+)/gi))
    problems.push(`a stylesheet loads ${m[1]} from another origin`)
  if (/from\s+["']next\/script["']/.test(text))
    problems.push(
      "imports next/script; no third-party script runs on a page that holds mail"
    )
  return problems
}

const SOURCE_ROOTS = ["apps", "packages"]
const SKIP = new Set(["node_modules", ".next", "out", "dist", ".turbo"])
const CODE = /\.(ts|tsx|js|jsx|mjs|html|css)$/
/** Tests carry hostile URLs on purpose. */
const TEST = /\.test\.(ts|tsx)$/

function walk(dir: string): string[] {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return []
  }
  return names.flatMap((name) => {
    if (SKIP.has(name)) return []
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })
}

function main() {
  const root = join(import.meta.dir, "..")
  const problems: string[] = []

  const headers = readFileSync(join(root, "apps/web/public/_headers"), "utf8")
  const policies = [
    ...headers.matchAll(/^\s*Content-Security-Policy:\s*(.+)$/gm),
  ]
  if (policies.length === 0)
    problems.push("apps/web/public/_headers: no Content-Security-Policy")
  for (const p of policies)
    for (const problem of cspProblems(p[1]!))
      problems.push(`apps/web/public/_headers: ${problem}`)

  for (const file of SOURCE_ROOTS.flatMap((r) => walk(join(root, r)))) {
    if (!CODE.test(file) || TEST.test(file)) continue
    for (const problem of sourceProblems(readFileSync(file, "utf8")))
      problems.push(`${relative(root, file)}: ${problem}`)
  }

  if (problems.length > 0) {
    console.error(
      "egress-check: a page could reach somewhere the person did not choose\n"
    )
    for (const p of problems) console.error(`  ✖ ${p}`)
    process.exit(1)
  }
  console.log(
    `egress-check: ok (${ALLOWED_HOSTS.length ? ALLOWED_HOSTS.join(", ") : "no outside hosts"})`
  )
}

if (import.meta.main) main()
