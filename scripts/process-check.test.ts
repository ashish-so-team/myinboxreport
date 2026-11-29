import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import {
  checked,
  evaluate,
  privateTraces,
  reviewsSection,
  reviewVendors,
  withoutComments,
  SENSITIVE,
  SENSITIVE_BOXES,
} from "./process-check"

const template = readFileSync(
  join(import.meta.dir, "../.github/pull_request_template.md"),
  "utf8"
)

const tick = (body: string, fragment: string) =>
  body.replace(
    new RegExp(
      `^- \\[ \\](.*${fragment.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`,
      "m"
    ),
    "- [x]$1"
  )

const HEAD = "b".repeat(40)

const footerLine = (name: string, vendor: string) =>
  `reviewer: ${name} · ${vendor} · some/model · base ${"a".repeat(40)} · head ${HEAD} · 20261129T120000Z`

function sensitiveBody(reviews: string[]): string {
  let body = tick(template, "**sensitive**")
  for (const f of SENSITIVE_BOXES) body = tick(body, f)
  return body.replace(/^## Reviews.*$/m, (h) => `${h}\n\n${reviews.join("\n")}`)
}

test("every box the gate requires is in the template", () => {
  for (const f of [
    ...SENSITIVE_BOXES,
    "**sensitive**",
    "**ordinary**",
    "mocked up and approved",
  ])
    expect(template, f).toContain(f)
})

test("the template itself carries nothing the gate refuses", () => {
  expect(privateTraces(template)).toEqual([])
})

test("the sensitive paths named in AGENTS.md are the ones the gate reads", () => {
  const agents = readFileSync(join(import.meta.dir, "../AGENTS.md"), "utf8")
  for (const p of [
    "packages/core/x.ts",
    "packages/source-gmail/src/sync.ts",
    "packages/store-sqlite/src/db.ts",
    "packages/model-anthropic/src/x.ts",
    "apps/bridge/main.ts",
    "apps/web/public/_headers",
    "apps/web/next.config.ts",
    "wrangler.jsonc",
    ".github/workflows/ci.yml",
    "scripts/egress-check.ts",
    "scripts/review.config.ts",
    ".agents/skills/adversarial-review/SKILL.md",
    ".github/pull_request_template.md",
    "AGENTS.md",
    "docs/architecture.md",
  ]) {
    expect(
      SENSITIVE.some((r) => r.test(p)),
      p
    ).toBe(true)
  }
  for (const p of ["apps/web/app/page.tsx", "README.md", "docs/other.md"])
    expect(
      SENSITIVE.some((r) => r.test(p)),
      p
    ).toBe(false)
  expect(agents).toContain("packages/source-*")
  expect(agents).toContain("apps/web/public/_headers")
})

test("a box counts only when the line starts with a tick", () => {
  expect(checked("- [x] **ordinary**", "**ordinary**")).toBe(true)
  expect(checked("text - [x] **ordinary**", "**ordinary**")).toBe(false)
  expect(checked("- [ ] **ordinary**", "**ordinary**")).toBe(false)
})

test("an ordinary PR touching no sensitive file passes", () => {
  expect(evaluate(tick(template, "**ordinary**"), ["README.md"])).toEqual([])
})

test("no class, or both, is refused", () => {
  expect(evaluate(template, ["README.md"])).toHaveLength(1)
  const both = tick(tick(template, "**ordinary**"), "**sensitive**")
  expect(evaluate(both, ["README.md"])[0]).toContain("both classes")
})

test("a sensitive file under an ordinary declaration is refused", () => {
  const problems = evaluate(tick(template, "**ordinary**"), [
    "packages/source-gmail/src/sync.ts",
  ])
  expect(problems[0]).toContain("not declared sensitive")
})

test("a sensitive PR with two reviews from two other vendors passes", () => {
  const body = sensitiveBody([
    footerLine("pi-muse", "meta"),
    "- fixed (abc123): …",
    footerLine("pi-kimi", "moonshot"),
  ])
  expect(evaluate(body, ["packages/core/x.ts"])).toEqual([])
})

test("one review, two from one vendor, or the builder's own, is refused", () => {
  for (const reviews of [
    [footerLine("pi-muse", "meta")],
    [footerLine("pi-muse", "meta"), footerLine("opencode-muse", "meta")],
    [footerLine("pi-muse", "meta"), footerLine("x", "anthropic")],
  ]) {
    const problems = evaluate(sensitiveBody(reviews), ["packages/core/x.ts"])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain("two reviews from two vendors")
  }
})

test("a footer inside an HTML comment does not count", () => {
  const body = sensitiveBody([
    `<!-- ${footerLine("pi-muse", "meta")} -->`,
    footerLine("pi-kimi", "moonshot"),
  ])
  expect(reviewVendors(reviewsSection(body))).toEqual(["moonshot"])
})

test("a footer in an unclosed comment does not count", () => {
  const body = sensitiveBody([
    footerLine("pi-kimi", "moonshot"),
    `<!-- never closed\n${footerLine("pi-muse", "meta")}`,
  ])
  expect(reviewVendors(reviewsSection(body))).toEqual(["moonshot"])
})

test("stripping comments leaves no comment opener behind", () => {
  expect(withoutComments("a<<!-- x -->!-- b -->c")).not.toContain("<!--")
  expect(withoutComments("a<!-- x -->b")).toBe("ab")
})

test("an unticked sensitive box is named", () => {
  const body = sensitiveBody([
    footerLine("pi-muse", "meta"),
    footerLine("pi-kimi", "moonshot"),
  ]).replace("- [x] Hostile fixtures", "- [ ] Hostile fixtures")
  expect(evaluate(body, ["packages/core/x.ts"])).toEqual([
    'sensitive checklist box unticked: "Hostile fixtures"',
  ])
})

test("a screen change needs the mockup box", () => {
  const body = tick(template, "**ordinary**")
  expect(evaluate(body, ["apps/web/app/page.tsx"])[0]).toContain("mocked up")
  expect(
    evaluate(tick(body, "mocked up and approved"), ["apps/web/app/page.tsx"])
  ).toEqual([])
})

test("links and trailers into a private workspace are refused", () => {
  expect(privateTraces("see https://claude.ai/code/session_123")).toHaveLength(
    1
  )
  expect(
    privateTraces("<!-- claude-projects-attribution: {} -->")
  ).toHaveLength(1)
  expect(privateTraces("fix\n\nClaude-Session: https://x")).toHaveLength(1)
  expect(privateTraces("_Requested by **someone**_")).toHaveLength(1)
  expect(privateTraces("https://www.notion.so/page-1")).toHaveLength(1)
  expect(
    privateTraces("fix\n\nCo-Authored-By: Claude <noreply@anthropic.com>")
  ).toEqual([])
})

test("a footer whose head is not a commit of this PR does not count", () => {
  const body = sensitiveBody([
    footerLine("pi-muse", "meta"),
    footerLine("pi-kimi", "moonshot"),
  ])
  const problems = evaluate(body, ["packages/core/x.ts"], () => false)
  expect(problems.some((p) => p.includes("not a commit of this PR"))).toBe(true)
  expect(problems.some((p) => p.includes("two reviews from two vendors"))).toBe(
    true
  )
})

test("a footer with a shortened head does not count", () => {
  const body = sensitiveBody([
    "reviewer: pi · meta · muse-spark · base c28d5b5b397e · head 0f7e796c138d · 20261129T000000Z",
    footerLine("pi-kimi", "moonshot"),
  ])
  expect(
    evaluate(body, ["packages/core/x.ts"]).some((p) =>
      p.includes("no full head commit")
    )
  ).toBe(true)
})

test("local paths, share links and tracker links are refused", () => {
  for (const text of [
    "wip on /Users/someone/projects/x",
    "copied from ~/notes/plan.md",
    "see https://claude.ai/share/abc",
    "tracked in https://linear.app/team/issue/X-1",
    "https://example.atlassian.net/browse/X-1",
  ])
    expect(privateTraces(text).length, text).toBe(1)
  expect(privateTraces("the path apps/web/public/_headers")).toEqual([])
})

test("a stylesheet change counts as a screen change", () => {
  const body = tick(template, "**ordinary**")
  expect(evaluate(body, ["apps/web/app/globals.css"])[0]).toContain("mocked up")
})
