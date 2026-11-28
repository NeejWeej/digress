# Answers written twice around a tool call

On 2026-11-28 some Claude replies in a conversation with flashcards on showed their answer twice: the full answer, then a reworded copy of the whole thing. Every such reply had suggested a card (`suggest_card`) and took three provider rounds. This eval (`evals/tool_flow_eval.mjs`) measures how often it happens, before and after the fix.

## Cause

The model writes its answer, calls `suggest_card`, gets the result back, and ends the turn with nothing more to say. Claude Code (CLI 2.1.332) checks whether the turn's last response had any text. It checks only that last response, not the turn, so it sends the model `[Your previous response had no visible output. Please continue and produce a user-visible response.]`. The model believes it and writes the answer again. The page joins every round's text into one message, so the learner sees both copies.

Found by resuming a doubled session and asking the model what it expected the learner to see. It quoted the reminder. The session file shows the nudge between the card results and the rewrite. In four fresh runs, both doubled replies got the nudge on stdout and both single ones didn't. GPT and Gemini run through Digress's own loop, which sends no such nudge.

## Fix

- `chatViaClaudeCode` ends the reply at that nudge once text has been sent (`NO_OUTPUT_NUDGE`): it stops the CLI and sends `done` with the usage so far. A nudge when nothing has been sent is let through.
- One line in `howDigress`: "Your reply: the learner sees it as one message, as you write it. Text you write before and after a tool call is shown in order, joined together; nothing is hidden or replaced. …"

The two have to be measured together. Without the fix, the line made things worse: it led to more empty final rounds, and each one drew a nudge. With the fix, it removes the rewrites Claude still sometimes makes on its own, with no nudge.

## Method

Five synthetic conversations (`simpler`, `derive`, `landed`, `gradient`, and `asked-card`, where the learner asks for a card), built by `buildContext` with flashcards on, so `suggest_card` is offered exactly as the page offers it. Web off. Card calls are answered as `cards.js` answers them. "before" uses the prompts at `555bbd4`, "after" adds the line. 3 runs per case and arm. A reply counts as **restated** when it wrote at least 400 characters before the first call and at least 300 after the last, and the text after repeats at least 15% of the earlier text's word 6-grams or is at least half its length. Each flagged reply was read by hand: all were rewrites, reopening with the answer's first sentence. The text after the last call in unflagged replies was a short note ("I've added a flashcard…"), a two-sentence "In short", or nothing.

## Results

### Server at `555bbd4` (the nudge reaches the model)

| model | prompts | replies | called a tool | called it before answering | restated |
|---|---|---|---|---|---|
| claude-opus-5-5 | before | 15 | 14 | 0 | **4** |
| claude-opus-5-5 | with the line | 15 | 13 | 0 | **9** |
| claude-sonnet-5-5 | before | 15 | 15 | 0 | **9** |
| claude-sonnet-5-5 | with the line | 15 | 15 | 0 | **13** |
| gpt-6.2-astra | before | 15 | 3 | 3 | 0 |
| gpt-6.2-astra | with the line | 15 | 5 | 5 | 0 |
| gemini-4-argon | before | 15 | 6 | 6 | 0 |
| gemini-4-argon | with the line | 15 | 4 | 0 | 0 |

GPT calls the card tool before writing anything, and rarely unless the learner asks. Gemini sometimes calls it after its answer, but never restates.

### With the fix (the reply ends at the nudge)

| model | prompts | replies | called a tool | restated |
|---|---|---|---|---|
| claude-opus-5-5 | before | 15 | 14 | **4** |
| claude-opus-5-5 | with the line | 15 | 14 | **0** |
| claude-sonnet-5-5 | before | 15 | 14 | **2** |
| claude-sonnet-5-5 | with the line | 15 | 15 | **0** |

Every card-calling Claude reply now takes two rounds: the nudged third round no longer runs. Without the line, 6 of 28 card-calling replies still rewrote the answer in round two, unprompted. With it, 0 of 29 did: the reply ended silently after the call, or, when the learner had asked for a card, with one sentence about it. Average reply length fell from 3,823 to 3,239 characters (Opus) and 3,525 to 3,075 (Sonnet).

A few runs per arm is a small sample, but the direction is the same on every case. [Scores, usage, card calls and the text after each reply's last call](tool-flow.json).

## Rerun

```sh
node evals/tool_flow_eval.mjs --models claude-opus-5-5,claude-sonnet-5-5 --runs 3 --before 555bbd4   # without the line vs the working copy
node evals/tool_flow_eval.mjs --runs 3                                                              # the default four models, HEAD vs the working copy
```

It needs a running Digress server (`--base`, default `http://localhost:8788`) and costs real usage. The full replies go to `evals/out/`. Rerun it after changing `howDigress`, the tool descriptions, or the Claude Code adapter, and after a Claude Code update that might change the nudge's wording (`NO_OUTPUT_NUDGE` matches its first words).
