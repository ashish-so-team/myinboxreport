---
name: council
description: Before building a feature with open design decisions, put them to three models from other families, blind first and then against the plan, so options the planner never weighed surface before any code. Use when asked for a council, or offer it once when a plan has two or more decisions with no single right answer.
---

# Council

A plan written by one model in one long conversation carries that model's
blind spots, and narrows as it goes: an option nobody raised early is never
weighed. The council catches that before the build. Three models from
**other families** than the planner's each get the problem first and the
plan second, alone, and are asked what was missed.

Models of one family share training data and habits, so a council of one
family mostly agrees with itself. Family matters more than size; the
members brainstorm and write no code, so small, cheap models are enough.

The council is about design. It replaces no review: code still gets
`.agents/skills/adversarial-review`.

**The flow:** plan → council → the person decides with the options side by
side → the plan records the choice → build → review.

## When

For decisions where reasonable people disagree, the kind that later makes
someone ask "why didn't we do it that way?". Here, for example:

- Is a new thing its own table, or a column on `message`?
- Does a source sync on open, on a timer, or only when asked?
- Does extraction run per message, per thread, or per batch, and who pays
  when it fails?
- Does a screen show the model's SQL, the rows, or both?

Not for bugs, small changes, copy, or anything a spec or a test settles.
When a plan carries two or more such decisions, offer the council once in a
sentence; run it when the person agrees or asks.

## 1. Write the brief

One self-contained markdown file, under about 2,000 words, in `.council/`
(gitignored), for example `.council/<slug>-brief.md`. The members never see
the repository, so the brief carries everything:

1. **The problem**: what the feature is for and who uses it, in product
   words, not code.
2. **What already exists** and is fixed: the parts it touches and anything
   it must not change.
3. **The rules that bear on it**, quoted from `AGENTS.md` and
   `docs/architecture.md`: no backend, mail is hostile input, mail goes only
   where the person sent it, a failure is shown. Members weigh options
   against them.
4. **The decisions**, numbered, each an open question.
5. **The planner's plan**, under its own heading at the end: for each
   decision, the choice and the reason in two or three lines.

**No mail, ever.** No message text, addresses, names, tokens or keys, not
even the builder's own. Use placeholders and `example.com`. Assume whatever
is sent is logged by the model's provider and may be used for training.

## 2. Ask each member, alone

The members are the reviewers in `scripts/review.config.ts`, one per
vendor: Muse (Meta), Kimi (Moonshot) and DeepSeek. None of them shares the
builder's family. Run them in parallel with no tools at all, since the brief
is the whole input and a member that can read files could send the tree to
its provider:

```bash
pi -p --no-session --no-tools --no-mcp --no-extensions --model <model from review.config.ts> "$(cat .council/<slug>-call1.md)"
```

If a member cannot run (no credits, no CLI), name it in the summary and do
not quietly swap in another model. If fewer than two can run, say so and
ask whether to wait.

Each member gets **two calls**, so it thinks before it sees the plan.

**Call 1, blind.** The brief **without** section 5:

> You are a senior engineer and product designer reviewing a design. For
> each numbered decision, give the two or three options you would seriously
> consider (at least one of them unusual), the one you would pick, and the
> trade-off that decides it. Then name one question the brief does not
> answer that would change your pick. Under 700 words. Plain prose, no
> praise, no preamble.

**Call 2, critique.** The whole brief, plus the member's own answer to
call 1:

> Here is the plan the builder chose. Compare it with your own answer. For
> each decision: agree, or disagree and why, in two lines. Then list any
> option neither of you considered, and the one thing in this plan most
> likely to be regretted in a year. Disagreement is the useful outcome;
> agree only with a reason. Under 500 words.

Members never see each other's answers. One round, no debate.

## 3. Summarise for the person

A page or less. A decision aid, not a transcript:

- **Per decision**: the options now on the table, who raised each, the
  plan's choice, where members agreed or split. Mark an option **new** when
  the plan never considered it.
- **What changes the planner's mind.** Say plainly when a member's option is
  better than the plan's, and recommend it. Defending the first plan out of
  habit defeats the point.
- **Questions to settle**, numbered: only those that change an answer.

Agreement is a reason to look closer, not a vote; one member's clearly
better idea wins on its merits. An idea that is really another feature is
one line under "Later", never folded in.

## 4. Record the choice

The person decides. The plan then carries, for each decision, the choice,
the reason, and a line `Considered: <option> (<member>), not chosen
because …`, so the next person who asks "why not that way?" finds the
answer. The plan notes that a council ran, when, and which members took
part. Raw answers stay in `.council/`; only the summary and the plan's lines
are kept.

## Cost

Six calls in all, each a few thousand tokens in and a short answer out, on
small models with no tools.
