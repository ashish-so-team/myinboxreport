---
name: adversarial-review
description: The adversarial review a sensitive PR gets before merge, run as a checklist over MyInboxReport's threat model. Use when asked to review a PR, a branch or a diff, above all one that reads, stores or sends mail, tokens or keys, or that talks to a model.
---

# Adversarial review

You are hunting for defects that leak a person's mail, tokens or keys,
send them anywhere the person did not choose, corrupt their database, let
a message steer the model, or hide a failure. Read `AGENTS.md` and
`docs/architecture.md` first (its decisions and its **Threat model**), then
the plan the diff implements if there is one. Then read the changed files
in full, not the diff alone, and every file they call into.

**Report only what you verified.** Reproduce it (a test, a script against
the real library) or trace it line by line in the code. Speculation and
style are not findings. For each finding give:

- a severity: **P0** mail, a token or a key leaves for somewhere the person
  did not choose, or data is lost; **P1** wrong rows, a wrong answer, a
  failure hidden; **P2** robustness
- `file:line`
- the concrete scenario: what input, what happens
- the smallest fix

Then list every heading below that you probed and found sound, so the next
reader knows what was covered. Do not edit files.

## The checklist: probe every heading, and say so when it is clean

1. **Mail is hostile input.** For every field read from a message (headers,
   names, subject, body, attachments' names, list ids): what happens with an
   encoded word, a control character, a NUL, a 10 MB value, invalid UTF-8,
   HTML with script, style or a tracking pixel? Does it reach the store, a
   prompt, SQL or the screen as anything but capped, decoded text? Try it.
2. **Mail is hostile to the model.** Is message text delimited as data in
   every prompt? Does the extraction call have no tools? What does "ignore
   previous instructions" inside a message actually produce: a row value or
   a failure, never an action?
3. **Model output.** Is anything the model writes rendered as HTML, fetched
   (an image, a link followed automatically, a URL in a chart spec), or run
   outside `run_sql`? Is a chart spec held to its schema? Markdown without
   images or auto-links?
4. **The agent's SQL.** Is every statement prepared and checked by SQLite's
   authorizer rather than by parsing text? Can anything outside a `u_*`
   table be written? Are `DROP`, `DELETE` and `UPDATE` shown to the person
   first? One statement per call; row cap and time cap.
5. **Where mail goes.** List every network request the change can make:
   `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `<img>`, `<link>`,
   `<script>`, `navigator.sendBeacon`, a worker's `importScripts`. Each must
   go to the person's mail provider or the model they chose, nothing else.
   Does `connect-src` in `apps/web/public/_headers` widen only to that host?
   Any analytics, error reporter, font or script from a third party?
6. **Tokens and keys.** Where is each OAuth token and API key held, and for
   how long? Could one reach a log, an error message shown on screen, a URL,
   a prompt, the database file a person might export, or another origin?
   Is the narrowest scope asked for (`gmail.readonly`)?
7. **Lost answers.** For every call outside the page (the provider, the
   model, OPFS): if the effect happened and the answer was lost, what is
   recorded and what does the screen say? A lost model answer is recorded
   failed and **never retried automatically**, because it cost the person
   money. Check the SDK's own retry defaults too.
8. **Sync and the store.** Is the cursor advanced in the same transaction
   as the rows it covers? Is every write an upsert on
   `(source_id, provider_id)`, so a re-read never duplicates? What do two
   overlapping syncs, or two tabs, do? Is a migration forward-only and safe
   on a database the person has used for months?
9. **Every source is the same.** Does anything outside `packages/source-*`
   know which provider a message came from? Does `packages/core` import a
   framework, a provider SDK or a storage engine?
10. **Third-party behaviour.** For every assumption about Gmail, JMAP, a
    model API, SQLite-wasm, OPFS or the browser: find the documentation or
    run the probe. Limits, paging, encodings, what a header really holds.
11. **No backend.** Did a route handler, middleware, server action or a
    server that sees mail, a token or a key appear? The local bridge, on the
    person's own machine, is the only exception.
12. **A failure is shown.** Is every failed fetch or extraction a visible
    row with its reason and a retry? Any `catch` that swallows, a `?? []`
    that turns "not loaded" into "nothing", a count read as zero when it is
    unknown?
13. **Tests.** Where would a plausible bug hide that no test covers? Are the
    fixtures friendly where they should be hostile?

End with the list of headings you found clean.

## How much reviewing is enough

- **The bar.** Fix at review what a sender of mail, a model or a hostile
  page could trigger. A finding that needs the person to misconfigure their
  own machine is noted in one line and accepted.
- **The stop rule.** A round that finds no P0 or P1 ends the reviewing.
  Fixes after it get one reviewer on the fix diff, never a full new round.

## After the report: what the builder does

1. Verify each finding against the code. Reviewers of every make invent
   findings sometimes.
2. Fix the real ones on the same branch. Dismiss the rest with a reason.
3. Under the PR's `## Reviews` heading put the report's one-line
   `reviewer:` footer, then one line per finding: fixed (commit) or
   dismissed (reason). **Never the report itself**: it is working material,
   and a PR description records what changed and why.
4. A P0 or P1 that no heading above would have caught amends this checklist
   in the same PR.
