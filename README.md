# Token Panorama for DSH

A DeepSeek Harness bundle that shows where every session's tokens go: one panel with lifetime totals, a
calendar heatmap, a trend chart, a per-model breakdown, a per-session usage table, and CSV/JSON export. Three
tool groups come with it: context clear/compact buttons, a prompt optimization button, and auto answers for
`ask_user_question` batches while you are away.

Everything is read from the platform's own session persistence service, so nothing is scraped from logs and no
third-party dependency is required.

## Features

- **Lifetime totals**: cumulative tokens, plus the input / output / cache-read / cache-write split and call count.
- **Cache hit rate**: cache reads as a share of all input-side tokens, with absolute hit and miss counts.
- **Cost estimate**: priced against DeepSeek's peak / off-peak bands, each band's amount shown separately.
- **Calendar heatmap**: GitHub-style full-year week columns with month labels and a horizontal year carousel
  (hover it and scroll to switch years); levels step by 200M tokens, zero-usage days are outline-only, and
  hovering the legend shows each band.
- **Trend chart**: daily / weekly / monthly / yearly granularity, with a hover readout per point.
- **Model breakdown**: tokens and calls per model, sorted by volume.
- **Workspace breakdown**: grouped by the working directory each session header records, so you can see which
  project costs the most.
- **Session usage tree**: main sessions only by default; opening one reveals the subagent sessions it owns, so
  the card does not grow with the subagent count. Sortable by column, archived sessions marked and hideable,
  and row figures follow the selected date range.
- **Paging**: 40 session groups per page, so a large history never renders every row at once.
- **Shared time range**: the filter bar is the one control every card reads (All / Today / Last 24 hours /
  This week / Last 7 days / This month / Last 30 days, plus a pair of date inputs), and the panel opens on
  Today. The heatmap, trend, cost,
  peak, model, session and workspace cards all recompute from the same span.
- **Hourly axis**: narrowing to Today or Last 24 hours switches the trend card to hours, filling in the quiet
  hours so the line cannot cut across an idle stretch.
- **Export**: daily buckets as CSV (UTF-8 BOM + CRLF) or JSON, plus a separate per-session CSV with the
  workspace, parent session, and cost columns.
- **Incremental refresh**: a per-session revision token decides what to re-read, so a refresh only decodes
  sessions that actually changed.
- **Holiday auto-update**: any year is fetched at runtime and cached, so a new year needs no new build.
- **Efficiency & cost cards**: per-day cache hit rate, cost per million tokens, 7-day moving averages,
  period-over-period and year-over-year deltas, a budget progress bar with an 80% warning and a linear ETA,
  a breakdown of the plugin's own model spend, and a data-health readout (cache version, last scan, unpriced
  models, whether runtime metrics have been collected).
- **Linked filtering**: clicking a day in either heatmap narrows the shared range to that day; clicking a
  workspace focuses the session list on that project. The model card keeps its own page-wide filter.
- **Runtime metrics**: latency (TTFT, decode and model-call time), tool calls / errors / duration, turn and
  step counts, aborted turns, compaction counts and removed tokens, and a context-pressure series scored
  against the model window recorded in `request/context`. These come from the same event log, folded into
  the projection at state version 3; a cache rebuild populates them.
- **Reports & automation**: CSV / Markdown reports for a day, week or month; optional best-effort price-sheet
  sync (manual prices stay authoritative); a configurable poll interval (the Host prefix route has no SSE
  channel); and an optional hard action that compacts only the currently open session when a budget is
  exceeded, with a cooldown and an optional webhook. Japanese is a fallback locale over the full English
  dictionary.
- **Context actions**: Clear (orange) and Compact (green) buttons in the dock under the composer, plus the
  `/clear-context`, `/compact-context` and `/compact` commands. Compact runs mid-conversation: it fixes a cut
  before summarizing, so everything written while the summarizer works stays verbatim behind the summary, and
  the checkpoint reuses the platform's own "context compacted" marker with the item and token counts. A
  `/compact` run folds the command row and the marker into one merged card, like the platform's own compaction.
  Clear replaces the whole surface and therefore needs an idle session.
- **Chat right-click menu**: right-click any conversation content — your own message, an AI reply,
  thinking, a tool call, injected context — for a small menu pinned next to the pointer (the platform's
  shared context-menu component; Shift+F10 and the menu key work too, anchored at the row). Row token
  usage and cumulative context up to the row, copy as Markdown, quote-and-reply, a raw-event viewer,
  per-row notes, turn folding, **Delete** (context and view, with a pending-delete **Undo**),
  **Clear everything above** and **Compact to here**, plus multi-select batch delete. See
  "Chat right-click menu" below.
- **Prompt optimization**: an Optimize button in the input box toolbar sends the draft to a configurable
  optimizer model and pastes the rewrite back into the composer; attachments are untouched. The request can
  also carry an excerpt of the session's context, so a prompt that says "this function" rewrites into one that
  names it. Instruction, route and the context toggle live on the **Prompt optimization** settings tab. The
  model returns the prompt body alone — no code block, no advice outside one — so what lands in the composer
  is exactly what will be sent; if you rewrite the instruction to ask for a fence, the plugin strips only a
  fence wrapping the whole answer and any text outside it stays.
- **Auto answers**: answers an `ask_user_question` batch on your behalf so runs do not stall while you are
  away. Off by default; permission approvals, credentials, irreversible actions, payment and publishing are
  never answered. Instruction, route and wait limit live on the **Auto answers** settings tab.
- **Bilingual**: Chinese and English follow the platform locale.
- **Budget alerts**: four independent `budget` thresholds — `dailyTokens`, `weeklyTokens`, `dailyCost`,
  `weeklyCost` — each disabled by `0`. When today's or this week's tokens / cost exceed a set limit, a passive
  warning strip appears in the panel header; cost figures use the configured billing currency. Set them on the
  **General** tab.
- **Tool self-consumption ledger**: the plugin's own model calls (compaction, prompt optimization, automatic
  answers) never enter a session log, so each is recorded in `tool-usage.jsonl` and priced with the same sheet;
  the panel shows a **Tool self-consumption** stat and a **Compaction ROI** stat beside the session totals.
- **Restore previous config**: every save keeps the last five configs, and **Restore previous** writes the most
  recent one back while snapshotting the current one — so a bad price in the wrong row can be undone.
- **Session statistics reset on Clear**: after Clear context, the platform's own 「会话统计」 popup starts again
  from zero instead of showing pre-clear totals; Compact keeps accumulating. A compatibility patch on that popup,
  with no platform file touched.

## Requirements

- DSH `>= 0.3.0-rc.1` (declared as `dsh.engines.dsh`). The plugin adapts to the 0.3.0 route admission, projection registry/sessionData, projection cache and JSONL artifact APIs.
- A profile whose client runs the Web UI; the bundle registers into `sidebar.panellist` and `main`.

## Install

Install from a local directory through the Plugins page or the plugin manager, pointing at the package
directory (the folder containing `package.json`):

```
plugin_manager install_bundle target="<absolute path to this directory>"
```

After installation the sidebar shows a **Token Panorama** entry; selecting it opens the main panel.

To remove it, uninstall the `dsh-token-panorama` bundle from the Plugins page.

## npm package

The plugin is also published to the public npm registry as `dsh-token-panorama`. Storefronts
(the awesome-dsh-plugin catalog and the in-app market) can then install it by package name
and show a download figure, instead of falling back to the GitHub Release tarball.

- Publish a new version with `npm publish --access public`. npm requires either two-factor
  authentication or a granular access token with Bypass 2FA enabled.
- The catalog reads the `name` field of the repository `package.json`, confirms that package on
  the registry, and requires the npm package `repository` field to point back at this GitHub
  repo. The mapping is discovered automatically; no field needs to be added to any listing.
- The download figure is the npm download count over a rolling 30-day UTC window
  (`api.npmjs.org/downloads/point`), refreshed by the catalog nightly probe. It is not a
  page-view or visit count: neither the catalog nor the market exposes any view metric.
  GitHub Release asset downloads are a separate number and do not feed this field.
- Every change bumps `version` in `package.json`; publish that version too, so the registry
  `latest` tag and the catalog `version` stay in step.

## Usage

1. Select **Token Panorama** in the sidebar.
2. Choose a range from the filter bar, or type a `From` / `To` pair.
3. The heatmap shows a full calendar year; switch years with the horizontal carousel (hover it and scroll).
   The trend switches between `Hour` / `Day` / `Week` / `Month` / `Year` (`Hour` appears only on a sub-day range).
4. Hover any trend point for its exact numbers.
5. The **Session usage** tree lists main sessions by default. Select the `▶` at the start of a row to open it,
   revealing every subagent session it owns. Select a column header (Session / Tokens / Calls / Created) to
   sort, clear `Show archived` to see only sessions still in use (the choice is remembered across visits), and
   use `Export sessions CSV` to save what the table currently shows.
6. Page through large histories with `Previous` / `Next`; each page holds 40 session groups.
7. Use **Refresh** to re-scan, or **Export** to save the daily buckets as CSV / JSON.
8. Use **General settings** to open the settings window and change the zone, currency, peak windows, holidays,
   and price sheet; saving re-prices immediately.

The panel refreshes automatically when it opens; large histories load in about a second because only changed
sessions are decoded after the first pass.

## Billing configuration

Every billing parameter is a plugin config entry. Open the settings window from the `General settings` button
in the panel header to edit them online; saving re-prices immediately, with no DSH restart.

The window edits the config by structure, not by field name: model prices are a table, peak schedules are
reusable profiles, and holidays are a checklist, none of which a generic key/value editor can express. It has
seven tabs:

| Tab                     | Contents                                                                                                                                                                                              |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Models & prices**     | One row per model with four independent price inputs (miss input, cache-hit input, cache write, output), plus the peak toggle with its schedule picker and the delete button pinned to the right edge |
| **Peak schedules**      | Reusable profiles: name, automatic mode, any number of start–end windows, off-peak ratio                                                                                                              |
| **Holidays**            | Calendars shipped with the plugin; tick to enable                                                                                                                                                     |
| **Context**             | The compaction instruction, its model route, the live context readout, and the automatic and segmented compaction switches                                                                            |
| **Prompt optimization** | The optimizer instruction, its model route, and whether the request carries an excerpt of the session's context                                                                                       |
| **Auto answers**        | The answering instruction, its model route, the wait limit, and the master switch                                                                                                                     |
| **General**             | Billing time zone and currency, plus the four budget-alert thresholds                                                                                                                                 |

The window can **export** the billing configuration to JSON and **import** a shared one; an import only
fills the form, so nothing changes until Save is pressed. Its bottom row also holds **Clear parse cache**,
**Restore previous** and the save/cancel controls: the first drops the cached folds so the next open
re-reads every session log, the second is described below.

The model list defaults to the models the logs actually contain, ordered by usage, so opening the window
puts a row in front of you for every model currently being charged. A model with no price row yet shows
"not priced" and an _add price_ button.

Usage is keyed by **`provider/model`**, not by model id alone: the session log records both on the
assistant message's source, so the same model id served by two providers appears as two rows in the
model distribution and can bill at two prices. A `provider/model` key uses its own price row when
one exists; otherwise it inherits the bare model id's row, and only then falls back to `defaultPrice`.
That means a config written before providers were recorded keeps working unchanged. In the price table
an inherited row is shown read-only as "inherits &lt;model&gt;" with a _price separately_ button that
starts a `provider/model` override pre-filled from those numbers (enter the key as
`Provider/model` to add one by hand). The cost card names a key with neither row
("kimi-k3.1-pro is not priced; charging the default") instead of quietly billing zero.

Four rates, billed separately. A provider does not treat every input token alike, so the sheet has one
column per thing it charges for:

| Column          | What it bills                                           | When the provider does not charge for it |
| --------------- | ------------------------------------------------------- | ---------------------------------------- |
| Miss input      | Input sent for the first time, with no prefix-cache hit | The listed rate                          |
| Cache-hit input | Input served from the prefix cache                      | 0                                        |
| Cache write     | Input stored into the cache                             | 0                                        |
| Output          | What the model generated                                | The listed rate                          |

Keeping the two cache columns apart matters: a write stores input and a read fetches it back, and their rates
commonly differ by more than ten times. Collapse them into one number and a session warming a cache prices
too cheaply while a session reusing one prices too expensively. A cache write is also excluded from the
hit-rate denominator: it is a write, not a read.

Peak pricing is a separate, reusable item. One schedule can back several models: switch the model's toggle on
and pick the schedule name. A model with the toggle off bills one rate all day, the full listed price, so it
counts in the peak column rather than the discounted one. Renaming a schedule renames every model's reference
with it; deleting one leaves those references behind, and a model pointing at a missing schedule bills flat
until it is re-pointed (the row says so and offers the picker).

Off-peak is a ratio, not a second price. The schedule's off-peak ratio is a share of the listed price (0.5 by
default), so there is one price sheet to maintain and changing the ratio re-prices both bands at once.

### Automatic modes

The mode decides which days a schedule applies to, following the shape of an alarm's repeat rule:

| Mode                                | Meaning                                         |
| ----------------------------------- | ----------------------------------------------- |
| Every day                           | No weekday or holiday filter                    |
| Statutory workdays (skips holidays) | Monday to Friday, excluding any enabled holiday |
| Statutory holidays (skips workdays) | Only on enabled holidays                        |
| Monday to Friday                    | Weekday only; ignore holidays                   |
| Custom                              | Any combination of the seven weekdays           |

### Time windows

A schedule holds any number of start–end windows, each entered on a 24-hour clock. **More than one window is
necessary**: DeepSeek's peak band is split around the lunch break (09:00-12:00 and 14:00-18:00), and collapsing
it into one 09:00-18:00 span bills the break at the peak rate: peak tokens would read ~450M instead of ~404M.

An `end` earlier than its `start` wraps midnight, so `22:00`-`02:00` is one entry.

### Holidays

Holiday dates are fetched over the network at runtime and cached under the profile, so a new year works without
shipping a new plugin build. Only years that have no data yet are fetched: a published year never changes again,
while a year the sources have not published (for example the next one) is retried once a day. Three keyless
sources are tried in order, and a year that every source rejects keeps whatever was already cached.

The plugin still starts with the 2026 dates built in, so pricing is correct on the very first run, before any
request leaves the process. Settings shows how many years are loaded and has a refresh button that forces a
re-fetch. The statutory-holiday calendar is on by default.

The bundled list is seed data, not the source of truth: once a year is fetched its network copy wins.

### Budget alerts

The **General** tab carries a `budget` block with four independent thresholds: `dailyTokens`,
`weeklyTokens`, `dailyCost`, `weeklyCost`. Each is a number and `0` turns that threshold off, which is the
default — a fresh config warns about nothing. The two token limits compare against the token totals the panel
already sums, and the two cost limits against the priced cost; the currency comes from the billing config, so
the cost warnings are labelled with the same unit as the cost card.

The four are checked separately against today and this calendar week in the configured billing time zone, not
against whatever range the cards below are narrowed to: "current usage" must mean the clock's current period.
When a set limit is exceeded, a passive warning strip appears at the top of the panel header — one line per
threshold crossed. It only reports; nothing is throttled, blocked or rewritten. The comparison reads the
unfiltered day table, so the strip stays correct even when the rest of the page is filtered to one model or a
hand-picked date range. The strings live in `budget.*` and `settings.budget.*`.

### Restoring a previous config

Every save first writes the config it is about to replace into a ring of the last five values at
`~/.dsh/storages/dsh-token-panorama/config-backups.json` (under the profile home). The schema proves a value
is legal but cannot prove a legal price landed in the right row, so **Restore previous** on the settings window
puts the most recent saved value back. It goes through the same `saveConfig` path as the Save button, which
means the config being replaced is itself snapshotted first: pressing restore twice returns to where you
started instead of trapping you in the past. The restored value passes `Config` like any other write. A
`restoreConfig` action carries `{position}` to the HTTP API, where `position` 0 is the newest backup — the
window's button always asks for 0 — and `configBackups` lists the ring's timestamps. A missing position
answers 404.

### Context actions

Two buttons sit in the dock under the composer, in the same row as the context-usage meter they act on:
**Clear context** (orange) on the left and **Compact context** (green) on the right. Both are also slash
commands (`/clear-context` and `/compact-context`), so they work without the mouse.

They differ in what they replace. Clear takes the whole surface and therefore needs an idle session: a step
appending during the rewrite would be dropped with the history it belongs to. Compact takes only the span it
selected _before_ summarizing, up to the last cut that does not split a tool-call/result pair, so it works
mid-conversation, and everything written while the summarizer runs is replayed verbatim behind the checkpoint.
The session and its log are untouched either way: the events stay on disk, the surface only stops showing the
replaced part, and the context window is freed.

- **Clear**: writes a one-line placeholder. It is not a summary; nothing before the next message is retained.
- **Compact**: calls the model directly to write a summary, then replaces the cut with it. It runs on the
  session's provider and model unless the Context tab overrides them. The span is replayed as the messages it
  really holds (same system prompt, same tool definitions, instruction appended last), so the provider's
  prefix cache covers the history and the call bills as a cache read instead of a second full send. No
  subagent is started, so the summarizer has no session, no tools of its own, and nothing it could edit.

After either one, the transcript shows one command card, with no duplicate note under the buttons. The two
report different things: Clear gives the item and token counts before and after the swap, Compact adds the
character count of the summary it wrote. They ride the platform's own `command/run` / `command/done` events,
so the card is visible and expandable but never enters the surface: the model's context stays free of its own
bookkeeping.

The prompt the compaction model reads is editable on the **Context** settings tab, which also picks the
model's provider and model; leaving those empty inherits the session's. The default is a Chinese
"working-state checkpoint" instruction: it asks for the goal, decisions and their reasons, rejected options,
verbatim paths and signatures, error text, exact figures and open work, arranged under eight sections, and it
forbids mentioning the compaction itself.

The three shipped instructions (compaction, optimizer, answers) share one shape: `# 角色定义`,
`## 核心能力`, `## 核心红线`, `## 工作流程`, `## 交付格式`. They live on three different tabs — Context,
Prompt optimization, Auto answers — but share the same skeleton, so editing one is a matter of keeping the
other two aligned. The defaults now live in `lib/prompts.js`
(`DEFAULT_COMPACT_PROMPT`, `DEFAULT_OPTIMIZER_PROMPT`, `DEFAULT_ASK_PROMPT`), which `lib/contextops.js` and `lib/ask.js` re-export, and
`test/prompts.test.mjs` pins the three properties worth protecting — the shared five-heading shape,
half-width punctuation in the instruction itself, and each prompt's own load-bearing clause — so a later
rewrite cannot drift.

Two clauses follow directly from how the output is consumed:

- **The optimizer instruction asks for no code block.** The rewrite is pasted straight into the composer,
  and the receiving side only strips a fence that wraps the whole answer. A prompt that asks for "a fenced
  block plus 1-2 tips outside it" leaves those tips in the draft that is about to be sent.
- **The compaction instruction's punctuation rule covers only the model's own prose.** Anything reproduced
  word for word (quoted text, the user's exact words, error messages, code, config values) keeps its original
  punctuation. This is the same requirement as "reproduce verbatim", stated once. When a split request
  arrives with a "segment N of M" or "merge" note, that note wins over the whole-conversation wording.

The same tab carries three more things about how much window is left:

- **Context usage** is the live total for the current session, built from the real system prompt, tool
  definitions, and conversation messages, next to the selected model's input window, the share in use, and
  the three-part split.
- The **automatic compaction** switch and its **trigger threshold** (75% by default) decide when this plugin
  compacts on its own, before the window is full. The trigger rides the same `agent/pre-step` event the platform
  engine uses, but this plugin runs it and writes no platform config. A profile may disable that engine outright
  (`dsh-compaction-basic` can be gated off as a whole, and a preset's nested row is not reachable through the
  config editor anyway), and then a saved switch would enforce nothing. The decision is made on the
  three-part real total described above, not the usage-anchored figure the platform panel prints at the top: on
  a long session that one reads 112K while the same request really carries 2.3M. Two compactions of one
  session are at least a minute apart, so a history still over the threshold right after being summarized does
  not pay for another summary on the very next step.
- **Segment when over the window** decides what happens once the history is larger than the summarizer's
  window. Off: the oldest part is dropped, only the newest records that fit are summarized, and the excerpt
  says how many were omitted. On: the span is cut into segments, each summarized in parallel, and a final
  request merges them into the one summary that replaces the span. Nothing is dropped, and no single request
  exceeds the window; a long conversation that used to hang or come back empty was running into exactly that
  request.
- Compaction measures first. A history past two thirds of the summarizer's window falls back to a head-and-tail
  excerpt when segmenting is off: the head keeps the goal and the constraints, the tail keeps whatever is in
  progress, and the omitted middle is marked explicitly. A span that reaches into the running turn is no
  different: the summarizer is handed the messages themselves, so the summary covers exactly what the
  checkpoint will replace.
- A summary cut off by the output limit is retried, not accepted. A truncated checkpoint would replace real
  history with a summary that stops mid-sentence, so the first attempt asks for exactly what the session
  already sends, and each retry doubles the output budget towards 64,000 tokens — the platform's own output
  reservation — leaving the history, the prompt and the model untouched. Only `max-tokens` is retried; an
  adapter failure surfaces on the first attempt instead of paying for the same error twice. If every rung is
  cut off the compaction is abandoned with the truncation named, and nothing half-written replaces the history.
- The compaction lock is opened before the summarizer is called, not after. A second request then answers
  "already in flight" instead of paying for the same summary twice, and the platform's own engine backs off
  rather than racing this one.

Clearing an already-cleared session is a no-op that reports success: rewriting one placeholder with another
identical one is not an error.

### Chat right-click menu

Right-click any conversation content in the chat for a small menu pinned next to the pointer (the
platform's shared context-menu component; Shift+F10 and the menu key work too, anchored at the row):

- **Row usage (read-only line)**: the row's own token weight and what the context has accumulated
  through it, measured by the same meter the panorama page uses. **Context usage up to here** reports
  the full split in a toast (row / accumulated / share of the surface / total).
- **Copy as Markdown**: copies the row as clean Markdown — message text under its role, tool calls as
  fenced argument blocks, tool results as fenced output. Reasoning is deliberately left out (it is the
  model's internal draft, not the reply).
- **Quote and reply**: inserts the row into the composer as a platform quote and focuses the input; if
  the composer declines the quote (busy sending), the text is copied instead.
- **View raw events**: opens the row's stored log events as pretty-printed JSON, exactly what a reload
  replays, with a copy button. This is the raw-event inspector of the menu; the Trajectory tab remains
  the full-session tool.
- **Collapse this turn / Expand this turn**: folds the clicked row's whole turn — messages, tool rows,
  retry receipts and the turn's usage tail — into its first surviving row, which grows a
  "Turn collapsed (n rows) · click to expand" hint. Clicking the row (or choosing Expand) unfolds it.
  Folding is view-only: nothing touches the context or the log.
- **Note…**: a per-row note stored on this device only (browser local storage); noted rows grow a 📝
  marker. Notes never travel to the model or the log.
- **Compact to here**: summarizes everything **above** the clicked message and keeps the clicked message
  and everything below verbatim. Same model, prompt and checkpoint card as Compact context; the cut ends
  at the last balanced position above the row, so the retained side never splits a tool-call/result pair.
- **Clear everything above (no summary)**: the same cut as Compact to here, but the history is deleted
  instead of summarized — no model call, no checkpoint card, no ledger row. The rows leave the context
  and the view exactly like a delete.
- **Delete**: removes the right-clicked content from the context and the view for good. On the model
  side, the smallest complete run around the row is rewritten into an empty `system/message`, which
  the platform projects to no message at all. On the view side, replaced rows normally stay in the
  transcript by platform design (a compaction marker only reports where the model stopped seeing
  history), so a delete also hides those rows: the reply's rows, tool rows and retry receipts leave
  the screen together with their process-group card, in sync. The durable log keeps the shadowed
  events inspectable ("View raw events" and the session log still show them). Deletion follows
  tool-call pairing: deleting a tool call also takes its result and the AI reply that issued it (a
  reply carrying tool calls cannot survive their removal), a multi-call reply is removed whole, and
  an AI reply takes its own calls and results along. A tool call that is still running cannot be
  deleted; wait for the turn to finish.
- **Multi-delete…**: arms a selection mode — click rows to select or deselect (Esc exits), then delete
  the whole selection in one action. Rows of one reply that expand to the same run are merged; rows
  between two selections are left alone.
- **Undo last delete**: undoes deletes that have not taken effect yet. A tombstone may only be
  recorded inside an open turn and step — anything else makes the stored log refuse to load (the bug
  class of real corrupted sessions) — so a delete made while no step is open waits in a queue and is
  written at the start of the next conversation step, and a delete made mid-step lands immediately.
  Undoing a queued delete restores the rows exactly — no log write, no residue. The delete toast
  carries an **Undo** button for the same purpose. Once the tombstone has landed the delete is final:
  the stored format cannot restore a tool result over a tombstone and a replacement can only insert
  one node, so multi-row runs have no sound way back — the menu says so instead of moving rows around.

The menu only appears on rows the Host can map back to context content: user input, AI replies, thinking,
tool calls, injected context and compaction cards. Rows built from log-only events — command receipts,
retry rows, turn errors — keep the browser's native menu, as do links, images and buttons. **Right-click
on selected text also keeps the native menu** (Copy lives there); click once to clear the selection and
the row menu appears. Unavailable actions are greyed out in place (nothing above to clear or compact,
nothing to fold). The deletion scope is spelled out in the label: a tool row reads "Delete the whole
reply it belongs to" and a compaction card "Delete this compaction summary (history stays compacted)".
"Compact to here" posts a "Compacting…" notice first, replaced by the outcome toast when the call
settles or fails.

All actions are direct calls (no command rows) and report their outcome in a toast. The concurrency
rules match the dock buttons: one context task per session at a time, and a request racing an in-flight
compaction is refused. Two boundaries are deliberate and documented rather than papered over: a delete
made while the session is idle is recorded at the start of the next conversation step (the platform
mints turn and step numbers, and a stored `system/message` must match an open turn and step), so a
quit before the next turn reverts an idle delete; and deleting a compaction card removes the summary
only — the history it replaced does not come back. "Regenerate this reply" is not offered: the
platform's retries are provider-policy driven and expose no user-triggered regeneration, and moving or
undoing a compaction point is not sound either (a replacement inserts exactly one node, so a
multi-row history cannot be restored in place) — delete the summary and compact-to-here at another
row instead.

### Auto answers

A model that needs a decision calls `ask_user_question` and stops until someone answers. This plugin can answer
that batch on your behalf so a run does not stall while you are away. It is **off by default**: with the switch
down the plugin delegates every batch unchanged and questions reach you exactly as they did before.

The mechanism is the platform's own. Questions are asked through a cordis waterfall on
`user-questions/request`, and any listener may answer — the first one that returns a batch wins. The plugin
registers one such listener with `prepend`, so it is consulted before the Client's own answerer puts a card on
screen (behind that answerer an automatic answer could never land). Answering is one direct `llm.stream` call
with the batch and the instruction, and no tools are passed: the model can only return text.

Every outcome that is not a confident answer hands the batch back down the chain: the switch off, a batch in a
forbidden zone, no routable model, an answer that does not parse, a label the question never offered, a failed
call, the wait limit. The question then reaches you as usual, so a defect here costs a slower card and never a
lost question.

With the switch on, the wait limit also governs the `ask_user_question` call itself. The plugin shadows that
tool for each agent with the platform's timed variant, so the foreground wait expires after the same number of
seconds instead of hanging until you answer. An expired call returns a **pending** result, not a skipped answer:
the question is projected as _continued_, a card stays in the conversation, and answering it later steers the
reply into the same turn. This is why a timeout never makes the question disappear. With the switch off, or the
limit set to `-1`, the shadow delegates to the platform's untimed wait and questions behave exactly as before.

Asked through `run_code`, the tool call lives inside that run's own execution budget (120 s by default, nested
waits included). When the budget expires the whole call fails, and a failed result discards the question along
with it — the half-filled card is gone and the model can only ask again. A nested call therefore ends its
foreground wait just before the budget would (about 110 s, or sooner when the limit is shorter) and returns
pending exactly as above; even when the budget does win and the call is aborted, the recorded sub-call outcome
is still pending rather than an error, the card stays answerable, and your reply arrives later as an
`answer_to_pending_question` user message.

**Never answered, whatever the switch says**: permission and approval prompts, plan reviews (any batch carrying
an `intent`), credentials and keys, api keys and one-time codes, deletion and anything irreversible, payment and
purchases, publishing and deployment. The check is a blunt keyword match over the question text and every option
label, deliberately over-eager: a false positive costs one card you read, a false negative has a model deciding
something it must never decide.

The **Auto answers** settings tab holds the switch, the instruction the answering model reads, its provider and
model (empty inherits the session's), and the wait limit. The limit is measured in seconds on the same scale
`ask_user_question` uses: `-1` waits with no limit, anything else must be a whole number from 1 to 2147483. That
range is the platform's own, so a value the tool would reject cannot be saved here either.

Answers are marked where you see them: the model's answer carries a trailing note naming the model that gave it
(`answered by <provider>/<model>`), inside the answer text itself, because the question service only carries
`{id, selected, custom}` and drops anything else. The spend is recorded in the tool ledger under `ask-answer`
and shown on the token overview as "answered N", beside compaction and optimization.

Answers are never written into the transcript either: the question card shows what was answered, and the next
turn's content is the model's own, so nothing an automatic answer decided can leak into a later summary as if
you had said it.

### Tool self-consumption ledger

The three tool groups above all call a model directly: compaction writes the summary, prompt optimization
rewrites the draft, and the answerer replies to a question. None of those calls is a session turn, so none of
their tokens ever appears in a session log — the panorama would quietly show a bill with a line missing.
`lib/ledger.js` closes that gap: each call appends one JSONL record to
`~/.dsh/storages/dsh-token-panorama/tool-usage.jsonl` and is priced with the same price sheet, peak rules and
`provider/model` key as a session call. The summary travels beside the session totals as its own labelled
block rather than being folded into them.

Records carry one of three purposes — `compaction`, `prompt-optimizer`, `ask-answer` — and
`toolUsageSummary` returns `byPurpose`, `byDay`, `totals` and `cost`, plus a compaction ROI built from
`savedTokens / consumedTokens`: the tokens of history the rewrite removed against the tokens the summarizer
spent to remove it. The `optimizer` and `answer` sub-blocks break out the other two; that `answer` block is
where the "answered N" line on the token overview comes from. Clear and Compact also append `surface` rows
with the `beforeTokens` / `afterTokens` counts of the swap, which feed ROI and the "clear N×" line — they are
bookkeeping, not model spend. When the adapter reports no usage, a character estimate is recorded and marked
`estimated` rather than reported as a confident zero.

A summary cut off by the output limit is retried with a larger budget rather than accepted half-written: only
`max-tokens` is retried, an adapter failure surfaces on the first attempt, and if every rung is truncated the
compaction is abandoned, so no half-written summary ever replaces the history. The ledger still records the
spend of each attempt, because those tokens were real whichever way the stream ended.

Appends are fire-and-forget: an accounting write must never fail the operation it accounts for. One torn line
is skipped on read rather than failing a snapshot. The panel shows the two cards **Tool self-consumption**
(`stat.tool*`) and **Compaction ROI** (`stat.compactROI*`) beside the session totals.

### Session statistics reset on Clear

After **Clear context** the conversation is empty, but the platform's own 「会话统计」 popup (that dashboard,
not this plugin's panel) is built from two deliberately monotonic whole-log folds — `sessionStats` and
`tokenUsage` — so it would otherwise keep showing the totals of a conversation that no longer exists. Paging
and compaction must not change those totals, and Compact does **not** reset them; only Clear does.

`lib/stats-reset.js` is a compatibility patch scoped to that popup. `installStatsReset` runs inside
`ctx.inject(['sessionProjections'])` and wraps the `apply()` of those two folds in the Host's live projection
registry: when a committed event is a clear-context marker, `apply` returns that unit's own `init()` — a zero
state that is by construction schema-valid, with no `stateVersion` bump and no copy of upstream logic.
Later activity accumulates from zero. Because every fold path reads `apply` at call time, the reset covers a
live `drive`, a lazy rebuild, a cold replay and a checkpoint restore alike; the emitted zero view wins on the
Client's higher-seq-wins projection store. Units that register after this plugin mounts are wrapped on arrival
too, and the wrapper undoes itself when the injection fiber is disposed on unmount.

The platform bundles are packed into a read-only `app.asar`, so no platform file is modified — the patch lives
entirely in the registry. A registry whose shape changes is a logged no-op rather than a crash, and
`test/stats-reset.test.mjs` pins marker recognition, that a normal compaction keeps accumulating, that
post-clear events count from zero, and that unload restores the original folds.

### Validation

The platform schema and the plugin each validate before a save lands: an unknown zone, a malformed `HH:MM`, a
negative price, an off-peak ratio outside (0, 1], or an unknown automatic mode is rejected with the offending
field named.

### Upgrading

A 1.0 configuration (one flat `peakWindows` list, six-field prices named `hitPeak` / `missPeak` / `outPeak`,
holidays as a date array) is migrated on read: the peak half becomes the listed price, a model that had an
off-peak rate is attached to the `standard` schedule, and the date array folds back into calendar keys. The
migration is read-only, so the file on disk keeps its old shape until you save from the window.

Every string in the window lives in the `ZH` / `EN` dictionaries in `client.js`, 285 keys with identical key
sets across both languages.

Saving goes through the platform's `configEditor` service, which validates the schema, writes the whole config
into the profile's `cordis.patch.yml`, and triggers a hot reload. The plugin validates once more first, so a bad
value comes back as a message naming the offending field instead of a Loader-level failure. When the profile has
no such service or no matching row, the window degrades to read-only and says why.

- **Holidays win over weekdays**: a listed day bills off-peak all day whatever weekday it falls on.
- **Validation runs at load**: an unknown zone, a malformed `HH:MM`, an impossible date, or a negative price
  is rejected with a message naming the offending field.

> DeepSeek's peak rule reads "Monday through Friday", so make-up working days (weekends worked for a holiday
> swap) still bill off-peak; the panel does not treat them as peak. Prices are per million tokens, matching the
> provider's published sheet.

## How the data is collected

- **Source**: the Host `sessionPersistence` service lists every session with an opaque `revision`. Sessions
  whose revision is unchanged are skipped. For the rest, the log's Zstandard frames are walked without
  inflating them, so only the frames appended since the last pass are decoded — a pass over an
  unchanged corpus decodes nothing at all, and one that has to re-read a session decodes its tail
  rather than its whole history.
- **Counting**: each `assistant/message` event carrying `data.usage` contributes one call. The total prefers
  `usage.totalTokens`, falling back to `inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens`.
- **Scope**: every session in the profile, including subagent sessions (`header.origin === 'subagent'`) and
  archived sessions; the footer counts main, subagent, and archived separately.
- **Session titles**: taken from the last `session/title` event in each session's own log, never from mutable
  metadata.
- **Archived flag**: read from `workspaceRegistry.archivedSessionIds`; when that service is absent the plugin
  treats the profile as having no archived sessions and every other figure stays correct.
- **Workspace**: taken from `cwd` in each session's header event (`type: "session"`); a session without one is
  grouped under "(no workspace)".
- **Lineage**: taken from `parentSession` in the same header event. A subagent whose parent is outside this
  report is shown as a top-level entry rather than dropped.
- **Buckets**: usage is keyed by the local calendar day of the event timestamp; billing additionally splits by
  hour, converted through the configured zone.
- **Cache**: the folded result is written to `~/.dsh/storages/dsh-token-panorama/usage-cache.json`
  (`CACHE_VERSION = 6`), written atomically via a temp file and rename. Each record also carries the
  byte offset and the highest sequence number it has folded, which is what lets the next pass resume.
- **Projection seed**: when the Host's `sessionProjections` service is present, the plugin registers its
  own fold (`tokenPanoramaUsage`) so the Host keeps it current as events are committed. A session whose
  projection row is already at the log's end is adopted without reading the log at all. The row is used
  only after its state version, zone, watermark and log identity all agree; anything else falls back to
  reading the log, so the seed can save work but never change an answer. Without the service the plugin
  works as before. An unreadable log is remembered by revision for ten minutes instead of being decoded
  again on every pass.
- **Accuracy**: totals are exactly the sum of the underlying `usage` records; the panel never estimates. Session
  rows follow the selected range, their sum over any day equals that day's heatmap figure exactly, and the
  hourly cost is rolled into the day, model, and session dimensions, whose sums all equal the grand total.

## HTTP API

The Host registers a prefix route at `/token-stats/api`. Every request must pass the platform's own
Host/Origin fence (`ctx.connection.requestRejection`) and be `POST` with a JSON body.

| Method                                                                  | Body                                                  | Purpose                                                                                                                                                                                         |
| ----------------------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `summary`                                                               | `{}`                                                  | Return the current snapshot, re-scanning only changed sessions.                                                                                                                                 |
| `summary`                                                               | `{"refresh": true}`                                   | Distrust this plugin's folds and rebuild them, still seeding from any Host projection row that proves itself.                                                                                   |
| `refresh`                                                               | `{}`                                                  | Alias for a forced refresh.                                                                                                                                                                     |
| `config`                                                                | `{}`                                                  | Return the live config, its field list, and editability. `models` carries the Host's live model catalog (each entry with its context window).                                                   |
| `saveConfig`                                                            | `{"value": {...}}`                                    | Validate and persist a config; returns it with the field list. Automatic compaction runs in this plugin and writes no platform config, so there is no "did the mirror land" field.              |
| `restoreConfig`                                                         | `{"position": 0}`                                     | Write the backup at `position` (0 = newest) back through `saveConfig`, snapshotting the current one too; returns the saved config, field list and `restoredAt`. A missing position answers 404. |
| `holidays`                                                              | `{}`                                                  | Force a re-fetch; returns whether it changed and the per-year list.                                                                                                                             |
| `clearContext`                                                          | `{"sessionId": "..."}`                                | Replace that session's whole surface with a placeholder.                                                                                                                                        |
| `compactContext`                                                        | `{"sessionId": "..."}`                                | Summarize that session with a direct model call and replace the surface.                                                                                                                        |
| `deleteMessage`                                                         | `{"sessionId": "...", "nodeKey": "..."}`              | Delete the right-clicked chat row's content (with its paired tool call/result) from the context, replacing the run with an empty system node.                                                   |
| `deleteMessages`                                                        | `{"sessionId": "...", "nodeKeys": ["..."]}`           | Multi-select batch delete: delete several rows in one action, merging overlapping runs and keeping unselected rows between them.                                                                |
| `clearThrough`                                                          | `{"sessionId": "...", "nodeKey": "..."}`              | Delete everything above the row without summarizing (the "clear to here" cut), leaving the row and everything below untouched.                                                                  |
| `undoDelete`                                                            | `{"sessionId": "...", "runIds": ["..."]}`             | Drop queued deletes that have not been written yet (`runIds` optional: defaults to the latest delete group).                                                                                    |
| `rowInfo`                                                               | `{"sessionId": "...", "nodeKey": "..."}`              | Read-only menu lookup: the row's tokens, cumulative tokens through it, and which actions apply.                                                                                                 |
| `turnRows`                                                              | `{"sessionId": "...", "nodeKey": "..."}`              | The clicked row's whole turn as row keys (for folding), with representative-row candidates.                                                                                                     |
| `nodeMarkdown`                                                          | `{"sessionId": "...", "nodeKey": "..."}`              | The row's content rendered as clean Markdown (copy-as-Markdown source).                                                                                                                         |
| `nodeEvents`                                                            | `{"sessionId": "...", "nodeKey": "..."}`              | The row's raw stored log events, for the raw-event viewer.                                                                                                                                      |
| `compactThrough`                                                        | `{"sessionId": "...", "nodeKey": "..."}`              | Compact everything above the row into a summary, leaving the row and everything below unchanged.                                                                                                |
| `contextPressure`                                                       | `{"sessionId": "..."}`                                | Measure one session: total tokens, the system/tools/messages split, the routed model's context window, and the share in use.                                                                    |
| `optimizePrompt`                                                        | `{"sessionId": "...", "text": "...", "route": {...}}` | Rewrite the composer draft with the optimizer model and return only the rewritten text; `text` is required, `route` is an optional provider/model hint.                                         |
| `report`                                                                | `{"period": "week"}`                                  | Build a day / week / month report from the current snapshot; returns totals, top models, top workspaces and highlights.                                                                         |
| `priceSync`                                                             | `{"onlyMissing": true}`                               | Best-effort fetch of a public price sheet; never writes config. The manual sheet stays authoritative.                                                                                           |
| `budgetAction`                                                          | `{"sessionId": "..."}`                                | If enabled and out of cooldown, compact the open session on a budget breach and POST a webhook when configured.                                                                                 |
| `status`, `pricePresets`, `applyPresets`, `configBackups`, `clearCache` | see the settings window                               | Session/lock status, built-in price presets, the config backup ring, and a forced cache rebuild.                                                                                                |

Response shape:

```json
{
  "ok": true,
  "value": {
    "generatedAt": 1793511000000,
    "lastScanAt": 1793510999000,
    "scan": null,
    "sessions": { "total": 0, "subagent": 0, "main": 0, "archived": 0 },
    "totals": {
      "input": 0,
      "output": 0,
      "cacheRead": 0,
      "cacheWrite": 0,
      "total": 0,
      "calls": 0
    },
    "days": [["2026-11-01", 0, 0, 0, 0, 0, 0, 0]],
    "models": [["deepseek-v4.1-flash", 0, 0, 0]],
    "cache": { "hits": 0, "misses": 0, "hitRate": 0 },
    "billing": {
      "currency": "CNY",
      "timeZone": "Asia/Shanghai",
      "cost": 0,
      "peakCost": 0,
      "offPeakCost": 0,
      "peakTokens": 0,
      "offPeakTokens": 0,
      "peakCalls": 0,
      "offPeakCalls": 0,
      "hitRate": 0,
      "hits": 0,
      "misses": 0,
      "priced": ["deepseek-v4.1-flash"],
      "unpriced": []
    },
    "sessionRows": [],
    "firstDay": "2026-10-30",
    "lastDay": "2026-11-01"
  }
}
```

`days`, `hours` and `models` rows are `[key, input, output, cacheRead, cacheWrite, total, calls, cost,
peakInput, peakOutput, peakCacheRead, peakCacheWrite, peakTotal, peakCalls, peakCost]`. The `models` key
and every `slotRows` model field are `provider/model` (or a bare model id for older logs without a
provider). `sessionRows`
rows are `[sessionId, title, createdAt, isSubagent(0|1), isArchived(0|1), total, calls, parentId,
dayRows, cost, workspace, slotRows, models]`, where `dayRows` is `[day, …]` and `slotRows` is
`[hour, model, input, output, cacheRead, cacheWrite, total, calls, cost, isPeak(0|1)]`. Archive state
comes from `workspaceRegistry.archivedSessionIds`; archived sessions keep their logs on disk, so they
also appear in `sessionPersistence.list()`.

Slots are the finest fact the Host has, so the Client can narrow a session to a range and a model from the
row alone. The peak flag travels with them because only the Host knows the schedule and the holiday calendar,
and a second copy of those rules in the Client would eventually disagree with it.

Three extra per-model fields let the Client narrow the whole page to one model without a second request:

- `modelDays`: `[model, dayRows]`, used to rebuild that model's trend and heatmap over any range.
- `modelHours`: `[model, hourRows]`, the hour-grain twin of `modelDays`.
- `modelBilling`: `[model, {cost, peakCost, offPeakCost, peakTokens, offPeakTokens, peakCalls,
offPeakCalls, hits, misses}]`, used to rebuild its cost, peak/off-peak and hit-rate figures.

Each family sums back to the global `totals` and `billing` exactly.

## Package layout

```
package.json        manifest: exports, dsh.bundle.patch, dsh.client, engines
cordis.patch.yml    inserts this bundle into the profile patch
index.js            Host entry: Config validation, HTTP route, plugin lifecycle
lib/time.js         Zone math, hour bucketing, numeric normalisation
lib/scan.js         Folding session events into hour × model slots
lib/schema.js       Config schema, default price sheet, field descriptions
lib/billing.js      Peak rules, pricing, legacy-config migrations
lib/holidays.js     Network fetch, per-year cache, built-in seed
lib/contextops.js   Surface replacement for clear / compact, the real three-part measurement, segmentation,
                    and the compaction/optimizer default instructions
lib/ask.js          The question answerer: forbidden-zone screen, answer validation, the answering model call,
                    and its default instruction
lib/store.js        Revision-keyed cache, the frame-level scan, and the snapshot (per day / per model)
lib/frames.js       Walking a stored log's Zstandard frames to decode only what is new
lib/projection.js   The tokenPanoramaUsage projection unit the Host keeps current
lib/stats-reset.js  Zero the platform's 会话统计 folds at a clear marker (a reversible projection-registry patch)
lib/ledger.js       The tool self-consumption ledger (tool-usage.jsonl) and its priced summary
lib/prompts.js      Shared instruction defaults and the prompt loaders
lib/insights.js     Pure derivations drawn from the snapshot's day rows
lib/metrics.js      Runtime-metric folds: latency, tools, errors, turns and context pressure
lib/price-sync.js   Optional best-effort price-sheet fetch, normalization and merge
lib/report.js       Periodic report generation (CSV / Markdown) from one snapshot
lib/locale-ja.js    Japanese fallback locale built on the full English dictionary
lib/http.js         Request body reading and JSON responses
client.js           Client half: panel, heatmap, trend chart, session tree, workspaces, export
locale/en.json      plugin metadata (English)
locale/zh.json      plugin metadata (Chinese)
icon.svg            plugin icon (reachable via the "./icon" export)
icon-prompt-optimize.svg  Optimize button icon (the same graphic is inlined in client.js)
```

UI strings live in `client.js` (`ZH` / `EN`) and register through `ctx.locale.register`; the `locale/*.json`
files only carry the plugin title and description shown by the Plugins page.

`schemastery` is resolved at runtime from the profile directory (see `schemaLibrary()`) and is deliberately
**absent from `package.json` `dependencies`**: this bundle installs as a `link:`, so its own dependencies are
never installed, and declaring one would only make the module fail to load.

## Notes and limits

- The heatmap, trend, and billing use the configured `timeZone` (default `Asia/Shanghai`, matching how DeepSeek
  bills), not the machine's local zone.
- A very long history renders one heatmap column per week; the strip scrolls horizontally rather than shrinking
  below legibility.
- Usage is attributed to models exactly as recorded; sessions predating usage reporting contribute nothing.
- A model absent from the price sheet bills at `defaultPrice`, and the cost card names it rather than pricing it
  silently.
- Make-up working days bill off-peak per the rule's literal wording; switch a schedule to Custom and tick those
  weekdays to count them as peak.
- The bundle reads session persistence and the archive list, registers one HTTP prefix route, and exposes one
  Config schema.
- The context actions rewrite the session surface (the `compaction/*` pair plus one surface replacement), so they
  need four platform services: `commands`, `tokenMeter`, `agents`, and `llm`. On a profile missing any of them
  those two buttons and commands are unavailable there; the statistics are unaffected. Replaced events are never
  deleted from the log.
- A compaction cannot rewrite until the model has finished writing, so one run takes as long as the session
  length and chosen model require. The session stays usable throughout: the rewrite waits for it to go idle.
