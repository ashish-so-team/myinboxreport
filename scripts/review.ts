#!/usr/bin/env bun
/**
 * Run one adversarial review through another vendor's CLI, read-only,
 * against a pinned revision, and keep the report out of git.
 * See .agents/skills/external-review.
 *
 *   bun scripts/review.ts <reviewer> [--base <ref>] [--model <m>] [--focus <text>] [--dry-run] [--allow-dirty]
 *   bun scripts/review.ts --list
 *   bun scripts/review.ts --pair sensitive|ordinary
 *
 * Reviewers and models live in scripts/review.config.ts. The pure parts are
 * exported for scripts/review.test.ts.
 */

import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  builder,
  defaults,
  reviewers,
  type Reviewer,
  type ReviewerName,
} from "./review.config"

/** Reviews come from different vendors, none of them the builder's. */
export function pairProblems(names: readonly string[]): string[] {
  const problems: string[] = []
  const vendors = names.map(
    (n) => (reviewers as Record<string, Reviewer>)[n]?.vendor
  )
  names.forEach((n, i) => {
    if (vendors[i] === undefined) problems.push(`unknown reviewer "${n}"`)
    else if (vendors[i] === builder)
      problems.push(`"${n}" is the builder's own vendor (${builder})`)
  })
  const named = vendors.filter((v): v is Reviewer["vendor"] => v !== undefined)
  if (named.length > 1 && new Set(named).size < named.length) {
    problems.push(
      `reviewers share a vendor (${named.join(", ")}); pick two makers`
    )
  }
  return problems
}

export type Invocation = {
  cmd: string[]
  /** How the report is recovered from what the CLI prints. */
  output: "pi-json" | "opencode-json" | "fx-json"
  /** The prompt goes on stdin rather than as an argument. */
  stdin?: boolean
  /** Runs from an empty folder and is given the code in the prompt, never the tree. */
  promptOnly?: boolean
}

/**
 * How each CLI runs a review read-only. Nothing here may grant a write: pi
 * gets file-reading tools and no shell (a shell is a write tool whatever the
 * prompt says), and no MCP server or extension, which `--tools` alone
 * keeps; opencode runs its `plan` agent, which `main` checks exists before
 * running. fx has no read-only mode, so it gets no tree to read: it runs in
 * `--ask` mode (with no terminal, nothing that asks is approved) from an
 * empty folder, with the diff and the files in the prompt.
 */
export function invocationFor(
  reviewer: Reviewer,
  model: string,
  prompt: string
): Invocation {
  switch (reviewer.cli) {
    case "pi":
      return {
        cmd: [
          "pi",
          "-p",
          "--no-session",
          "--mode",
          "json",
          "--tools",
          "read,grep,find,ls",
          /** `--tools` keeps MCP and extension tools unless told otherwise. */
          "--no-mcp",
          "--no-extensions",
          "--model",
          model,
          prompt,
        ],
        output: "pi-json",
      }
    case "opencode":
      return {
        cmd: [
          "opencode",
          "run",
          "--agent",
          "plan",
          "--format",
          "json",
          "-m",
          model,
          prompt,
        ],
        output: "opencode-json",
      }
    case "fx":
      return {
        cmd: ["fx", "ask", "--ask", "--no-save", "--json", "--model", model],
        output: "fx-json",
        stdin: true,
        promptOnly: true,
      }
  }
}

/** fx `--json`: the completed final response only. */
export function reportFromFxJson(stdout: string): string {
  try {
    const result = JSON.parse(stdout) as { final_output?: string }
    return result.final_output ?? ""
  } catch {
    return ""
  }
}

/** The most a prompt-only review may carry; past it, use a reviewer that reads the tree. */
export const PROMPT_ONLY_LIMIT = 600_000

/**
 * What a prompt-only reviewer is given in place of the tree: the rules,
 * the diff, and every changed file as it is at the head.
 */
export function promptOnlyContext(parts: {
  rules: { path: string; text: string }[]
  diff: string
  files: { path: string; text: string | undefined }[]
}): string {
  const block = (path: string, text: string) =>
    `<file path="${path}">\n${text}\n</file>`
  return [
    "You have no tools and no repository. Everything you may read is below. Do not ask to run anything.",
    "",
    "## The rules",
    ...parts.rules.map((r) => block(r.path, r.text)),
    "",
    "## The diff",
    "```diff",
    parts.diff,
    "```",
    "",
    "## The changed files at the head",
    ...parts.files.map((f) =>
      f.text === undefined
        ? `<file path="${f.path}" deleted />`
        : block(f.path, f.text)
    ),
  ].join("\n")
}

/** A line in a model's report that imitates the runner's footer. Only the runner writes one. */
export function withoutFooters(report: string): string {
  return report.replace(/^\s*reviewer:.*$/gim, "").trimEnd()
}

/** pi `--mode json`: the error a run stopped on, so a 402 is named rather than hidden. */
export function errorFromPiJson(stdout: string): string | undefined {
  let error: string | undefined
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue
    try {
      const event = JSON.parse(line) as {
        stopReason?: string
        errorMessage?: string
        message?: { stopReason?: string; errorMessage?: string }
        messages?: { stopReason?: string; errorMessage?: string }[]
      }
      for (const m of [event, event.message, ...(event.messages ?? [])]) {
        if (m?.stopReason === "error" && m.errorMessage) error = m.errorMessage
      }
    } catch {
      /** Not an event line. */
    }
  }
  return error
}

/** pi `--mode json`: the final assistant message's text, thinking left out. */
export function reportFromPiJson(stdout: string): string {
  let last = ""
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue
    try {
      const event = JSON.parse(line) as {
        type?: string
        messages?: {
          role: string
          content: { type: string; text?: string }[]
        }[]
      }
      if (event.type !== "agent_end" || !event.messages) continue
      const assistant = [...event.messages]
        .reverse()
        .find((m) => m.role === "assistant")
      last =
        assistant?.content
          .filter((c) => c.type === "text" && c.text)
          .map((c) => c.text)
          .join("") ?? ""
    } catch {
      /** Not an event line. */
    }
  }
  return last
}

/** opencode `--format json`: one event per line; the report is the text parts, never the tool trace. */
export function reportFromOpencodeJson(stdout: string): string {
  const parts: string[] = []
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue
    try {
      const event = JSON.parse(line) as {
        type?: string
        part?: { type?: string; text?: string }
      }
      if (
        event.type === "text" &&
        event.part?.type === "text" &&
        event.part.text
      )
        parts.push(event.part.text)
    } catch {
      /** Not an event line. */
    }
  }
  return parts.join("")
}

/** The one line of a report that goes on the PR. `scripts/process-check.ts` counts these. */
export function footer(f: {
  name: string
  vendor: string
  model: string
  base: string
  head: string
  stamp: string
}): string {
  return `reviewer: ${f.name} · ${f.vendor} · ${f.model} · base ${f.base} · head ${f.head} · ${f.stamp}`
}

/** Files that look like secrets or a person's mail, wherever they sit in the tree. */
export function secretFiles(paths: readonly string[]): string[] {
  return paths.filter(
    (p) =>
      !/(^|\/)node_modules\//.test(p) &&
      /(^|\/)(\.env(\..*)?|[^/]*\.(pem|key|p12|pfx|sqlite3?|db|mbox|eml)|credentials[^/]*\.json|id_(rsa|ed25519)[^/]*)$/i.test(
        p
      ) &&
      !/(^|\/)\.env\.example$/i.test(p)
  )
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
}

function main() {
  const argv = process.argv.slice(2)
  /** A flag that takes a value refuses a missing one, or another flag in its place. */
  const arg = (name: string) => {
    const i = argv.indexOf(name)
    if (i === -1) return undefined
    const value = argv[i + 1]
    if (value === undefined || value.startsWith("--")) {
      console.error(`✖ ${name} needs a value`)
      process.exit(2)
    }
    return value
  }
  const flag = (name: string) => argv.includes(name)
  const root = git(process.cwd(), "rev-parse", "--show-toplevel")

  if (flag("--list")) {
    console.log(`builder: ${builder}\n`)
    for (const [name, r] of Object.entries(reviewers)) {
      console.log(
        `${name.padEnd(15)} ${r.cli.padEnd(9)} ${r.vendor.padEnd(9)} ${r.model}`
      )
      if ("note" in r && r.note) console.log(`${" ".repeat(16)}${r.note}`)
    }
    console.log(`\ndefaults: ${JSON.stringify(defaults)}`)
    return
  }
  const pair = arg("--pair")
  if (pair) {
    const names = (defaults as Record<string, readonly string[]>)[pair] ?? []
    const problems = pairProblems(names)
    console.log(`${pair}: ${names.join(" + ") || "(none configured)"}`)
    for (const p of problems) console.error(`  ✖ ${p}`)
    process.exit(problems.length ? 1 : 0)
  }

  const name = argv[0] as ReviewerName | undefined
  const reviewer = name
    ? (reviewers as Record<string, Reviewer>)[name]
    : undefined
  if (!name || !reviewer) {
    console.error(
      `usage: bun scripts/review.ts <${Object.keys(reviewers).join("|")}> [--base ref] [--model m] [--focus text] [--dry-run] [--allow-dirty]`
    )
    process.exit(2)
  }
  const problems = pairProblems([name])
  if (problems.length) {
    for (const p of problems) console.error(`✖ ${p}`)
    process.exit(2)
  }

  /**
   * The reviewer reads files from the worktree, so the worktree must be the
   * commit under review: a dirty tree would have it read one thing while
   * the diff says another.
   */
  /**
   * The reviewer can read any file under the root and sends what it reads
   * to its provider, so a secret lying in the tree, tracked or not, stops
   * the run. No flag overrides this: move the file out first.
   */
  const secrets = secretFiles(
    git(root, "ls-files", "--others", "--cached", "--exclude-standard")
      .split("\n")
      .concat(
        git(
          root,
          "ls-files",
          "--others",
          "--ignored",
          "--exclude-standard"
        ).split("\n")
      )
  )
  if (secrets.length > 0) {
    console.error(
      `✖ the reviewer would read and send these to its provider; move them out of the repository first:\n    ${secrets.join("\n    ")}`
    )
    process.exit(2)
  }
  const dirty = git(root, "status", "--porcelain", "--untracked-files=no")
  if (dirty && !flag("--allow-dirty")) {
    console.error(
      "✖ the worktree has uncommitted changes; commit or stash them so the reviewer reads the revision it is told about (or pass --allow-dirty and say so on the PR)"
    )
    process.exit(2)
  }
  git(root, "fetch", "-q", "origin")
  const baseRef = arg("--base") ?? "origin/main"
  const base = git(root, "rev-parse", "--verify", `${baseRef}^{commit}`)
  const head = git(root, "rev-parse", "--verify", "HEAD^{commit}")
  const branch = git(root, "branch", "--show-current") || head.slice(0, 12)
  const range = `${base}...${head}`
  const files = git(root, "diff", "--name-only", range)
    .split("\n")
    .filter(Boolean)
  if (files.length === 0) {
    console.error(`nothing to review: no changes in ${baseRef}...HEAD`)
    process.exit(1)
  }

  const model = arg("--model") ?? reviewer.model
  const focus = arg("--focus")
  const checklist = readFileSync(
    join(root, ".agents/skills/adversarial-review/SKILL.md"),
    "utf8"
  ).replace(/^---[\s\S]*?---\n/, "")
  const prompt = [
    "You are an adversarial reviewer for the repository in the current directory.",
    `Review exactly the diff \`git diff ${range}\` (${files.length} files): branch \`${branch}\` at ${head.slice(0, 12)} against \`${baseRef}\` at ${base.slice(0, 12)}. The worktree is at ${head.slice(0, 12)}.`,
    "Read AGENTS.md, then docs/architecture.md, then any plan in docs/ the diff implements, then the changed files in full.",
    "Do NOT edit any file. Report only. Write the report as Markdown, nothing else.",
    ...(focus
      ? [
          "",
          `Where to spend most of your attention (the checklist still runs over the whole diff): ${focus}`,
        ]
      : []),
    "",
    "The checklist you must run, heading by heading:",
    "",
    checklist,
  ].join("\n")

  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z")
  const out = join(
    root,
    ".reviews",
    `${branch.replace(/\//g, "-")}-${name}-${stamp}.md`
  )
  let { cmd, output, stdin, promptOnly } = invocationFor(
    reviewer,
    model,
    prompt
  )
  let fullPrompt = prompt
  if (promptOnly) {
    const show = (path: string) => {
      try {
        return git(root, "show", `${head}:${path}`)
      } catch {
        return undefined
      }
    }
    fullPrompt = [
      prompt.replace(
        "You are an adversarial reviewer for the repository in the current directory.",
        "You are an adversarial reviewer. The repository is not on disk for you; its rules, the diff and the changed files follow the checklist."
      ),
      "",
      promptOnlyContext({
        rules: ["AGENTS.md", "docs/architecture.md"].flatMap((path) => {
          const text = show(path)
          return text === undefined ? [] : [{ path, text }]
        }),
        diff: git(root, "diff", range),
        files: files.map((path) => ({ path, text: show(path) })),
      }),
    ].join("\n")
    if (fullPrompt.length > PROMPT_ONLY_LIMIT) {
      console.error(
        `✖ the diff and files come to ${fullPrompt.length} characters, over ${PROMPT_ONLY_LIMIT}; use a reviewer that reads the tree (pi or opencode), or split the PR`
      )
      process.exit(2)
    }
  }

  if (flag("--dry-run")) {
    console.log(
      `${name} (${reviewer.vendor}, ${model}) on ${baseRef}@${base.slice(0, 12)}...${head.slice(0, 12)}, ${files.length} files → ${out}`
    )
    console.log(cmd.map((c) => (c === prompt ? "<prompt>" : c)).join(" "))
    return
  }

  /** opencode: refuse rather than fall back to an agent that may write. */
  if (reviewer.cli === "opencode") {
    const agents =
      spawnSync("opencode", ["agent", "list"], { encoding: "utf8" }).stdout ??
      ""
    if (!/^plan\b/m.test(agents)) {
      console.error(
        "✖ opencode has no `plan` agent configured; not running a reviewer that could write"
      )
      process.exit(2)
    }
  }

  mkdirSync(join(root, ".reviews"), { recursive: true })
  console.error(
    `review: ${name} (${reviewer.vendor}, ${model}) on ${range} → ${out}`
  )
  /** A prompt-only reviewer starts in an empty folder, away from the tree. */
  const cwd = promptOnly ? mkdtempSync(join(tmpdir(), "review-")) : root
  const result = spawnSync(cmd[0]!, cmd.slice(1), {
    cwd,
    encoding: "utf8",
    input: stdin ? fullPrompt : undefined,
    stdio: [stdin ? "pipe" : "ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  })
  const failure =
    output === "pi-json" ? errorFromPiJson(result.stdout) : undefined
  if (failure) {
    console.error(`✖ ${name} stopped on an error: ${failure}`)
    process.exit(1)
  }
  if (result.status !== 0) {
    console.error(`${name} exited ${result.status}`)
    process.exit(result.status ?? 1)
  }
  const report = withoutFooters(
    output === "pi-json"
      ? reportFromPiJson(result.stdout)
      : output === "fx-json"
        ? reportFromFxJson(result.stdout)
        : reportFromOpencodeJson(result.stdout)
  )
  /** A reviewer that said nothing is a failed review, never a clean one. */
  if (report.trim().length < 200) {
    console.error(
      `✖ ${name} produced no report (${report.trim().length} characters); nothing written`
    )
    process.exit(1)
  }
  const line = footer({
    name,
    vendor: reviewer.vendor,
    model,
    base,
    head,
    stamp,
  })
  writeFileSync(out, `${report}\n\n---\n${line}\n`)
  console.log(`${report}\n\n---\n${line}`)
}

if (import.meta.main) main()
