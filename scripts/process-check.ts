#!/usr/bin/env bun
/**
 * The mechanical half of the review rules in AGENTS.md.
 *
 * A PR declares itself **sensitive** or **ordinary** and fills the template's
 * checklist. This checks the declaration against the files touched, refuses
 * a sensitive PR with an unticked box or without two reviews from two
 * vendors, and refuses a PR description or commit message that links a
 * private workspace. Judgment stays at review; this catches the step that
 * was skipped rather than argued. The pure parts are tested in
 * scripts/process-check.test.ts.
 *
 *   bun scripts/process-check.ts --body pr.md --base origin/main   # locally
 */

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

import { builder } from "./review.config"

/**
 * Everything that reads, stores or sends mail, a token or a key, decides
 * where a request may go, or defines what a review is: the threat model,
 * the checklist, the reviewers, the template and the gate itself, so the
 * rules cannot be weakened by an ordinary PR. Kept identical to the
 * list in AGENTS.md. A comment-only touch still counts: the gate reads
 * paths, and the PR argues the checklist rather than skips it.
 */
export const SENSITIVE: readonly RegExp[] = [
  /^packages\/core\//,
  /^packages\/source-[^/]+\//,
  /^packages\/store-[^/]+\//,
  /^packages\/model-[^/]+\//,
  /^apps\/bridge\//,
  /^apps\/web\/public\/_headers$/,
  /^apps\/web\/next\.config\.ts$/,
  /^wrangler\.jsonc$/,
  /^\.github\/workflows\//,
  /^\.github\/pull_request_template\.md$/,
  /^scripts\//,
  /^\.agents\//,
  /^AGENTS\.md$/,
  /^docs\/architecture\.md$/,
]

/** The boxes a sensitive PR must tick, matched on a distinctive fragment of each. */
export const SENSITIVE_BOXES = [
  "maps to a test",
  "Hostile fixtures",
  "only to the provider and the model",
  "Two adversarial reviews",
  "Docs that describe what exists",
] as const

/**
 * A ticked box is a line that *starts* with "- [x]" and names the fragment,
 * so the same words quoted in prose or a code block cannot tick it.
 */
export function checked(body: string, fragment: string): boolean {
  const escaped = fragment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(`^\\s*- \\[[xX]\\][^\\n]*${escaped}`, "im").test(body)
}

/**
 * The text a reader sees: HTML comments removed until none is left, and an
 * unclosed one removed to the end, as GitHub hides it. A footer hidden in a
 * comment must not count as a review.
 */
export function withoutComments(text: string): string {
  let previous: string
  let current = text
  do {
    previous = current
    current = current.replace(/<!--[\s\S]*?-->/g, "")
  } while (current !== previous)
  return current.replace(/<!--[\s\S]*$/, "")
}

/** The Reviews section, without HTML comments, up to the next heading the template owns. */
export function reviewsSection(body: string): string {
  const stripped = withoutComments(body)
  const start = stripped.search(/^## Reviews/m)
  if (start === -1) return ""
  const rest = stripped.slice(start)
  const next = rest.slice(3).search(/^## (What|Why|Class|Checklist|Walked)\b/m)
  return next === -1 ? rest : rest.slice(0, next + 3)
}

/** Every `reviewer:` footer (the line scripts/review.ts writes) in a section. */
export function reviewFooters(
  section: string
): { vendor: string; head?: string }[] {
  return [...section.matchAll(/^reviewer: \S+ · (\S+) · \S[^\n]*$/gm)].map(
    (m) => ({
      vendor: m[1]!,
      head: / · head ([0-9a-f]{40}) · /.exec(m[0])?.[1],
    })
  )
}

/** The vendor of every footer in a section. */
export function reviewVendors(section: string): string[] {
  return reviewFooters(section).map((f) => f.vendor)
}

/**
 * Links and trailers that point into a private workspace. A public
 * repository's history records what changed and why, not where the
 * conversation about it happened.
 */
export const PRIVATE_TRACES: readonly { pattern: RegExp; what: string }[] = [
  {
    pattern: /https?:\/\/claude\.ai\/code\/\S+/i,
    what: "a claude.ai session or project link",
  },
  {
    pattern: /claude-projects-attribution/i,
    what: "a hidden attribution comment",
  },
  { pattern: /^Claude-Session:/im, what: "a Claude-Session trailer" },
  { pattern: /^_?Requested by\b/im, what: 'a "Requested by" line' },
  {
    pattern: /https?:\/\/claude\.ai\/(?:share|chat|project)\/\S+/i,
    what: "a claude.ai share or chat link",
  },
  {
    pattern: /(?:^|[\s(`"'])(?:\/Users\/[^/\s]+|\/home\/[^/\s]+|~)\/\S/m,
    what: "a local path",
  },
  {
    pattern:
      /https?:\/\/(?:linear\.app|[\w-]+\.atlassian\.net|app\.shortcut\.com)\/\S+/i,
    what: "a task-tracker link",
  },
  {
    pattern: /https?:\/\/(?:www\.|app\.)?notion\.(?:so|com)\/\S+/i,
    what: "a Notion link",
  },
]

export function privateTraces(text: string): string[] {
  return PRIVATE_TRACES.filter(({ pattern }) => pattern.test(text)).map(
    ({ what }) => what
  )
}

/**
 * `isPrCommit` answers whether a footer's head is a commit of this PR, so a
 * footer copied from another PR, or typed by hand with a made-up commit,
 * counts for nothing. A review of an earlier commit of the same PR still
 * counts: fixes after a review are re-verified, not re-reviewed.
 */
export function evaluate(
  body: string,
  files: readonly string[],
  isPrCommit: (sha: string) => boolean = () => true
): string[] {
  const problems: string[] = []
  const sensitive = files.filter((f) => SENSITIVE.some((p) => p.test(f)))
  const declaredSensitive = checked(body, "**sensitive**")
  const declaredOrdinary = checked(body, "**ordinary**")

  if (declaredSensitive === declaredOrdinary) {
    problems.push(
      declaredSensitive
        ? "both classes are ticked; a PR declares exactly one"
        : "no class declared; tick **sensitive** or **ordinary** in the PR description"
    )
  }
  if (sensitive.length > 0 && !declaredSensitive) {
    problems.push(
      `touches sensitive files but is not declared sensitive:\n    ${sensitive.join("\n    ")}`
    )
  }
  if (declaredSensitive) {
    for (const fragment of SENSITIVE_BOXES) {
      if (!checked(body, fragment))
        problems.push(`sensitive checklist box unticked: "${fragment}"`)
    }
    const footers = reviewFooters(reviewsSection(body))
    for (const f of footers) {
      if (!f.head || !isPrCommit(f.head))
        problems.push(
          `a 'reviewer:' footer (${f.vendor}) names ${f.head ? `head ${f.head.slice(0, 12)}, which is not a commit of this PR` : "no full head commit"}; paste the line scripts/review.ts wrote for this PR`
        )
    }
    const vendors = footers
      .filter((f) => f.head && isPrCommit(f.head))
      .map((f) => f.vendor)
    const others = new Set(vendors.filter((v) => v !== builder))
    if (others.size < 2) {
      problems.push(
        `a sensitive PR needs two reviews from two vendors other than the builder's (${builder}); '## Reviews' names ${vendors.length} footer(s) from ${others.size} such vendor(s). Paste each review's one-line 'reviewer: …' footer, then its findings, never the report`
      )
    }
  }
  const touchesScreen = files.some((f) =>
    /^apps\/web\/(app|components)\/.*\.(tsx|css)$/.test(f)
  )
  if (touchesScreen && !checked(body, "mocked up and approved")) {
    problems.push(
      "changes a screen but the 'mocked up and approved' box is unticked; a fix inside an existing shape writes 'no new shape' under '## Walked' and ticks it"
    )
  }
  for (const what of privateTraces(body)) {
    problems.push(`the description carries ${what}; take it out`)
  }
  return problems
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim()
}

function main() {
  const argv = process.argv.slice(2)
  const arg = (name: string) => {
    const i = argv.indexOf(name)
    return i === -1 ? undefined : argv[i + 1]
  }
  const inCi = process.env.GITHUB_ACTIONS === "true"

  let body: string
  const bodyFile = arg("--body")
  if (bodyFile) body = readFileSync(bodyFile, "utf8")
  else if (process.env.GITHUB_EVENT_PATH) {
    const event = JSON.parse(
      readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")
    ) as { pull_request?: { body?: string | null } }
    if (!event.pull_request) {
      console.error(
        "process-check: not a pull request event; refusing rather than passing"
      )
      process.exit(1)
    }
    body = event.pull_request.body ?? ""
  } else if (inCi) {
    console.error(
      "process-check: in CI without a pull request event; refusing rather than passing"
    )
    process.exit(1)
  } else {
    console.log("process-check: not a pull request; nothing to check")
    return
  }

  const base = arg("--base") ?? process.env.PR_BASE_SHA
  if (!base) {
    if (inCi) {
      console.error(
        "process-check: no base commit to diff against; refusing rather than passing"
      )
      process.exit(1)
    }
    console.log("process-check: no base to diff against; nothing to check")
    return
  }
  /** A ref, never a shell string: verified, then passed as an argument. */
  git("rev-parse", "--verify", `${base}^{commit}`)
  const files = git("diff", "--name-only", `${base}...HEAD`)
    .split("\n")
    .filter(Boolean)
  const messages = git("log", "--format=%B%x00", `${base}..HEAD`)
    .split("\0")
    .map((m) => m.trim())
    .filter(Boolean)

  /** A commit reachable from HEAD and not from the base: one of this PR's. */
  const prCommits = new Set(
    git("rev-list", `${base}..HEAD`).split("\n").filter(Boolean)
  )
  const problems = evaluate(body, files, (sha) => prCommits.has(sha))
  messages.forEach((message) => {
    for (const what of privateTraces(message)) {
      problems.push(
        `the commit "${message.split("\n")[0]}" carries ${what}; reword it before merge`
      )
    }
  })

  if (problems.length > 0) {
    console.error(
      "process-check: the PR does not meet the review rules in AGENTS.md\n"
    )
    for (const p of problems) console.error(`  ✖ ${p}`)
    console.error(
      "\nIf a rule is wrong for this PR, say so in the description and tick the box with the reason."
    )
    process.exit(1)
  }
  const count = files.filter((f) => SENSITIVE.some((p) => p.test(f))).length
  console.log(
    `process-check: ok (${checked(body, "**sensitive**") ? "sensitive" : "ordinary"}, ${files.length} files${count ? `, ${count} sensitive` : ""})`
  )
}

if (import.meta.main) main()
