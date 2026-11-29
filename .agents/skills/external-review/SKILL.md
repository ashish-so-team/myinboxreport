---
name: external-review
description: Run the adversarial review through a model from another vendor, using a CLI on this machine, read-only, pinned to a commit, and keep the report out of git. Use when a PR needs its reviews, or a second opinion on a sensitive change is worth a run.
---

# External review

A builder reviewing its own work, or a second model from the same family,
mostly agrees with itself. So reviews here come from **other vendors'
models**, each running the same checklist
(`.agents/skills/adversarial-review`) through a CLI in a mode that cannot
write.

## When to run one

| The PR is…                                             | Reviews                                                |
| ------------------------------------------------------ | ------------------------------------------------------ |
| **sensitive** (the paths in `AGENTS.md`)               | two, from two different vendors, neither the builder's |
| **ordinary**, and more than ~300 changed lines of code | one                                                    |
| **ordinary**, smaller, or documentation only           | none                                                   |

Run a review **once, when the PR is complete and green**: after the
verification loop passes and the description is written, before asking for
merge. A review of a half-built branch finds half-built things, and a review
per push is noise. After fixing the findings, re-verify those fixes yourself
rather than running the whole review again.

For a plan opened as a draft PR before code, run one review against the plan
commit: it is cheaper to change a plan than code.

## The reviewers

They live in [`scripts/review.config.ts`](../../../scripts/review.config.ts),
typed, never in the runner:

| Name            | Model                                        | Vendor   |
| --------------- | -------------------------------------------- | -------- |
| `pi-muse`       | Muse Spark 1.3, contributor tier             | Meta     |
| `pi-kimi`       | Kimi K3                                      | Moonshot |
| `pi-deepseek`   | DeepSeek V4.1 Flash                          | DeepSeek |
| `fx-kimi`       | Kimi K3, through fx                          | Moonshot |
| `fx-muse`       | Muse Spark 1.3, contributor tier, through fx | Meta     |
| `opencode-muse` | Muse Spark 1.3, opencode's free tier         | Meta     |

The default pair for a sensitive PR is `pi-muse` and `pi-kimi`; an ordinary
PR's one review is `pi-muse`. `bun scripts/review.ts --pair sensitive`
checks the pair, and `bun test scripts` checks every entry. Edit the file
as models change.

The `pi` entries go through OpenRouter. The `fx` entries use fx's own
gateway credits, which helps when OpenRouter's are spent. `opencode-muse` needs no account. Each CLI runs read-only:

| CLI        | Runs as                                                                                                                                                                                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pi`       | `pi -p --no-session --tools read,grep,find,ls --no-mcp --no-extensions`: no shell, since a shell can write whatever the prompt says, and no MCP server or extension, which `--tools` alone would keep                                                                   |
| `opencode` | `opencode run --agent plan`; the runner refuses to start if no `plan` agent is configured                                                                                                                                                                               |
| `fx`       | `fx ask --ask --no-save --json`, from an empty folder, with the rules, the diff and the changed files in the prompt. fx has no read-only mode, so it is never given the tree, and `--ask` with no terminal approves nothing. A diff too large for one prompt is refused |

What a reviewer reads goes to its model's provider. Here that is this
repository's own code, which is public. The runner refuses to start while a
file that looks like a secret or a person's mail (`.env*`, keys, `.mbox`,
`.eml`, a database file) sits anywhere in the tree, tracked or not. Move it
out first; no flag overrides this.

## How to run one

```bash
bun scripts/review.ts --list                          # what is configured
bun scripts/review.ts pi-muse                         # against origin/main
bun scripts/review.ts pi-kimi --focus "the sync cursor and its transaction"
bun scripts/review.ts pi-deepseek --model openrouter/deepseek/<other>   # one-off override
bun scripts/review.ts pi-muse --dry-run               # print the command, run nothing
```

The runner resolves the base and head to commits and **refuses a dirty
worktree**, because the reviewer reads files from disk and they must be
the revision the diff names (`--allow-dirty` overrides, and the PR says so).
It builds the prompt from the checklist, runs the CLI, and writes the report
with a one-line `reviewer: …` footer naming the vendor, the model and both
commits to `.reviews/` (gitignored) and to stdout. A reviewer that returns
almost nothing, or stops on an error such as a 402 from OpenRouter, is a
failed review, never a clean one, and the error is printed. A `reviewer:`
line the model writes itself is removed: only the runner writes the footer,
and `process-check` counts only a footer whose head is a commit of the PR.

`--focus` adds one paragraph on where to read first in a large range. It
narrows nothing: the checklist still runs over the whole diff.

## What to do with the report

1. Read it, and **verify every finding against the code** before acting.
2. Fix the real ones on the same branch. Dismiss the rest with a reason.
3. Under the PR's `## Reviews`, put the footer line, then one line per
   finding: fixed (commit) or dismissed (reason). **Not the report.**
   `scripts/process-check.ts` refuses a sensitive PR without two footers
   from two vendors other than the builder's.
4. A P0 or P1 that stays a risk after the PR merges becomes a GitHub issue
   labelled `review-finding`, so it stays visible.
