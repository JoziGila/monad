# One Monad

> **Superseded** by the one mind (Jozi's "One mind with many hands") and `docs/2026-12-14-voice-one-mind-design.md`: there is no separate voice session, no say/do/stop tools and no forks. Kept as the record of how we got here; helpers shipped as `pi --bg <name>` runs that report through `inbox/`.

**Status:** proposed, 12 December 2026. Waits for Albi's yes, and for Jozi's where it changes `main`.

## The idea

One conversation hears and sees everything: what is typed, said, tapped and shown. It is the only one that
answers. When something takes time, it **forks**: a copy that remembers all of it does that one job, and
ends. Its result goes back into the one conversation.

```
 speak ─┐
 type  ─┼─▶ Monad ──────────────────────────▶ answers, aloud or on the screen
 tap   ─┘   one memory   │            ▲
                         └─ do("…") ──┘ what it did and found
                            a fork: same memory, one job, then gone
```

Today there are two conversations, voice (Sonnet) and screen (Opus), that swap notes, plus lookup copies
that start knowing only the last few lines.

## Options

| | Talks while it works | Nothing to pass on | Parts |
|---|---|---|---|
| Two minds swapping notes (today) | yes | no | two memories, two models, briefs, notes both ways |
| One mind that does everything itself | no: a page takes 10 to 35 s | yes | one |
| One mind that briefs workers (Jozi's voice spec) | yes | no: each brief can leave something out | a memory, briefs, a bus, a task table |
| **One mind that forks** | **yes** | **yes** | one memory, one tool |

## Why, from tests on 12 December (real Claude, through the bridge)

After ten exchanges that began with "I'm vegetarian, and my sister Ana can't eat nuts", asked for a dinner
menu for both, four times each:

| Who builds | Vegetarian and nut-free | Time |
|---|---|---|
| A fork | 4 of 4 | 9.7 to 11.4 s |
| Today, asked aloud (the voice writes a brief) | 4 of 4 | 14.0 to 30.3 s |
| Today, typed (it sees the last 12 lines) | 0 of 4 | 9.4 to 12.3 s |

- **One model is enough.** First sentence of an answer, median of ten: Opus 5.5 931 ms, Sonnet 5.5 986 ms.
- **A fork needs no brief.** With a name of under eight words instead, Opus speaks 2.0 s after a request
  that needs work; with a brief it took 3.4 to 5.1 s. Sonnet with a name: 1.1 s.
- **Memory matters.** Jozi rebuilt the context from state each turn and took it out again (`fab4877`): it
  lost blind judging 14 to 28, "because it forgets what it looked up in earlier turns".
- **One writer.** Cognition, after a year of trying: agents work together when "writes stay single-threaded".

## Rules

- `do(name)` is the only way to start work, and replaces `spawn` and `screen`.
- Forks that look things up run side by side, three at most. Only one fork changes the screen at a time.
- A fork never speaks to them. Its last words go back as one event.
- Work is stopped by name, and closing the microphone stops nothing.
- A tap the page handles itself costs no turn, as now.

## What goes away

The second memory, the voice's own model, briefs, the lookup prompt, the spoken lines copied into the
builder's note, and the typed and tapped notes copied to the voice.

## Not tested yet

- Forks with real searches and the real `present`, and several at once.
- A conversation of hours: Jozi's folding of old turns (`context.js`) has to move to the one memory.
- Typed requests now pass through the one that talks: about 2 s before a page starts.

## Decision draft · 13 December 2026

This is a spec for the next implementation on `voice`. The decisions below govern the proposal.
Albi approves the spec after the proof gates. Jozi reviews it before anything changes how
`main` works. The checkout contains uncommitted voice work and is two commits behind
`origin/main`. Carry that work forward intact and incorporate the test cleanup before the
implementation baseline. Engine commits and pushes require Albi's approval.

### One model and one conversation

Use **Opus 5.5 throughout on the Claude plan**. On other connections use the model the user
selected, for both the conversation and its forks. Keep the model fixed at the moment a job starts.
Opus led ordinary first sentences by 55 ms. Sonnet led delegation by 0.9 s, a real cost worth
measuring again with the full path. One model keeps the same reasoning and makes cache reuse
possible. Different tool sets, prompts and rebuilt transcripts can still miss the cache. Count
actual cache reads per request before making a speed or savings claim. Compare Opus and Sonnet
with the same history and work if delegation misses the latency gate. Any switch applies to the
whole conversation and its future forks.

One pi session owns all turns. The host serializes inputs and assigns their origin and reply
destination. The model judges meaning, including whether it should answer, work, ask, correct or
stop. Typed and agent-directed taps keep today's private assistant prose, with user-facing text
delivered in a host-owned reply area on the screen. Replies and confirmation prompts leave
the active content page and its revision alone. Only the screen writer calls `present`. Spoken turns stream only the
conversation's user-facing prose to the active voice transport. Jobs send data to the conversation.
While a voice user is speaking, queue job announcements until a quiet boundary. With no active
voice, a relevant completion or question goes to the screen. Multiple completions can share one
turn while retaining separate receipts.

Tag provenance and delivery separately in the transcript. A typed turn stays private even with
the mic open. A voice turn can use earlier typed facts in answering the user's question. It never
reads out private assistant prose, model thinking, tools, logs or a fork's final text verbatim by
routing. A spoken interrupted reply records what played and what was held, using the existing
playout accounting. Resume held audio on the model's decision. If the mic closes mid-reply, stop
playback and keep its receipt. Never reroute that in-flight prose to another tab.

### Starting work and reporting back

`do(name)` is the sole start operation. The request stays in the conversation, so the name is a
short label and the fork receives the actual exchange. Keep the name as the visible label and use
a host-issued ID to distinguish duplicates. The same tool exposes explicit, typed queue disposition
and job-control fields when needed. In the product it is still one tool. Capability is explicit
(read-only, screen, or a scoped action), never inferred from the label. The host validates it and
returns immediately with an ID and accepted, queued, or needs-choice status. Unknown, ambiguous
or finished IDs receive a status reply. A fork cannot start more forks.

Start a separate pi agent/session with a fresh session ID and a frozen copy of the parent's
effective model-visible history, including compacted memory, recent exact turns, linked tool
calls/results and the originating request. Capture the boundary at acceptance, through the last
complete exchange plus the originating input. Exclude the in-flight dispatch assistant message
and any incomplete tool group. Start after the current tool result is recorded and append a
short job instruction with the label and capability. A queued job keeps the intent snapshot and
gets a fresh authoritative screen snapshot on admission to the writer slot. Edits to intent
replace the queued record and capture a fresh boundary. Use pi's SessionManager/AgentSession
APIs and the installed bridge's independent history import keyed by the child's pi session ID.
Use the bridge transcript reconstructed from pi. Evaluate its native prefix reuse later against
the same parity test. Parent and child never share a live Claude query or write the same transcript.
Dispose the child and its bridge process on completion. A worker sees the history the parent can see
at that boundary, including prior results still represented after folding.

Return one durable terminal event keyed by job ID and attempt. Include outcome
(completed, failed, cancelled or stale), concise findings and source links when relevant, and
structured host receipts: the committed screen file and revision if published, or an exact action
receipt if performed. Failure includes the practical cause and whether retry is safe. Host receipts
come from execution. Fork text is untrusted evidence. Free-form progress is optional and
ephemeral. Deduplicate terminal events by ID and attempt. The parent decides what to communicate
from that event. No transcript merge, no direct speech, and no automatic follow-up fork.

### Screen, correction and consent

One screen job holds the writer slot and up to three read-only jobs run alongside it. Read-only
work has scoped read and search capabilities. Avoid unrestricted shell for read-only workers.
A second independent page request while a writer is active asks **replace or add?** An explicit
choice in the request skips the question. Replace revokes the current attempt before admitting
the replacement. Add queues in arrival order and, when admitted, preserves existing work as
separate cards. A correction to the current request supersedes that attempt, retaining its card
and applying the correction from the latest turn. An unrelated question leaves work running.
Stop revokes the named attempt and removes it from the queue if pending. Clarify ambiguous names.
Cancelling speech only affects delivery.

Make publishing conditional on the writer's current lease and expected page identity and revision.
Navigation, undo, a competing page change, or a change in active viewport can invalidate pending
proof. Discard stale previews and reprove if only layout changed. If the page changed, a targeted
edit stops as stale and the parent asks before retargeting. An add may rebase on the latest page
collection, preserving its current selection. Check again after every await and at publication.
Stage generated files in the job's own location. The existing `present` proof, streaming and
render receipt belong behind the same gate. On cancellation or failure, discard the preview and
keep the last committed screen. A stop after a committed publication reports what landed and
offers undo when applicable. Treat screen display and successful render as separate receipts.

External or irreversible actions pause for a real tap on an explicit confirmation with the exact
target and effect. A host-owned, single-use approval binds the tap to the current job attempt
and action parameters. Correction, stop, expiry, restart or any parameter change invalidates it.
Use narrowly scoped execution tools, so a worker cannot reach the same irreversible action by
another route. A disputed or unknown execution outcome is shown for reconciliation and never
automatically retried.

### Memory and lifecycle

Move the warm episode and cold folding policy from `context.js` onto the one conversation.
Keep the warm prompt append-only. At the current defaults of five minutes idle or half the context window, fold at a
complete exchange boundary, retaining durable user facts, decisions, corrections, open jobs and
their latest status, tool-derived facts with sources, approval outcomes, and what was delivered.
Keep recent turns verbatim and take a fresh screen and mind.md snapshot. The existing one-line
tool counts and truncated asks lose earlier findings. Replace that projection with a persisted
checkpoint and exact tail. Keep the archival transcript available for recall. A running copy keeps
its frozen snapshot across parent compaction. Pin pending requests and receipts until resolved.
On compaction failure retain the previous checkpoint and tail, and pause new work before context
overflow. Never silently fall back to the last few lines.

Page-local taps remain free of model turns. Submit agent-directed taps with their values and page
revision. Reject stale page actions at the host. Preserve scheduled wakes across sleep and restart,
enqueue each due wake once, and deliver it at the next turn boundary. A sleeping parent may wake for
a job result. Closing the mic only releases audio resources. A missing or denied mic leaves typed
and tap flows usable. Multiple tabs see the same screen. The last interacted tab supplies viewport
and proof, while audio follows its explicit mic owner. A mic transfer ends old playback. A second
request for a content page follows the replace/add rule above.

On restart restore the transcript, checkpoint, committed screen and job receipts. Mark interrupted
jobs accordingly, let the parent offer retry, and require a fresh tap for any irreversible action.
Persist acceptance before acknowledging, and reconcile possible publication from the screen
receipt before reporting unknown or retrying. Close forks on provider errors and timeouts.
Use one bounded retry for a transient read failure before any effect, and give a clear failure for
auth, rate limits, missing tools or budget. Models without bridge support use pi snapshots, with
the same semantics and provider-specific caching. A text-only model can use screen text and
render diagnostics. Require tool support for jobs and keep direct answers usable if it is absent.

### Cost and acceptance gates

Measure parent and all fork requests over a scripted hour and report fresh input, cache writes,
cache reads, output, search calls, errors and p50/p95 time to first sound and job acceptance.
On a Claude subscription report plan usage separately from API-equivalent cost. A bridge usage
field of zero dollars or missing tokens is not a price measurement. For an example hour with
100k fresh input, 100k five-minute cache writes, 1M cache reads and 50k output, Opus costs **$2.10/h**
and Sonnet **$1.05/h**, before search charges. These are scenario estimates in USD, not measured
usage. Price the real run using the observed mix and rates. Start with the three-reader cap and
one writer. Review the measured costs with Albi before setting an operating budget.
[Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing?m=1)

1. **Proof first.** Real Claude through the checked-out patched bridge. Copy history containing
   early user facts and prior tool results. Run a screen fork with real search and Monad's real
   `present` in a real browser, with two lookup forks and an overlapping parent turn. Verify
   source links, screenshot/render receipt, no parent history pollution and cache counters.
   Compare warmed and cold runs. Repeat after folding and after a bridge restart. Pass when each
   fork preserves its assigned facts and results, every output reaches the correct conversation
   or screen, and memory and attribution remain intact under overlap.
2. **Conversation and jobs.** After approval, build one input and delivery path, then isolated
   forks and terminal events. Exercise typed privacy with mic on, spoken interruption/resume,
   role and tool-result pairing, and missing audio/tool capabilities. A live run should meet or
   improve the current ordinary first sentence median, and repeat the roughly 2 s Opus handoff
   median before deciding whether to revisit the model.
3. **Writer and lifecycle.** Add the writer lease, staged presentation, replace/add, stop and
   correction. Use real browser and disposable worlds to force stale navigation, competing
   jobs, dropped renders and late cancellation during proof. Check only one writer publishes.
   Exercise tap approval with changed payloads, restarts and replayed taps. Then run an hour
   across compaction, wake, sleep, no mic and a second tab, and run a real non-Claude tool model.
4. **Remove replaced paths.** Delete `agent.spawn`'s persistent voice copy and fast-model override,
   voice's spawn/screen/stop handlers and lookup prompt, builder queue and briefs, reciprocal
   story notes and voice journal as a memory source, and folding that only sees screen turns.
   Keep audio transport, playback diagnostics, screen proof/history and archival logs. Replace
   the old flow's tests with behavior tests through real entry points. Run the full suite without
   mocked libraries and verify the approved behavior on the existing branch before any rollout.

### Live proof so far · 13 December 2026

Three disposable probes used real Opus 5.5 and the patched bridge from this checkout. A probe
seeded independent pi sessions from the parent's completed user and assistant messages.
One copy had a Chromium tab and used Monad's actual `present`. The other two ran lookups.
The parent took another turn while all three copies ran. The probe used the current engine
and separate worlds. The proposed dispatch, write gate and result delivery are still design.

- **Concurrent memory and presentation.** With Monad's search command, all three copies
  recalled the seed. Search reported missing credentials in all three. The screen copy
  presented the seed and the error in 8.63 s. Real `present` returned a screenshot and a clean
  render receipt for screen revision 2.
- **Concurrent live search and presentation.** A second run used public Wikipedia search
  via the real Bash tool. All three recalled a different exact seed and returned search-derived
  links. Lookup turns finished in 4.36 and 5.25 s. The screen turn finished in 7.31 s and returned
  a screenshot for revision 2. The page contained the seed and a source link, and the renderer
  reported no problems. The parent recalled the seed in 0.69 s and stayed on revision 1.
  The timings are elapsed turns during one overlap run.
- **Prior tool result and restart.** A separate real Claude probe recalled the exact article ID
  from an earlier live search tool result whose assistant reply said only “noted.” A second
  child recalled the ID from a hand-written pi compaction checkpoint, including after reopening
  that child. This checks bridge import and restart recall for a checkpoint.
- **Proof gate still open.** Repeat the concurrent screen and lookup run with a configured
  Monad search provider. Collect per-request cache counters in matched warm and cold runs.
  The hand-written checkpoint did not exercise the proposed folding policy. The probe also
  did not exercise native bridge prefix reuse, the proposed return event or writer revocation.
- **Checkout baseline.** All 52 existing tests passed. No engine changes were made.


### First build, 13 December: reverted

Built in one go and never run: 18 files, 1,100 lines removed, 21 of 45 tests failing. Its code is gone;
what it taught us stays:

- **It made a new mind instead of growing the one there is.** The conversation lost `present`, the shell,
  file edits, `mind.md`, `bin/` and MCP; workers got only search, read and `present`.
- **It cut Jozi's prompt** from about 95 lines to 35, the screen guidance he tuned in blind A/B rounds.
- **Typed words stopped steering** a turn under way: everything waited behind the current turn.
- **Every change needed a fork**, even one word on the screen: about 10 s and a full copy of the history.

Next: one change at a time, each with its tests passing, starting from the conversation that exists.
