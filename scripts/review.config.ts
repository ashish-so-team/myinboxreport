/**
 * Who reviews, with which model, through which CLI. Edit this file as models
 * change; `scripts/review.ts` only knows how each CLI runs read-only.
 *
 * Every reviewer names its **vendor**, the model's maker, because the rule
 * for a sensitive PR is two reviews from two different vendors, neither of
 * them the builder's. `bun test scripts` checks the entries and the pairs.
 * See .agents/skills/external-review.
 */

export type Cli = "pi" | "opencode"

export type Vendor = "anthropic" | "meta" | "moonshot" | "deepseek"

export type Reviewer = {
  cli: Cli
  vendor: Vendor
  /** In the form the CLI expects: pi's `provider/model`, `opencode models`. */
  model: string
  note?: string
}

/** The maker of the agent that usually builds here. It never reviews its own work. */
export const builder: Vendor = "anthropic"

export const reviewers = {
  "pi-muse": {
    cli: "pi",
    vendor: "meta",
    model: "openrouter/meta/muse-spark-1.3-contributor",
    note: "The contributor tier: what it reads may be used for training, which is fine for a public repository. A 403 from OpenRouter means its age confirmation, not a wrong id.",
  },
  "pi-kimi": {
    cli: "pi",
    vendor: "moonshot",
    model: "openrouter/moonshotai/kimi-k3",
  },
  "pi-deepseek": {
    cli: "pi",
    vendor: "deepseek",
    model: "openrouter/deepseek/deepseek-v4.1-flash",
  },
  "opencode-muse": {
    cli: "opencode",
    vendor: "meta",
    model: "opencode/muse-spark-1.3-contributor-free",
    note: "The same model through opencode's own provider, for a contributor without an OpenRouter account.",
  },
} as const satisfies Record<string, Reviewer>

export type ReviewerName = keyof typeof reviewers

/** The pair a sensitive PR gets by default, and the one review a large ordinary PR gets. */
export const defaults = {
  sensitive: ["pi-muse", "pi-kimi"],
  ordinary: ["pi-muse"],
} as const satisfies Record<string, readonly ReviewerName[]>
