## What

<!-- One paragraph: what changed and why. For a planned change, the section of docs/architecture.md (or the plan) it implements. -->

## Class

- [ ] **sensitive**: reads, stores or sends mail, a token or a key, talks to a model, or changes where a request may go (the paths are listed in AGENTS.md; `process-check` verifies this against the files)
- [ ] **ordinary**

## Checklist

- [ ] Every threat-model entry this PR touches maps to a test or an "accepted, because" (sensitive)
- [ ] Hostile fixtures added for every field newly read from mail or from the model (sensitive)
- [ ] Mail, tokens and keys go only to the provider and the model the person chose; any new host is in `connect-src` and `scripts/egress-check.ts` (sensitive)
- [ ] Two adversarial reviews run, from two vendors other than the builder's; findings verified; footers and outcomes listed below (sensitive)
- [ ] A new or reshaped screen was mocked up and approved before code, or "no new shape" is written under Walked (any screen)
- [ ] Docs that describe what exists are updated in this PR (sensitive)

## Reviews

<!-- bun scripts/review.ts <reviewer>. For each review, paste only its one-line "reviewer: …" footer, then one line per finding: fixed (commit) or dismissed (reason). Never the report itself. -->

## Walked

<!-- For a screen: the approved mockup, or "no new shape"; then what was opened and seen. -->
