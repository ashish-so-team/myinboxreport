import { expect, test } from "bun:test"

import { builder, defaults, reviewers } from "./review.config"
import {
  errorFromPiJson,
  footer,
  invocationFor,
  promptOnlyContext,
  reportFromFxJson,
  secretFiles,
  withoutFooters,
  pairProblems,
  reportFromOpencodeJson,
  reportFromPiJson,
} from "./review"
import { reviewVendors } from "./process-check"

const names = Object.keys(reviewers)

test("every reviewer names a CLI, a vendor and a model", () => {
  for (const [name, r] of Object.entries(reviewers)) {
    expect(r.cli, name).toMatch(/^(pi|opencode|fx)$/)
    expect(r.vendor.length, name).toBeGreaterThan(0)
    expect(r.model.length, name).toBeGreaterThan(0)
  }
})

test("the default pairs exist, span two vendors and leave out the builder", () => {
  for (const [kind, pair] of Object.entries(defaults)) {
    for (const n of pair) expect(names, kind).toContain(n)
    expect(pairProblems(pair), kind).toEqual([])
  }
  expect(defaults.sensitive).toHaveLength(2)
})

test("two reviewers from one vendor are refused", () => {
  expect(pairProblems(["pi-muse", "opencode-muse"])).toEqual([
    "reviewers share a vendor (meta, meta); pick two makers",
  ])
})

test("no configured reviewer is the builder's vendor", () => {
  for (const r of Object.values(reviewers)) expect(r.vendor).not.toBe(builder)
})

test("an unknown reviewer is named, not crashed on", () => {
  expect(pairProblems(["nope"])).toEqual(['unknown reviewer "nope"'])
})

test("pi gets file-reading tools and no shell", () => {
  const { cmd } = invocationFor(reviewers["pi-kimi"], "m", "PROMPT")
  const tools = cmd[cmd.indexOf("--tools") + 1]
  expect(tools).toBe("read,grep,find,ls")
  expect(tools).not.toContain("bash")
  expect(cmd).toContain("--no-session")
  expect(cmd).toContain("--no-mcp")
  expect(cmd).toContain("--no-extensions")
  expect(cmd.at(-1)).toBe("PROMPT")
})

test("opencode always runs the plan agent", () => {
  const { cmd } = invocationFor(reviewers["opencode-muse"], "m", "PROMPT")
  expect(cmd.slice(0, 4)).toEqual(["opencode", "run", "--agent", "plan"])
})

test("a --model override replaces the configured model", () => {
  const { cmd } = invocationFor(reviewers["pi-deepseek"], "openrouter/x/y", "P")
  expect(cmd).toContain("openrouter/x/y")
  expect(cmd).not.toContain(reviewers["pi-deepseek"].model)
})

test("pi's JSON stream yields the final assistant text, thinking left out", () => {
  const stream = [
    JSON.stringify({
      type: "turn_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "draft" }],
      },
    }),
    JSON.stringify({
      type: "agent_end",
      messages: [
        { role: "user", content: [{ type: "text", text: "prompt" }] },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "hmm" },
            { type: "text", text: "# Review" },
            { type: "text", text: "\nclean" },
          ],
        },
      ],
    }),
    "not json",
  ].join("\n")
  expect(reportFromPiJson(stream)).toBe("# Review\nclean")
})

test("opencode's JSON stream yields the text parts, never the tool trace", () => {
  const stream = [
    JSON.stringify({ type: "tool", part: { type: "tool", text: "git diff" } }),
    JSON.stringify({
      type: "text",
      part: { type: "text", text: "# Review\n" },
    }),
    JSON.stringify({ type: "text", part: { type: "text", text: "clean" } }),
  ].join("\n")
  expect(reportFromOpencodeJson(stream)).toBe("# Review\nclean")
})

test("the footer the runner writes is the one process-check counts", () => {
  const line = footer({
    name: "pi-kimi",
    vendor: "moonshot",
    model: "openrouter/moonshotai/kimi-k3",
    base: "a".repeat(40),
    head: "b".repeat(40),
    stamp: "20261129T120000Z",
  })
  expect(reviewVendors(line)).toEqual(["moonshot"])
})

test("a footer the model wrote itself is removed before the runner adds its own", () => {
  const report =
    "# Review\nclean\n\n---\nreviewer: pi · meta · muse-spark · base c28 · head 0f7 · 20261129T000000Z\n"
  expect(withoutFooters(report)).not.toContain("reviewer:")
  expect(withoutFooters(report)).toContain("# Review")
})

test("pi's stop on an error is named, not read as an empty report", () => {
  const stream = JSON.stringify({
    type: "agent_end",
    messages: [
      {
        role: "assistant",
        stopReason: "error",
        errorMessage: "402: This request requires more credits",
        content: [],
      },
    ],
  })
  expect(errorFromPiJson(stream)).toBe(
    "402: This request requires more credits"
  )
  expect(errorFromPiJson("not json")).toBeUndefined()
})

test("secrets and mail lying in the tree are found, wherever they sit", () => {
  expect(
    secretFiles([
      ".env",
      "apps/web/.env.local",
      "keys/deploy.pem",
      "export/inbox.mbox",
      "data/mail.sqlite",
      "credentials.json",
      ".env.example",
      "node_modules/x/.env",
      "apps/web/app/page.tsx",
    ])
  ).toEqual([
    ".env",
    "apps/web/.env.local",
    "keys/deploy.pem",
    "export/inbox.mbox",
    "data/mail.sqlite",
    "credentials.json",
  ])
})

test("fx asks before every action, saves nothing, and is given no tree", () => {
  const inv = invocationFor(reviewers["fx-kimi"], "moonshotai/kimi-k3", "P")
  expect(inv.cmd).toEqual([
    "fx",
    "ask",
    "--ask",
    "--no-save",
    "--json",
    "--model",
    "moonshotai/kimi-k3",
  ])
  expect(inv.cmd).not.toContain("--full-access")
  expect(inv.cmd).not.toContain("--auto")
  expect(inv.stdin).toBe(true)
  expect(inv.promptOnly).toBe(true)
})

test("fx's JSON yields the final response only", () => {
  expect(
    reportFromFxJson(
      JSON.stringify({ output: "thinking… # Review", final_output: "# Review" })
    )
  ).toBe("# Review")
  expect(reportFromFxJson("not json")).toBe("")
})

test("a prompt-only review carries the rules, the diff and every changed file", () => {
  const text = promptOnlyContext({
    rules: [{ path: "AGENTS.md", text: "rules" }],
    diff: "+added",
    files: [
      { path: "a.ts", text: "const a = 1" },
      { path: "gone.ts", text: undefined },
    ],
  })
  expect(text).toContain('<file path="AGENTS.md">\nrules\n</file>')
  expect(text).toContain("+added")
  expect(text).toContain('<file path="a.ts">\nconst a = 1\n</file>')
  expect(text).toContain('<file path="gone.ts" deleted />')
})
