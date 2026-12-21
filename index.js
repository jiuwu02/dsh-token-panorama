/**
 * dsh-token-panorama — Host half.
 *
 * Reads every stored session's event log through the `sessionPersistence`
 * service, folds the `usage` carried by each `assistant/message` event into
 * hourly, per-model slots, keeps the result in a revision-keyed local cache,
 * prices those slots against the configured billing rules, and serves the
 * result to the Client half over a fenced HTTP route.
 *
 * The session log is the only source of truth: the cache is a derived read
 * model whose entries are invalidated by the persistence service's own opaque
 * `revision` token, so an append only costs a re-read of the session that
 * changed.
 *
 * The modules under `lib/` split the work by concern: time math, event
 * folding, the config schema, billing, the cache, and the HTTP primitives. This
 * file only wires them to the plugin lifecycle.
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import { count, hourKey } from "./lib/time.js";
import { Config, CONFIG_FIELDS, PEAK_MODES } from "./lib/schema.js";
import { billingRules, isPriced, migrateCalendars } from "./lib/billing.js";
import { HolidayStore } from "./lib/holidays.js";
import { UsageIndex, storageDirOf } from "./lib/store.js";
import { usageProjection } from "./lib/projection.js";
import { readBody, writeJson } from "./lib/http.js";
import { translatorFor } from "./lib/i18n.js";
import { toolUsageSummary } from "./lib/ledger.js";
import { installStatsReset } from "./lib/stats-reset.js";
import { applyPricePreset, pricePresetCatalog } from "./lib/prices.js";
import { answerQuestions, shouldDefer } from "./lib/ask.js";
import { installTimedAsk } from "./lib/timed-ask.js";
import { buildReport } from "./lib/report.js";
import {
  fetchPriceCatalog,
  mergePriceRows,
  priceSyncSummary,
} from "./lib/price-sync.js";
import {
  dataHealth,
  movingAverage,
  periodComparison,
  rateSeries,
  toolBreakdown,
} from "./lib/insights.js";
import {
  agentForSession,
  clearContext,
  clearThroughNode,
  compactContext,
  compactThroughNode,
  deleteChatNode,
  deleteChatNodes,
  flushPendingTombstones,
  hiddenRowKeys,
  hiddenRowKeysForSession,
  inspectEntryState,
  measureContext,
  nodeEvents,
  nodeMarkdown,
  optimizePrompt,
  rowInfo,
  taskLocksFor,
  turnRows,
  undoDelete,
} from "./lib/contextops.js";

/** The store exposes the aggregated metric fold as a plain snapshot field. */
const usageMetricsOf = (doc) => doc?.metrics ?? null;

export const name = "dsh-token-panorama";
// `commands` joins the list because the two context commands are registered at
// apply time, and `tokenMeter`/`agents` because the context operations read them
// directly: a service is only readable once declared, and the failure mode is a
// thrown error at first use rather than a missing dependency at load. `llm` is
// here for the same reason — compaction calls it directly, and the settings
// page lists the models this profile can actually route, with the context
// window each one declares. The panel's own reads still go through `ctx.get`
// so it keeps working on a profile that has dropped one of them.
//
// `subagents` used to be here and is deliberately gone: compaction no longer
// delegates, so declaring the service would claim a dependency nothing reads.
export const inject = [
  "webServer",
  "connection",
  "sessionPersistence",
  "commands",
  "tokenMeter",
  "agents",
  "llm",
];

/**
 * Re-exported so the Loader sees the schema on the plugin entry, which is where
 * it looks for it. The schema itself lives in `lib/schema.js` with the field
 * descriptions the Client renders.
 */
export { Config };

/** Prefix route owned by this plugin. */
const ROUTE = "/token-stats/api";

/** Package name of the declarative Agent preset rows that host the official engines. */
const AGENT_PRESET_PLUGIN = "@deepseek-ai/dsh-agent-preset";
/** Package name of the official compaction backend mounted inside each preset. */
const OFFICIAL_COMPACTION_PLUGIN = "@deepseek-ai/dsh-compaction-basic";

/**
 * Mirror a compaction route into every official backend row of one preset.
 *
 * The official backend reads `summarizationProvider` and `summarizationModel`
 * from its own preset-scoped configuration. Those two fields are the route to
 * synchronize; thresholds, retention and output budget stay with the official
 * engine so this plugin does not silently take over its pressure policy.
 * @param plugins - a preset's plugin rows, including nested groups.
 * @param provider - the trimmed provider summaries should run on.
 * @param model - the trimmed model summaries should run on.
 * @returns how many official rows were found and whether any value changed.
 */
function mirrorOfficialCompactionRoute(plugins, provider, model) {
  let found = 0;
  let changed = false;
  const visit = (rows) => {
    if (!Array.isArray(rows)) return;
    for (const row of rows) {
      if (row === null || typeof row !== "object") continue;
      if (row.name === OFFICIAL_COMPACTION_PLUGIN) {
        found += 1;
        const current =
          row.config !== null &&
          typeof row.config === "object" &&
          !Array.isArray(row.config)
            ? row.config
            : {};
        const currentProvider =
          typeof current.summarizationProvider === "string"
            ? current.summarizationProvider
            : "";
        const currentModel =
          typeof current.summarizationModel === "string"
            ? current.summarizationModel
            : "";
        if (currentProvider !== provider || currentModel !== model) {
          row.config = {
            ...current,
            summarizationProvider: provider,
            summarizationModel: model,
          };
          changed = true;
        }
      }
      // A nested `cordis:group` keeps its children in `config` as an array.
      if (Array.isArray(row.config)) visit(row.config);
    }
  };
  visit(plugins);
  return { found, changed };
}

/**
 * How long a failed automatic compaction suppresses its own retry.
 *
 * A retry is worth making once the session has moved on — the summarizer route
 * may have recovered, or the lock may have cleared — but not on every step of a
 * turn that keeps failing for the same reason. A minute is long enough that a
 * broken route costs one subagent per minute instead of one per step, and short
 * enough that a transient failure is retried while the user is still watching.
 */
const AUTO_RETRY_MS = 60_000;

export function apply(ctx, config) {
  const holidays = new HolidayStore(ctx);
  let rules = billingRules(config ?? {}, holidays.sets());

  /**
   * Re-publish the projection unit against the current rules.
   *
   * Replaced once the registry is available, and a no-op until then: a profile
   * without the service behaves exactly as it did before the unit existed.
   */
  let syncProjection = () => {};
  /** The live usage projection registration, replaced when rules change. */
  let registration;

  /**
   * Release the current usage projection registration, if any.
   *
   * `register()` returns a callable thenable in current DSH: calling it
   * releases synchronously (the documented legacy path), while the resolved
   * handle exposes `dispose()` for the newer async path. Prefer `dispose()`
   * when the resolved handle carries it; fall back to calling the thenable so
   * older hosts and simple test doubles keep working.
   */
  const disposeProjection = () => {
    const current = registration;
    registration = undefined;
    if (current === undefined || current === null) return;
    if (typeof current.dispose === "function") {
      Promise.resolve(current.dispose()).catch((error) => {
        ctx.logger?.warn?.(
          `dsh-token-panorama: could not dispose the usage projection: ${String(error)}`,
        );
      });
      return;
    }
    if (typeof current === "function") {
      try {
        current();
      } catch (error) {
        ctx.logger?.warn?.(
          `dsh-token-panorama: could not dispose the usage projection: ${String(error)}`,
        );
      }
    }
  };

  const index = new UsageIndex(ctx, rules);
  /**
   * When each session last failed an automatic compaction, keyed on the session
   * object itself.
   *
   * Weak so a closed session leaves nothing behind, and keyed on the identity
   * rather than the id so a reopened log starts clean. The value is when the
   * attempt started; see `autoCompactStep` for why success does not clear it.
   */
  const autoAttempts = new WeakMap();

  /**
   * Host-side copy, resolved per call.
   *
   * The strings this module produces become finished text in the session log,
   * so they are translated here rather than in the Client. Reading the
   * preference on each call — instead of once at apply time — is what makes a
   * language switch take effect on the next button press.
   */
  const t = (key, values) => translatorFor(ctx)(key, values);

  /**
   * Re-price against the holiday cache as it stands.
   *
   * A year's dates landing in the cache changes which days bill at the peak
   * rate, so the rules are rebuilt rather than patched: `billingRules` is the
   * one definition of how config and calendars become a price sheet, and
   * running it again is cheaper than keeping a second, partial updater in
   * sync with it.
   */
  const reprice = () => {
    rules = billingRules(config ?? {}, holidays.sets());
    index.rules = rules;
    syncProjection();
  };

  /**
   * Contribute the usage fold to the Host's projection registry.
   *
   * The registry folds every committed session event once, while the events are
   * still in memory, and a companion service persists those states to disk. A
   * scan can then seed from a session's stored row instead of inflating its log,
   * which is the difference between opening the panel and reading 230 MB of
   * compressed history.
   *
   * The service is optional — a profile can drop it — so it is declared through
   * `ctx.inject` rather than the plugin's own `inject` list: the callback runs
   * when the service arrives and its fiber is disposed when the service goes,
   * which also disposes the registration. Nothing here can keep the plugin from
   * loading.
   *
   * The unit is replaced whenever the rules are rebuilt, because its hour
   * buckets depend on the configured zone and a cell cannot be re-keyed: only a
   * fresh `init` gives it the new zone. The state carries the zone it was folded
   * in, so a reader that sees a mismatch folds from the log instead of billing
   * one event into two clocks.
   */
  /**
   * Projection registrations are replaced when the billing rules change (the
   * zone is captured by the unit), so the previous handle is disposed before
   * the next registration. Since DSH 0.2.1-rc.2 `register` resolves (as a
   * callable thenable) to a handle with `dispose()`; calling it still
   * releases synchronously, but the handle has to be kept for the async
   * disposal path so a slow rejection is observed instead of leaking.
   */
  ctx.inject(["sessionProjections"], (inner) => {
    const projections = inner.sessionProjections;
    // Zero the platform's 「会话统计」dialog when this session's context is
    // cleared. The two whole-log folds live in a read-only bundled package, so
    // their apply functions are wrapped in the live registry instead: the
    // reset state is each unit's own schema-valid init(). The patch rides this
    // same fiber and is undone when the service disappears.
    const undoStatsReset = installStatsReset(projections, (message) =>
      ctx.logger?.warn?.(`dsh-token-panorama: ${message}`),
    );
    syncProjection = () => {
      const schema = projectionSchema();
      // Without a schema the unit would checkpoint rows nobody can read back:
      // `viewCheckpoint` serves only units that carry a wire view.
      if (schema === undefined) return;
      disposeProjection();
      try {
        registration = projections.register(
          usageProjection({ timeZone: rules.timeZone, hourKey, schema }),
        );
        // The registry reports registration failures asynchronously through
        // the returned thenable; attach a handler so a refused unit is logged
        // and never surfaces as an unhandled rejection, and so the plugin
        // keeps serving the panel from its own cache.
        Promise.resolve(registration).catch((error) => {
          ctx.logger?.warn?.(
            `dsh-token-panorama: could not register the usage projection: ${String(error)}`,
          );
        });
      } catch (error) {
        // A registry that refuses the unit — another copy already claimed the
        // key at a different state version, say — must not stop the plugin: the
        // panel reads logs exactly as it did before this unit existed.
        registration = undefined;
        ctx.logger?.warn?.(
          `dsh-token-panorama: could not register the usage projection: ${String(error)}`,
        );
      }
    };
    syncProjection();
    inner.effect(
      () => () => {
        undoStatsReset();
        disposeProjection();
        syncProjection = () => {};
      },
      "dsh-token-panorama: usage projection",
    );
  });

  /**
   * The four-digit years the usage corpus spans, plus the current one.
   *
   * The current year is always included so today bills against a calendar
   * that may not be cached yet, and years the data never touched are never
   * fetched — one request per year the panel can actually show.
   * @returns the years to keep in the holiday cache.
   */
  const neededYears = () => {
    const years = new Set([String(new Date().getFullYear())]);
    for (const record of index.records.values())
      for (const slot of record.slots) years.add(String(slot[0]).slice(0, 4));
    return [...years];
  };

  /**
   * Fill the holiday cache for every year the data spans, then re-price.
   *
   * Called before any snapshot is built, so the numbers a request returns
   * already account for the calendar of the days they cover. Once the cache
   * is warm this costs no network traffic at all.
   * @param force - re-fetch even published years.
   * @returns true when the cache changed and the rules were rebuilt.
   */
  const ensureHolidays = async (force = false) => {
    const changed = await holidays.ensure(neededYears(), force);
    if (changed) reprice();
    return changed;
  };
  /**
   * Whether a request may reach the token route.
   *
   * Since DSH 0.3 the WebServer admits every named route before dispatch and
   * hands the handler the admitted Peer; Connection's `requestRejection` and
   * the old BrowserAuth helpers are gone. A live Peer with the owner
   * principal is the whole gate now. Older hosts (and test doubles) pass no
   * Peer at all, so they still go through the legacy source check when it
   * exists.
   * @param req - the incoming request.
   * @param peer - the admitted Peer, when the host supplies one.
   * @returns true when the request is allowed.
   */
  const fence = (req, peer) => {
    if (peer !== undefined) {
      if (peer?.signal?.aborted) return false;
      const kind = peer?.principal?.kind;
      return kind === undefined || kind === "owner";
    }
    const connection = ctx.connection;
    if (typeof connection?.requestRejection === "function")
      return (
        connection.requestRejection({ headers: req.headers }) === undefined
      );
    return true;
  };

  /**
   * The config backup ring: the last few values this row held.
   *
   * The schema only proves a value is legal — a legal price in the wrong row
   * still silently mis-prices everything — so every save writes the value it
   * is about to replace into this ring first, and the settings window can put
   * one back. The ring lives in this plugin's storage directory because the
   * config document itself belongs to the platform; five entries is enough to
   * undo a run of bad edits without becoming a second config store.
   */
  const BACKUP_LIMIT = 5;
  const backupPath = () => join(storageDirOf(ctx), "config-backups.json");

  /** Read the ring, oldest last; an unreadable ring reads as empty. */
  const readBackups = async () => {
    try {
      const parsed = JSON.parse(await readFile(backupPath(), "utf8"));
      return Array.isArray(parsed) ? parsed.slice(0, BACKUP_LIMIT) : [];
    } catch {
      return [];
    }
  };

  /** Persist the ring atomically; a failure must not fail the save it guards. */
  const writeBackups = async (list) => {
    try {
      const path = backupPath();
      await mkdir(join(path, ".."), { recursive: true });
      const staged = `${path}.tmp`;
      await writeFile(staged, `${JSON.stringify(list)}\n`, "utf8");
      await rename(staged, path);
    } catch (error) {
      ctx.logger?.warn?.(
        `dsh-token-panorama: could not write config backups: ${String(error)}`,
      );
    }
  };

  /**
   * Push one config value onto the ring.
   * @param value - the value being replaced.
   */
  const pushBackup = async (value) => {
    const list = await readBackups();
    list.unshift({ at: Date.now(), value });
    await writeBackups(list.slice(0, BACKUP_LIMIT));
  };

  /**
   * The Loader entry that owns this plugin's config row.
   *
   * `configEditor` addresses rows by patch id, so the only reliable way to name
   * our own row is to match the entry the Loader itself resolved for this
   * package. When the service or the row is missing the getter returns
   * undefined and the settings modal reports that settings are read-only.
   * @returns the entry, or undefined when this profile cannot edit it.
   */
  const ownEntry = () => {
    const editor = ctx.get("configEditor");
    if (editor === undefined) return undefined;
    try {
      const entries = editor.entries();
      return entries.find((entry) => entry.options?.name === name);
    } catch {
      return undefined;
    }
  };

  /**
   * Read the configuration that is currently written in the active profile.
   *
   * The `config` argument is the value captured when this fiber applied. It is
   * normally correct, but a settings save can reconcile the Loader while an
   * old request is still finishing. Reading the profile row first makes the
   * configuration file the source of truth for every subsequent operation and
   * lets the save route verify what the runtime can read back.
   * @returns the effective, schema-normalized profile configuration.
   */
  const runtimeConfig = () => {
    const editor = ctx.get("configEditor");
    const entry = ownEntry();
    if (editor !== undefined && entry !== undefined) {
      try {
        const row = editor
          .configuration()
          .find((candidate) => candidate.entry === entry);
        if (row !== undefined) {
          const inherited =
            row.inherited !== null && typeof row.inherited === "object"
              ? row.inherited
              : {};
          const override =
            row.override !== null && typeof row.override === "object"
              ? row.override
              : {};
          return Config({ ...inherited, ...override });
        }
      } catch {
        /* fall back to the Loader value when the row is being reconciled */
      }
    }
    return config ?? {};
  };

  const ROUTE_CONFIG_KEYS = [
    "compactProvider",
    "compactModel",
    "optimizerProvider",
    "optimizerModel",
    "askProvider",
    "askModel",
  ];

  /**
   * Compact this session if its real context total has reached the threshold.
   *
   * The trigger lives here rather than in the platform's own engine because a
   * profile is free to disable that engine: `dsh-compaction-basic` can be gated
   * off at config level, and its row may sit inside an agent preset where the
   * config editor cannot reach it. A switch that only wrote `auto` there saved a
   * value nothing read. Owning the trigger is what makes the setting do
   * something on this profile, and on any profile that mounts a different
   * engine or none at all.
   *
   * Four conditions must hold, and each one is a reason a compaction would
   * otherwise fail or duplicate work:
   *
   * - the switch is on, and the session was routed with a known window;
   * - the measured three-part total, divided by that window, reaches the
   *   threshold — the same numbers the settings panel draws;
   * - the session is not already compacting, which `compactContext` checks
   *   itself rather than duplicating here;
   * - no attempt failed within the last minute. A retry that cannot succeed —
   *   a summarizer route that errors, a surface that refuses to shrink, a lock
   *   another engine holds — would otherwise fire on every single step and pay
   *   for a subagent each time. Keying that guard on the log tail would not
   *   help: a running turn appends to the tail continuously, so the guard would
   *   never hold. Only elapsed time bounds the cost.
   *
   * A subagent session is skipped: it inherits a parent's history and compacting
   * it would rewrite a log the user never opened.
   * @param agent - the agent about to take a step.
   * @returns whether a compaction ran.
   */
  const autoCompactStep = async (agent) => {
    const current = runtimeConfig();
    if (current?.autoCompact !== true) return false;
    const session = agent?.session;
    if (session === undefined || session === null) return false;
    // A child agent's session carries `origin: "subagent"`; its surface belongs
    // to the parent's request, not to something the user can inspect.
    if (session.header?.origin === "subagent") return false;
    const measured = measureContext(ctx, session);
    if (measured === null || measured.totalTokens === 0) return false;
    // The session route is authoritative for pressure. The compaction route can
    // have a larger or smaller window, but it is only the destination for the
    // summary request and must not decide when the live conversation is full.
    const requested = session.requestHeader?.()?.config;
    const provider =
      typeof requested?.provider === "string" ? requested.provider.trim() : "";
    const model =
      typeof requested?.model === "string" ? requested.model.trim() : "";
    const llm = ctx.get("llm");
    if (llm === undefined || !provider || !model) return false;
    let contextWindow = null;
    try {
      const info = await llm.resolveModelInfo(provider, model);
      contextWindow = info?.context?.contextWindow ?? null;
    } catch {
      return false;
    }
    if (!Number.isInteger(contextWindow) || contextWindow <= 0) return false;
    const threshold = current?.autoCompactThreshold ?? 0.75;
    if (measured.totalTokens / contextWindow < threshold) return false;
    // Recorded before the attempt, not after, so two steps dispatching at once
    // cannot both pay for the same summary. The entry is kept for the whole
    // window rather than cleared on success: a session that is still over the
    // threshold right after a compaction would otherwise compact again on the
    // very next step, paying a subagent per step to shrink a history that has
    // barely grown. One compaction a minute is the floor; a healthy session
    // spends minutes between crossings, so it never notices.
    const previous = autoAttempts.get(session);
    if (previous !== undefined && Date.now() - previous.at < AUTO_RETRY_MS)
      return false;
    autoAttempts.set(session, { at: Date.now() });
    // Two refusals worth catching before paying for a summary: a compaction
    // already open, and a surface that has moved since it was measured. Both
    // throw from `compactContext`, and both are normal rather than faults.
    try {
      const result = await compactContext(ctx, agent, compactOptions());
      return result !== null;
    } catch (error) {
      // Automatic compaction is a background improvement: a session that cannot
      // be compacted right now must still take its step, so the failure is
      // logged and the turn continues — the same tradeoff the platform's engine
      // makes when it warns and returns `next()`.
      ctx.logger?.warn?.(
        `dsh-token-panorama: automatic compaction skipped: ${String(error)}`,
      );
      return false;
    }
  };

  /**
   * Register the pre-step trigger, when this composition dispatches that event.
   *
   * The listener answers the same `agent/pre-step` waterfall the platform's
   * engine uses and always calls `next()`, so it can only ever delay a step, not
   * veto one. A composition without the event keeps working: the settings page
   * and the two commands do not depend on it, and `autoCompactStep` remains
   * available to them.
   */
  const registerAutoCompaction = () => {
    if (typeof ctx.on !== "function") return;
    ctx.on("agent/pre-step", async (payload, next) => {
      try {
        await autoCompactStep(payload?.agent);
      } catch (error) {
        ctx.logger?.warn?.(
          `dsh-token-panorama: pre-step compaction failed: ${String(error)}`,
        );
      }
      return typeof next === "function" ? next() : undefined;
    });
  };

  /**
   * Register the landing point for queued delete tombstones.
   *
   * A delete made while no step is open waits in `pendingDeletes`; the engine
   * announcing a `step/start` is the first moment a `system/message` can name
   * an open turn and step, and it arrives before that step builds its request,
   * so the deleted run never reaches the model. A composition without
   * `session/event` keeps working: the runs simply land at the next delete's
   * own flush.
   */
  const registerDeleteFlush = () => {
    if (typeof ctx.on !== "function") return;
    ctx.on("session/event", (subject, event) => {
      if (event?.type !== "step/start") return;
      try {
        flushPendingTombstones(ctx, subject);
      } catch (error) {
        ctx.logger?.warn?.(
          `dsh-token-panorama: queued delete flush failed: ${String(error)}`,
        );
      }
    });
  };

  /**
   * Register the answerer that can answer a question batch on the user's behalf.
   *
   * The platform asks through a cordis waterfall, so any listener on
   * `user-questions/request` may answer and the first one that returns a batch
   * wins. `prepend` is what makes this default-off feature possible at all:
   * without it the Client's own answerer runs first, the human card is already
   * on screen, and an automatic answer could never land.
   *
   * Delegating is the default outcome, not the exception. Every path that is
   * not a confident automatic answer calls `next()`: the switch being off, a
   * batch inside a forbidden zone, a route this profile cannot resolve, an
   * empty or malformed model answer, a failed call, a timeout. The question
   * then continues down the chain exactly as it did before this listener
   * existed, so a bug here costs a slower card, never a lost question.
   *
   * The route's `signal` is forwarded, and the wait budget is composed with it
   * through `AbortSignal.any`, so an aborted turn and an expired budget both end
   * the same way — the batch goes back to the human.
   */
  const registerAnswerer = () => {
    if (typeof ctx.on !== "function") return;
    ctx.on(
      "user-questions/request",
      async (request, next) => {
        const options = askOptions();
        try {
          if (!options.enabled) return next();
          if (shouldDefer(request)) return next();
          const answer = await answerQuestions(ctx, request, options);
          if (answer === null) return next();
          return answer;
        } catch (error) {
          ctx.logger?.warn?.(
            `dsh-token-panorama: automatic answer declined: ${String(error)}`,
          );
          return next();
        }
      },
      { prepend: true },
    );
  };

  /**
   * The models the last scan actually saw, most-used first.
   *
   * Read from the cached fold rather than from a fresh scan: the settings
   * window opens against whatever the panel already loaded, and asking for a
   * rescan here would make opening settings cost a full pass.
   * @returns `{model, total, calls, cost, configured}` records.
   */
  const observedModels = () => {
    const seen = new Map();
    for (const record of index.records.values()) {
      for (const slot of record.slots) {
        const model = typeof slot[1] === "string" ? slot[1] : "unknown";
        const entry = seen.get(model);
        if (entry === undefined)
          seen.set(model, { total: count(slot[6]), calls: count(slot[7]) });
        else {
          entry.total += count(slot[6]);
          entry.calls += count(slot[7]);
        }
      }
    }
    return [...seen.entries()]
      .map(([model, entry]) => ({
        model,
        total: entry.total,
        calls: entry.calls,
        configured: isPriced(model, rules),
      }))
      .sort((left, right) => right.total - left.total);
  };

  /**
   * The routable models, with the context window each one actually has.
   *
   * Two platform services have to be joined here. `listProviders`/`listModels`
   * enumerate what this profile can route, but the advertised catalog carries
   * no context window — that lives on `resolveModelInfo`, one call per model.
   * The ratio the settings page shows is "how full is this session against the
   * model I picked", so the second number is the one that matters and the join
   * happens on the Host, once per request, rather than in the Client.
   *
   * A provider or model whose metadata cannot be resolved is reported in
   * `failures` instead of being dropped: a picker that silently omits a model
   * the user configured reads as "this model does not exist".
   * @returns the catalog plus the per-model limits.
   */
  const modelCatalog = async () => {
    const llm = ctx.get("llm");
    if (llm === undefined) return { groups: [], failures: [] };
    const groups = [];
    const failures = [];
    let providers;
    try {
      providers = llm.listProviders();
    } catch (error) {
      return {
        groups: [],
        failures: [
          {
            id: "",
            name: "",
            message: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
    for (const provider of providers) {
      let models;
      try {
        models = await llm.listModels(provider.id);
      } catch (error) {
        failures.push({
          id: provider.id,
          name: provider.name ?? provider.id,
          message: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      const resolved = [];
      for (const model of models) {
        let info;
        try {
          info = await llm.resolveModelInfo(provider.id, model.id);
        } catch (error) {
          failures.push({
            id: `${provider.id}/${model.id}`,
            name: model.name,
            message: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
        resolved.push({
          id: model.id,
          name: model.name,
          ...(model.description === undefined
            ? {}
            : { description: model.description }),
          // Without a declared window the Client cannot compute a ratio at
          // all, and a guessed denominator would report a confident, wrong
          // percentage. Null says "unknown" and the Client renders the
          // threshold without a fill bar.
          contextWindow: info?.context?.contextWindow ?? null,
          defaultMaxTokens: info?.defaultMaxTokens ?? null,
        });
      }
      if (resolved.length === 0) continue;
      groups.push({
        id: provider.id,
        name: provider.name ?? provider.id,
        models: resolved,
      });
    }
    return { groups, failures };
  };

  /**
   * Live context pressure for one session, against the limit that applies.
   *
   * The number here is the real size of the request the next step would send:
   * system prompt, tool schemas and every conversation message, added the way
   * the model's window is actually spent. That is deliberately not
   * `tokenMeter.measure().totalTokens`. That figure anchors on the provider's
   * own `usage` and adds a surface delta, so a long session can report 112K
   * while the same request really carries 2.3M — the two numbers disagree
   * because they answer different questions, and a threshold set against the
   * first one fires late or never. The panel in the platform's own chat shows
   * both side by side for the same reason; this plugin has to pick one, and
   * the one that predicts a context-overflow failure is the real total.
   *
   * The session's own routed model supplies the denominator. The configured
   * compaction route is only used for the summary request and must not change
   * how full the live conversation is against the model that will receive it.
   * With no session route, the ratio is reported as unknown rather than guessed.
   * @param sessionId - the session the dock buttons were rendered for.
   * @returns the measured pressure, or a reason it cannot be measured.
   */
  const contextPressure = async (sessionId) => {
    const agent = agentForSession(ctx, sessionId);
    if (agent === undefined) return { available: false, reason: "no-session" };
    const session = agent.session;
    if (ctx.get("tokenMeter") === undefined)
      return { available: false, reason: "no-meter" };
    let measured;
    try {
      measured = measureContext(ctx, session);
    } catch (error) {
      return {
        available: false,
        reason: "measure-failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
    if (measured === null) return { available: false, reason: "no-meter" };
    const requested = session.requestHeader?.();
    const provider =
      typeof requested?.config?.provider === "string"
        ? requested.config.provider.trim()
        : "";
    const model =
      typeof requested?.config?.model === "string"
        ? requested.config.model.trim()
        : "";
    let contextWindow = null;
    const llm = ctx.get("llm");
    if (llm !== undefined && provider && model) {
      try {
        const info = await llm.resolveModelInfo(provider, model);
        contextWindow = info?.context?.contextWindow ?? null;
      } catch {
        // An unknown route leaves the window null; the Client shows the
        // measured total and the slider without a fill bar.
      }
    }
    const totalTokens = count(measured.totalTokens);
    return {
      available: true,
      provider: provider ?? null,
      model: model ?? null,
      contextWindow,
      totalTokens,
      // The slider's own percentage, so the bar and the trigger use exactly
      // one arithmetic path.
      ratio:
        contextWindow === null || contextWindow <= 0
          ? null
          : totalTokens / contextWindow,
      // Drawn from the same walk as the total, so the three rows can never add
      // up to a different number than the bar above them.
      breakdown: {
        systemTokens: count(measured.systemTokens),
        toolsTokens: count(measured.toolsTokens),
        messageTokens: count(measured.messageTokens),
      },
      // What the provider's own accounting last reported, for comparison in
      // the panel. Nothing is decided from it.
      usageTokens: measured.usageTokens,
    };
  };

  /**
   * Read the live config and the field description the modal renders.
   * @returns the snapshot the Client draws.
   */
  const readConfig = () => {
    const editor = ctx.get("configEditor");
    const entry = ownEntry();
    const current = runtimeConfig();
    let override = config ?? {};
    if (editor !== undefined && entry !== undefined) {
      try {
        const row = editor
          .configuration()
          .find((candidate) => candidate.entry === entry);
        if (row !== undefined) override = row.override;
      } catch {
        /* fall back to the config this fiber already resolved */
      }
    }
    return {
      fields: CONFIG_FIELDS,
      // The normalized view, not the raw closure: an upgraded profile still
      // holds the pre-1.1 price shape, and the modal must show the migrated
      // prices or the user would see empty inputs and overwrite good data.
      value: {
        timeZone: rules.timeZone,
        currency: rules.currency,
        models: rules.models,
        defaultPrice: rules.defaultPrice,
        peakProfiles: rules.peakProfiles,
        holidays: migrateCalendars(current, holidays.sets()),
        // Context handling is read straight from the resolved config: it has
        // no billing representation to normalize, so the raw value is the
        // value the modal should show and round-trip.
        compactPrompt: current?.compactPrompt ?? "",
        compactProvider: current?.compactProvider ?? "",
        compactModel: current?.compactModel ?? "",
        autoCompact: current?.autoCompact ?? false,
        autoCompactThreshold: current?.autoCompactThreshold ?? 0.75,
        splitCompaction: current?.splitCompaction === true,
        // Same story as the compact* block: read raw so the modal shows what
        // the optimizer will actually read next time.
        optimizerPrompt: current?.optimizerPrompt ?? "",
        optimizerProvider: current?.optimizerProvider ?? "",
        optimizerModel: current?.optimizerModel ?? "",
        optimizerUseContext: current?.optimizerUseContext === true,
        // Same story again: these are read raw so the modal shows what the
        // answerer will actually use on the next question.
        askAutoAnswer: current?.askAutoAnswer === true,
        askPrompt: current?.askPrompt ?? "",
        askProvider: current?.askProvider ?? "",
        askModel: current?.askModel ?? "",
        askTimeout: current?.askTimeout ?? 120,
        // The budget block is compared against the panorama's own sums in the
        // Client, so it travels with the config it was written with.
        budget: {
          dailyTokens: current?.budget?.dailyTokens ?? 0,
          weeklyTokens: current?.budget?.weeklyTokens ?? 0,
          dailyCost: current?.budget?.dailyCost ?? 0,
          weeklyCost: current?.budget?.weeklyCost ?? 0,
        },
        // P3 automation: read raw so the General tab round-trips what was
        // actually saved instead of silently resetting to the defaults.
        budgetAction: {
          enabled: current?.budgetAction?.enabled === true,
           webhookUrl:
             typeof current?.budgetAction?.webhookUrl === "string"
               ? current.budgetAction.webhookUrl
               : "",
          cooldownMs: current?.budgetAction?.cooldownMs ?? 3_600_000,
         },
        pollIntervalMs: current?.pollIntervalMs ?? 0,
        reportPeriod: current?.reportPeriod ?? "week",
      },
      override,
      editable: editor !== undefined && entry !== undefined,
      currency: rules.currency,
      timeZone: rules.timeZone,
      // The catalogs the pickers need, plus the models seen so far: sending
      // them keeps the Client from bundling a tzdata copy or guessing which
      // models exist.
      holidaySets: holidays.catalog(),
      holidayYears: holidays.yearList(),
      peakModes: PEAK_MODES,
      observed: observedModels(),
    };
  };

  /**
   * Mirror the plugin's compaction route into every Agent preset's official
   * compaction backend.
   *
   * The shipped presets mount `@deepseek-ai/dsh-compaction-basic` in private
   * Loader trees that the profile editor cannot address directly. Each preset
   * is, however, an ordinary `@deepseek-ai/dsh-agent-preset` profile row, so
   * editing that row's `config.plugins` through the profile editor persists
   * the change in the same patch file as the plugin's own settings. Only the
   * route is mirrored; the official engine keeps its own pressure policy.
   * @param editor - the live profile config editor.
   * @param resolved - the plugin config that was just validated and saved.
   * @returns the count of mirrored official rows and edited presets.
   */
  const syncOfficialCompactionRoute = async (editor, resolved) => {
    const provider =
      typeof resolved?.compactProvider === "string"
        ? resolved.compactProvider.trim()
        : "";
    const model =
      typeof resolved?.compactModel === "string"
        ? resolved.compactModel.trim()
        : "";

    const presetRows = () =>
      editor
        .entries()
        .filter((candidate) => candidate.options?.name === AGENT_PRESET_PLUGIN);

    const targets = [];
    for (const preset of presetRows()) {
      const current = preset.options?.config;
      if (
        current === null ||
        typeof current !== "object" ||
        !Array.isArray(current.plugins)
      )
        continue;
      const probe = structuredClone(current);
      const plan = mirrorOfficialCompactionRoute(probe.plugins, provider, model);
      if (plan.found === 0) continue;
      targets.push({ id: current.id, changed: plan.changed });
    }
    if (targets.length === 0) {
      return { synced: false, reason: "no-official-engine", rows: 0, edited: 0 };
    }

    let edited = 0;
    for (const target of targets) {
      if (!target.changed) continue;
      const preset = presetRows().find(
        (candidate) => candidate.options?.config?.id === target.id,
      );
      if (preset === undefined) {
        throw new Error(
          t("error.officialCompactSyncVerify", { preset: String(target.id ?? "") }),
        );
      }
      await editor.edit(preset, (current) => {
        const next = structuredClone(current ?? {});
        const result = mirrorOfficialCompactionRoute(
          next.plugins,
          provider,
          model,
        );
        if (result.found === 0) {
          throw new Error(
            t("error.officialCompactSyncVerify", { preset: String(target.id ?? "") }),
          );
        }
        return next;
      });
      edited += 1;
    }

    let rows = 0;
    for (const preset of presetRows()) {
      const current = preset.options?.config;
      if (
        current === null ||
        typeof current !== "object" ||
        !Array.isArray(current.plugins)
      )
        continue;
      const probe = structuredClone(current);
      const result = mirrorOfficialCompactionRoute(probe.plugins, provider, model);
      if (result.found === 0) continue;
      if (result.changed) {
        throw new Error(
          t("error.officialCompactSyncVerify", {
            preset: String(current.id ?? preset.options.id),
          }),
        );
      }
      rows += result.found;
    }
    if (rows === 0) {
      throw new Error(
        t("error.officialCompactSyncVerify", {
          preset: targets.map((target) => String(target.id ?? "")).join(", "),
        }),
      );
    }
    return { synced: true, provider, model, rows, edited };
  };

  /**
   * Validate and persist a new config through the platform's own editor.
   *
   * Resolving the candidate against the schema here first is deliberate: it
   * turns a bad value into a message naming the field instead of a Loader
   * failure, and it guarantees the row written to disk already passed the same
   * check the Loader will run.
   *
   * Saving makes the Loader rebuild this plugin, so the instance answering this
   * request is about to be replaced and its `config` closure is already stale.
   * The response therefore reports the values that were just written rather
   * than re-reading them, and the Client refreshes the panel to pick up the new
   * instance's numbers.
   * @param next - the raw config the modal submitted.
   * @returns the config after validation.
   */
  const saveConfig = async (next) => {
    const editor = ctx.get("configEditor");
    const entry = ownEntry();
    if (editor === undefined || entry === undefined)
      throw new Error(t("error.configNotEditable"));
    let resolved;
    try {
      resolved = Config(next);
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error));
    }
    const officialProvider =
      typeof resolved.compactProvider === "string"
        ? resolved.compactProvider.trim()
        : "";
    const officialModel =
      typeof resolved.compactModel === "string"
        ? resolved.compactModel.trim()
        : "";
    if ((officialProvider === "") !== (officialModel === ""))
      throw new Error(t("error.officialCompactRoutePair"));
    // The value being replaced goes into the backup ring before anything is
    // written: a save is the moment a good config becomes a bad one, and this
    // is the only point where the old value is still around.
    await pushBackup(readConfig().override);
    await editor.edit(entry, () => resolved);
    const confirmed = runtimeConfig();
    const mismatch = ROUTE_CONFIG_KEYS.find(
      (key) => confirmed?.[key] !== resolved?.[key],
    );
    if (mismatch !== undefined)
      throw new Error(t("error.configSaveVerify", { field: mismatch }));
    const official = await syncOfficialCompactionRoute(editor, confirmed);
    return { resolved: confirmed, official };
  };

  /**
   * The context knobs the two operations read.
   *
   * Kept as one accessor so the commands, the dock buttons and the automatic
   * trigger cannot drift: all three must run on the instruction the modal last
   * saved, not on a default captured when this instance booted.
   * @returns the prompt, the optional provider/model override, and whether a
   *   history larger than the summarizer's window is segmented.
   */
  const compactOptions = () => {
    const current = runtimeConfig();
    return {
      prompt: current?.compactPrompt ?? "",
      provider: current?.compactProvider ?? "",
      model: current?.compactModel ?? "",
      split: current?.splitCompaction === true,
    };
  };

  /**
   * The prompt-optimizer knobs the composer button reads.
   *
   * Same accessor-per-consumer discipline as {@link compactOptions}: the HTTP
   * route must run on the instruction the modal last saved, not on a default
   * captured when this instance booted.
   * @returns the instruction and the optional provider/model override.
   */
  const optimizerOptions = () => {
    const current = runtimeConfig();
    return {
      prompt: current?.optimizerPrompt ?? "",
      provider: current?.optimizerProvider ?? "",
      model: current?.optimizerModel ?? "",
      useContext: current?.optimizerUseContext === true,
      // Seconds the model may take, or -1 for no limit. Read per call for the
      // same reason as the rest of this block: the modal's last save must be
      // the value the next click runs on.
      timeout: Number.isInteger(current?.optimizerTimeout)
        ? current.optimizerTimeout
        : 120,
    };
  };

  /**
   * The answering knobs the question answerer reads.
   *
   * Read per request for the same reason as {@link compactOptions}: the switch
   * and the route must be the ones the modal last saved, not the ones this
   * instance booted with, and the listener is registered once for its lifetime.
   * @returns whether answering is on, the instruction, the route override and
   *   the wait budget in seconds (-1 for no limit).
   */
  const askOptions = () => {
    const current = runtimeConfig();
    return {
      enabled: current?.askAutoAnswer === true,
      prompt: current?.askPrompt ?? "",
      provider: current?.askProvider ?? "",
      model: current?.askModel ?? "",
      timeout: Number.isInteger(current?.askTimeout)
        ? current.askTimeout
        : 120,
    };
  };

  /**
   * The slash command each dock button replays.
   *
   * The two buttons are buttons, not slash-command shortcuts a user has to
   * type, but their report belongs in the transcript rather than in a note
   * glued under the buttons: that is where every other long-running action
   * reports, it survives a panel unmount, and it is part of the session log.
   * The only transcript channel that carries a report without becoming part
   * of the model's context is the platform's own command lifecycle, so the
   * button runs the very same CommandRuntime the typed command does.
   */
  // "compact" is only usable when the alias registration below actually won
  // the name; the let binding lets the registration report which one landed.
  const COMMAND_OF_OP = { clear: "clear-context", compact: "compact-context" };

  /**
   * Run one context operation and turn its outcome into a report line.
   *
   * Expected conditions (nothing to do, session busy, a summary that did not
   * shrink) are reported rather than thrown: a slash command answers in the
   * transcript, and a sentence there beats a stack trace.
   *
   * The two operations deliberately answer in different words. "Cleared 3
   * history items" and "Compacted 3 history items" are not interchangeable:
   * the first dropped the history, the second replaced it with a summary the
   * user can expand in the chat. A shared template would leave that
   * distinction to a one-word prefix and hide the difference that matters.
   * @param op - `clear` or `compact`.
   * @param agent - the agent whose session is being rewritten.
   * @param sourceCommandId - the command that asked, when there was one.
   * @returns `{ ok, text }` — the report line, plus whether anything actually
   *   changed. The caller needs both: a slash command only uses the text, while
   *   the budget route has to tell the automation whether a compaction landed.
   *   Returning a bare string here is what made that route answer an empty
   *   `{ compacted: undefined, result: undefined }`.
   */
  const runContextOp = async (op, agent, sourceCommandId) => {
    const input = { ...compactOptions(), sourceCommandId };
    if (op === "clear") {
      const result = await clearContext(ctx, agent, input);
      if (result === null) return { ok: false, text: t("report.clearEmpty") };
      return {
        ok: true,
        text: t("report.clearDone")
          .replace("{items}", String(result.items))
          .replace("{before}", String(result.beforeTokens))
          .replace("{after}", String(result.afterTokens)),
      };
    }
    const result = await compactContext(ctx, agent, input);
    if (result === null) return { ok: false, text: t("report.compactEmpty") };
    return {
      ok: true,
      text: t("report.compactDone")
        .replace("{items}", String(result.items))
        .replace("{before}", String(result.beforeTokens))
        .replace("{after}", String(result.afterTokens))
        .replace("{chars}", String(result.chars)),
    };
  };

  /**
   * Replay one of our own commands inside an existing session.
   *
   * `agent` here is the live agent the dock button belongs to, so the command
   * runs against the same session the button was rendered for. The runtime
   * appends `command/run` and `command/done` itself; both are log-only, which
   * is what keeps the report out of the model's context while still landing
   * it in the transcript.
   *
   * Nothing here waits for an idle agent. Compacting replaces a span behind
   * the running step and is safe mid-turn; clearing needs the idle session it
   * refuses to run without, and says so in the transcript when it does not
   * get one. Waiting here would hold the request open until the turn ended,
   * which is the pause that made compaction awkward in the first place.
   * @param op - `clear` or `compact`.
   * @param agent - the live agent owning the session.
   * @returns the report text, or a refusal when the runtime is unavailable.
   */
  const runContextCommand = async (op, agent) => {
    const commands = ctx.get("commands");
    const name = COMMAND_OF_OP[op];
    if (typeof commands?.execute !== "function" || name === undefined)
      return { ok: false, text: t("report.noCommandRuntime") };
    // `submittedAttachments` must be an array. The runtime dereferences
    // `.length` on it before its own try block, so `undefined` throws a
    // TypeError that reaches no `settleThrown` — `command/run` is already in
    // the log and `command/done` never gets written, leaving the transcript
    // card stuck on "running" forever. An empty array is the runtime's own
    // `NO_ATTACHMENTS` sentinel.
    const execution = await commands.execute(
      agent,
      `/${name}`,
      [],
      new AbortController().signal,
    );
    if (execution === undefined)
      return { ok: false, text: t("report.noCommandRuntime") };
    return {
      ok: execution.result.kind === "success",
      text: execution.result.text ?? t(`report.${op}Empty`),
    };
  };

  /**
   * Attach the per-call blocks and the staleness flag to one snapshot.
   * @param doc - the wire document from the index.
   * @param stale - whether a revalidation is already running behind it.
   * @returns the response body value.
   */
  const decorate = async (doc, stale) => {
    // The tool self-consumption ledger is the second source the panorama
    // merges: it travels beside the session totals and is labelled as its own
    // line rather than folded into them, so a card can sum both and say so.
    doc.toolUsage = await toolUsageSummary(ctx, rules);
    doc.budget = {
      dailyTokens: config?.budget?.dailyTokens ?? 0,
      weeklyTokens: config?.budget?.weeklyTokens ?? 0,
      dailyCost: config?.budget?.dailyCost ?? 0,
      weeklyCost: config?.budget?.weeklyCost ?? 0,
    };
    // P2: the per-session metric folds are aggregated by the store and travel
    // as their own block. It is optional: a profile whose cache has not been
    // rebuilt yet still gets every other number, and the Client hides the new
    // cards until this block is present.
    doc.metrics = usageMetricsOf(doc);
    doc.budgetAction = {
      enabled: config?.budgetAction?.enabled === true,
      webhookUrl:
        typeof config?.budgetAction?.webhookUrl === "string"
          ? config.budgetAction.webhookUrl
          : "",
      cooldownMs: config?.budgetAction?.cooldownMs ?? 3_600_000,
    };
    doc.pollIntervalMs = config?.pollIntervalMs ?? 0;
    doc.reportPeriod = config?.reportPeriod ?? "week";
    // P1: the panel's derived series are computed once on the Host so the
    // browser half stays a pure renderer. A missing module degrades to a null
    // block and the Client simply hides those cards.
    const days = doc.days ?? [];
    const series = rateSeries(days);
    doc.insights = {
      rates: series,
      movingHitRate: movingAverage(series.days, "hitRate", 7),
      movingUnitCost: movingAverage(series.days, "unitCost", 7),
      comparison: periodComparison(days, doc.firstDay ?? "", doc.lastDay ?? ""),
      budgetUsed: budgetUsedFor(days, rules.timeZone),
      toolBreakdown: toolBreakdown(doc.toolUsage),
      health: dataHealth(doc),
    };
    doc.stale = stale;
    return doc;
  };

  /**
   * Today's and this week's usage, in the configured zone, for the budget
   * progress card. The same sums the passive warning uses, kept here so the
   * two cards can never disagree about what "current" means.
   * @param {Array} days - all day rows.
   * @param {string} zone - the billing time zone.
   * @returns {{dayTokens: number, weekTokens: number, dayCost: number, weekCost: number, elapsedShare: number}}
   */
  function budgetUsedFor(days, zone) {
    const now = new Date();
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
    const [y, m, d] = today.split("-").map(Number);
    const asUtc = Date.UTC(y, m - 1, d);
    const backToMonday = (new Date(asUtc).getUTCDay() + 6) % 7;
    const weekStart = new Date(asUtc - backToMonday * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const used = {
      dayTokens: 0,
      weekTokens: 0,
      dayCost: 0,
      weekCost: 0,
      elapsedShare: 1,
    };
    for (const row of Array.isArray(days) ? days : []) {
      if (!Array.isArray(row) || typeof row[0] !== "string") continue;
      if (row[0] < weekStart) continue;
      used.weekTokens += Number(row[5]) || 0;
      used.weekCost += Number(row[7]) || 0;
      if (row[0] === today) {
        used.dayTokens += Number(row[5]) || 0;
        used.dayCost += Number(row[7]) || 0;
      }
    }
    // Fraction of the local day already elapsed, used only for the linear ETA.
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const hh = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
    const mm = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
    used.elapsedShare = Math.min(1, Math.max(0.01, (hh * 60 + mm) / 1440));
    return used;
  }

  /** Timestamp of the last automatic budget action, for its cooldown. */
  let lastBudgetActionAt = 0;

  /** Re-scan in the background; logs and swallows every failure. */
  const revalidate = async () => {
    try {
      await index.scan(false);
      await ensureHolidays();
    } catch (error) {
      ctx.logger?.warn?.(
        `dsh-token-panorama: background revalidation failed: ${String(error)}`,
      );
    }
  };

  /**
   * The summary response, served stale-while-revalidate.
   *
   * Opening the panorama used to await a full pass every single time, which
   * is the seconds the user waited once the roster grew. Now a completed pass
   * answers instantly for the debounce window, and past that window the cached
   * aggregate answers while the pass runs behind it — the Client repaints when
   * the revalidation lands. Only a boot (or an explicit cache clear) has
   * nothing to serve and pays for the pass inline.
   * @param body - the request body; `refresh` forces a pass first.
   * @returns the response value.
   */
  const summaryValue = async (body) => {
    if (body.refresh === true) {
      await index.scan(true);
      await ensureHolidays();
      return decorate(index.snapshot(null), false);
    }
    if (index.isFresh()) return decorate(index.snapshot(null), false);
    if (index.lastScanAt === 0) {
      await index.scan(false);
      await ensureHolidays();
      return decorate(index.snapshot(null), false);
    }
    void revalidate();
    return decorate(index.snapshot(null), true);
  };

  registerAutoCompaction();
  registerDeleteFlush();
  registerAnswerer();
  // The switch's wait limit has to govern the ask tool call too, not just the
  // model that tries to answer it. This installs a scoped timed shadow of
  // ask_user_question for each live agent; see lib/timed-ask.js.
  installTimedAsk(ctx, { getOptions: askOptions, logger: ctx.logger });

  // Both commands share one shape: resolve the agent from the invocation, run
  // the operation, and answer in the transcript. `definitionId` is omitted
  // because it is optional and this plugin imports no platform package.
  const compactHandler = async (invocation) => {
    try {
      const outcome = await runContextOp(
        "compact",
        invocation.agent,
        invocation.commandId,
      );
      // "Nothing to compact" is a report, not a failure: the command succeeded
      // in running; there was simply no history for it to replace.
      return { kind: "success", text: outcome.text };
    } catch (error) {
      return {
        kind: "error",
        text: t("report.compactFailed", {
          error: error instanceof Error ? error.message : String(error),
        }),
      };
    }
  };
  ctx.get("commands")?.register?.({
    name: "clear-context",
    description: t("command.clear.description"),
    handler: async (invocation) => {
      // A command answers with a CommandResult, not a bare string: the
      // platform's own registry rejects anything without a `kind`.
      try {
        const outcome = await runContextOp(
          "clear",
          invocation.agent,
          invocation.commandId,
        );
        // Same rule as the compaction command: an empty session is reported,
        // not raised.
        return { kind: "success", text: outcome.text };
      } catch (error) {
        return {
          kind: "error",
          text: t("report.clearFailed", {
            error: error instanceof Error ? error.message : String(error),
          }),
        };
      }
    },
  });
  // The compaction command is registered under both names: "compact" is the
  // name the chat UI special-cases — a checkpoint correlated with it folds
  // into the one merged "manual compaction" card, so the marker and the report
  // stop being two stacked rows — while "compact-context" stays for sessions
  // and notes that still reference the original name.
  let compactName = "compact-context";
  try {
    ctx.get("commands")?.register?.({
      name: "compact",
      description: t("command.compact.description"),
      handler: compactHandler,
    });
    compactName = "compact";
  } catch {
    // The name is taken (some profiles ship their own /compact): keep both
    // cards unmerged, which is how this plugin rendered before the alias
    // existed, rather than failing the whole registration.
  }
  ctx.get("commands")?.register?.({
    name: "compact-context",
    description: t("command.compact.description"),
    handler: compactHandler,
  });
  // The dock buttons replay the alias when it exists: a /compact invocation
  // carries the command id on every compaction event, so the chat renders the
  // one merged card instead of a report row stacked above the marker.
  COMMAND_OF_OP.compact = compactName;

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: "prefix",
        path: ROUTE,
        // Every route is admitted by the WebServer before dispatch. Tokens
        // come from a signed-in owner page, so the route keeps requiring a
        // live owner Peer (the 0.3 default) and checks it again defensively.
        auth: "required",
        handler: async (req, res, peer) => {
          if (!fence(req, peer)) {
            writeJson(res, 403, {
              ok: false,
              error: { code: "forbidden", message: t("api.forbidden") },
            });
            return;
          }
          if (req.method !== "POST") {
            writeJson(res, 405, {
              ok: false,
              error: { code: "method", message: t("api.method") },
            });
            return;
          }
          const path = new URL(req.url ?? "/", "http://dsh.internal").pathname;
          const method = path.startsWith(`${ROUTE}/`)
            ? path.slice(ROUTE.length + 1)
            : "";
          try {
            const body = await readBody(req);
            if (method === "summary") {
              writeJson(res, 200, {
                ok: true,
                value: await summaryValue(body),
              });
              return;
            }
            if (method === "refresh") {
              const scanInfo = await index.scan(true);
              await ensureHolidays();
              writeJson(res, 200, {
                ok: true,
                value: await decorate(index.snapshot(scanInfo), false),
              });
              return;
            }
            if (method === "config") {
              await holidays.load();
              await ensureHolidays();
              const value = readConfig();
              // The model list is joined in here rather than in the Client
              // because only the Host can resolve a context window, and the
              // picker and the fill bar have to agree on the same numbers.
              // It travels as its own field: `value.models` is the price
              // sheet the settings form edits and saves back, so overwriting
              // it with the catalog made every save fail schema validation.
              value.catalog = await modelCatalog();
              writeJson(res, 200, { ok: true, value });
              return;
            }
            if (method === "holidays") {
              // The settings window's refresh button: re-fetch every year the
              // data spans, not just the missing ones, so a correction the
              // publisher made to a published year reaches the price sheet.
              const changed = await ensureHolidays(true);
              writeJson(res, 200, {
                ok: true,
                value: {
                  changed,
                  sets: holidays.catalog(),
                  years: holidays.yearList(),
                },
              });
              return;
            }
            if (method === "clearContext" || method === "compactContext") {
              // The dock buttons: the Client only knows the session it was
              // rendered for, so the agent is resolved here. The operation
              // itself runs as a command — not as a direct call — so its
              // report lands in the transcript's command row, which is
              // visible to the user and absent from the model's context.
              const agent = agentForSession(ctx, body.sessionId);
              if (agent === undefined) {
                writeJson(res, 404, {
                  ok: false,
                  error: {
                    code: "no-session",
                    message: t("api.noAgent"),
                  },
                });
                return;
              }
              const outcome = await runContextCommand(
                method === "clearContext" ? "clear" : "compact",
                agent,
              );
              writeJson(res, 200, {
                ok: true,
                value: { ok: outcome.ok, result: outcome.text },
              });
              return;
            }
            if (method === "deleteMessage" || method === "compactThrough") {
              // The chat's right-click menu. Like the optimizer button this is
              // a direct call rather than a command replay: the rewrite is
              // already visible on its own — the rows vanish for a delete, the
              // checkpoint card appears for a compaction — so a command row
              // would only repeat what the view already shows. The outcome
              // travels back as counts for the menu's toast.
              if (typeof body.nodeKey !== "string" || body.nodeKey === "") {
                writeJson(res, 400, {
                  ok: false,
                  error: {
                    code: "invalid",
                    message: t("api.nodeKeyRequired"),
                  },
                });
                return;
              }
              const agent = agentForSession(ctx, body.sessionId);
              if (agent === undefined) {
                writeJson(res, 404, {
                  ok: false,
                  error: {
                    code: "no-session",
                    message: t("api.noAgent"),
                  },
                });
                return;
              }
              const value =
                method === "deleteMessage"
                  ? await deleteChatNode(ctx, agent, { nodeKey: body.nodeKey })
                  : await compactThroughNode(ctx, agent, {
                      nodeKey: body.nodeKey,
                    });
              writeJson(res, 200, { ok: true, value });
              return;
            }
            if (method === "hiddenRows") {
              // The rows past deletes hide from the transcript. A live session
              // is read from its in-memory log — the durable copy can trail a
              // just-landed delete by a write-behind beat — and everything
              // else falls back to the stored log.
              const agent = agentForSession(ctx, body.sessionId);
              if (agent !== undefined) {
                writeJson(res, 200, {
                  ok: true,
                  value: { keys: hiddenRowKeysForSession(agent.session) },
                });
                return;
              }
              const persistence = ctx.get("sessionPersistence");
              const handle =
                persistence === undefined
                  ? undefined
                  : await persistence.open(body.sessionId, "read");
              if (handle === undefined) {
                writeJson(res, 404, {
                  ok: false,
                  error: { code: "no-session", message: t("api.noAgent") },
                });
                return;
              }
              try {
                const slice = await handle.read(0, Number.MAX_SAFE_INTEGER);
                writeJson(res, 200, {
                  ok: true,
                  value: { keys: hiddenRowKeys(slice?.events ?? []) },
                });
              } finally {
                try {
                  await handle.close();
                } catch {
                  /* a read handle that refuses to close costs nothing here */
                }
              }
              return;
            }
            if (
              method === "clearThrough" ||
              method === "deleteMessages" ||
              method === "undoDelete"
            ) {
              // The chat's right-click menu, extended: clearing everything
              // above a row, deleting a multi-selection in one action, and
              // undoing a delete whose tombstone has not landed yet. Same
              // direct-call shape as deleteMessage — the rewrite is already
              // visible on its own, so a command row would only repeat what
              // the view already shows.
              const nodeKeys =
                method === "deleteMessages"
                  ? (Array.isArray(body.nodeKeys) ? body.nodeKeys : []).filter(
                      (key) => typeof key === "string" && key !== "",
                    )
                  : typeof body.nodeKey === "string" && body.nodeKey !== ""
                    ? [body.nodeKey]
                    : null;
              if (
                method !== "undoDelete" &&
                (nodeKeys === null || nodeKeys.length === 0)
              ) {
                writeJson(res, 400, {
                  ok: false,
                  error: {
                    code: "invalid",
                    message: t("api.nodeKeyRequired"),
                  },
                });
                return;
              }
              const agent = agentForSession(ctx, body.sessionId);
              if (agent === undefined) {
                writeJson(res, 404, {
                  ok: false,
                  error: {
                    code: "no-session",
                    message: t("api.noAgent"),
                  },
                });
                return;
              }
              const value =
                method === "clearThrough"
                  ? await clearThroughNode(ctx, agent, { nodeKey: nodeKeys[0] })
                  : method === "deleteMessages"
                    ? await deleteChatNodes(ctx, agent, { nodeKeys })
                    : await undoDelete(ctx, agent, {
                        runIds: Array.isArray(body.runIds)
                          ? body.runIds
                          : undefined,
                      });
              writeJson(res, 200, { ok: true, value });
              return;
            }
            if (
              method === "rowInfo" ||
              method === "turnRows" ||
              method === "nodeMarkdown" ||
              method === "nodeEvents"
            ) {
              // Read-only lookups for the row menu: the token numbers the
              // popup shows, the turn's row set for folding, the Markdown
              // copy and the raw-event dialog. These answer from the live
              // surface the view is rendering, so a loaded agent is required.
              if (typeof body.nodeKey !== "string" || body.nodeKey === "") {
                writeJson(res, 400, {
                  ok: false,
                  error: {
                    code: "invalid",
                    message: t("api.nodeKeyRequired"),
                  },
                });
                return;
              }
              const agent = agentForSession(ctx, body.sessionId);
              if (agent === undefined) {
                writeJson(res, 404, {
                  ok: false,
                  error: {
                    code: "no-session",
                    message: t("api.noAgent"),
                  },
                });
                return;
              }
              const value =
                method === "rowInfo"
                  ? rowInfo(ctx, agent.session, body.nodeKey)
                  : method === "turnRows"
                    ? turnRows(agent.session, body.nodeKey)
                    : method === "nodeMarkdown"
                      ? nodeMarkdown(agent.session, body.nodeKey)
                      : nodeEvents(agent.session, body.nodeKey);
              writeJson(res, 200, { ok: true, value });
              return;
            }
            if (method === "contextPressure") {
              // The settings page's fill bar. Cheap enough to re-read on every
              // open of the modal and on every save, and it must never be
              // cached: the whole point is to show the current surface.
              const value = await contextPressure(body.sessionId);
              writeJson(res, 200, { ok: true, value });
              return;
            }
            if (method === "optimizePrompt") {
              // The composer's optimize button: like the dock buttons, the
              // Client only knows the session id, so the agent is resolved
              // here. Unlike them it must not touch the transcript — the
              // draft is not part of the model's context — so this is a
              // direct call, not a command replay, and the only thing that
              // travels back is the rewritten text.
              if (typeof body.text !== "string" || body.text.trim() === "") {
                writeJson(res, 400, {
                  ok: false,
                  error: {
                    code: "invalid",
                    message: t("api.promptRequired"),
                  },
                });
                return;
              }
              const agent = agentForSession(ctx, body.sessionId);
              if (agent === undefined) {
                writeJson(res, 404, {
                  ok: false,
                  error: {
                    code: "no-session",
                    message: t("api.noAgent"),
                  },
                });
                return;
              }
              // Route inheritance: configured optimizer settings win. When
              // they are empty the Client's route hint (the model selected in
              // the creating window for a brand-new session) is next; the
              // session's own request header remains the final fallback in
              // resolveRoute. A new session has no header, so without this
              // hint the optimizer has no route at all.
              const opts = optimizerOptions();
              const hint = body.route;
              const hinted =
                hint !== null &&
                typeof hint === "object" &&
                typeof hint.provider === "string" &&
                hint.provider !== "" &&
                typeof hint.model === "string" &&
                hint.model !== "";
              // Last resort when the Client could not observe a selected model
              // (a brand-new browser window with no prior render, say): the
              // deployment default still gives the optimizer a real route, so
              // an unset optimizer config can never make the button fail.
              const fallback = ctx
                .get("agentDefaultModel", false)
                ?.currentSelection?.();
              const defaulted =
                fallback !== null &&
                typeof fallback === "object" &&
                typeof fallback.provider === "string" &&
                fallback.provider !== "" &&
                typeof fallback.model === "string" &&
                fallback.model !== "";
              const inherited =
                opts.provider === "" && opts.model === ""
                  ? hinted
                    ? { provider: hint.provider, model: hint.model }
                    : defaulted
                      ? { provider: fallback.provider, model: fallback.model }
                      : {}
                  : {};
              const text = await optimizePrompt(ctx, agent, {
                ...opts,
                ...inherited,
                text: body.text,
                // The request must be able to end on its own. Without this the
                // optimizer had no ceiling: a model that accepted the request
                // and never answered left the promise pending forever, and the
                // Client — which takes its input block *before* the await and
                // lifts it afterwards — never ran either path, so the composer
                // stayed disabled until the page was reloaded. -1 keeps the old
                // behaviour for anyone who asks for it.
                ...(opts.timeout > 0
                  ? { signal: AbortSignal.timeout(opts.timeout * 1000) }
                  : {}),
              });
              writeJson(res, 200, { ok: true, value: { text } });
              return;
            }
            if (method === "saveConfig") {
              if (body.value === undefined || body.value === null) {
                writeJson(res, 400, {
                  ok: false,
                  error: {
                    code: "invalid",
                    message: t("api.configRequired"),
                  },
                });
                return;
              }
              const { resolved, official } = await saveConfig(body.value);
              writeJson(res, 200, {
                ok: true,
                value: {
                  saved: resolved,
                  fields: CONFIG_FIELDS,
                  value: resolved,
                  override: resolved,
                  editable: true,
                  officialCompaction: official,
                },
              });
              return;
            }
            if (method === "status") {
              // What the dock buttons ask before enabling an action: is this
              // session's conversation running, and is one of this plugin's
              // operations already holding it. Both answers come from the log
              // and the task lock rather than from the agent, so a second
              // window sees a task a first window is running.
              const sessionId =
                typeof body.sessionId === "string" ? body.sessionId : "";
              const agent =
                sessionId === "" ? undefined : agentForSession(ctx, sessionId);
              let running = false;
              if (agent !== undefined) {
                try {
                  const state = inspectEntryState(agent.session);
                  running =
                    state.openTurn !== undefined && state.openTurn !== null;
                } catch {
                  /* a session that cannot be inspected is not known to run */
                }
              }
              const locks = await taskLocksFor(ctx).status();
              const key = `context:${sessionId}`;
              writeJson(res, 200, {
                ok: true,
                value: {
                  sessionId,
                  running,
                  task: locks.some((entry) => entry.key === key),
                  locks,
                },
              });
              return;
            }
            if (method === "pricePresets") {
              writeJson(res, 200, { ok: true, value: pricePresetCatalog() });
              return;
            }
            if (method === "applyPresets") {
              // Presets fill a draft the modal still owns, so the draft travels
              // here and goes back resolved: one round trip, and every value
              // the modal shows afterwards has already passed `Config` — a
              // preset can never introduce a row the save would refuse.
              const applied = [];
              const ids =
                Array.isArray(body.ids) && body.ids.length > 0
                  ? body.ids
                  : pricePresetCatalog().presets.map((preset) => preset.id);
              for (const id of ids) {
                const keys = applyPricePreset(body.value, id);
                if (keys !== null) applied.push({ id, models: keys });
              }
              if (applied.length === 0) {
                writeJson(res, 400, {
                  ok: false,
                  error: {
                    code: "invalid",
                    message: t("api.presetRequired"),
                  },
                });
                return;
              }
              let resolved;
              try {
                resolved = Config(body.value);
              } catch (error) {
                writeJson(res, 400, {
                  ok: false,
                  error: {
                    code: "invalid",
                    message:
                      error instanceof Error ? error.message : String(error),
                  },
                });
                return;
              }
              writeJson(res, 200, {
                ok: true,
                value: { value: resolved, applied },
              });
              return;
            }
            if (method === "configBackups") {
              const list = await readBackups();
              writeJson(res, 200, {
                ok: true,
                value: {
                  backups: list.map((entry, position) => ({
                    position,
                    at: entry.at,
                  })),
                },
              });
              return;
            }
            if (method === "restoreConfig") {
              const list = await readBackups();
              const position = Number.isInteger(body.position)
                ? body.position
                : 0;
              const chosen = list[position];
              if (chosen === undefined) {
                writeJson(res, 404, {
                  ok: false,
                  error: {
                    code: "not-found",
                    message: t("api.backupMissing"),
                  },
                });
                return;
              }
              // `saveConfig` snapshots the state being replaced on its own, so
              // a restore is undoable exactly like a save: pressing restore
              // twice puts the user back where they started instead of
              // trapping them in the past. The restored value passes `Config`
              // like any other write.
              const { resolved } = await saveConfig(chosen.value);
              writeJson(res, 200, {
                ok: true,
                value: {
                  saved: resolved,
                  fields: CONFIG_FIELDS,
                  value: resolved,
                  override: resolved,
                  editable: true,
                  restoredAt: chosen.at,
                },
              });
              return;
            }
            if (method === "clearCache") {
              // The settings window's escape hatch: drop every cached fold so
              // the next panel open re-reads the corpus from zero.
              await index.clear();
              writeJson(res, 200, { ok: true, value: { cleared: true } });
              return;
            }
            if (method === "report") {
              // P3: a report is built from the snapshot the panel already has,
              // so a request costs no second scan. The period is validated here
              // rather than trusted from the Client.
              const period = ["day", "week", "month"].includes(body.period)
                ? body.period
                : (config?.reportPeriod ?? "week");
              const doc = await decorate(index.snapshot(null), false);
              const report = buildReport(doc, {
                period,
                timeZone: rules.timeZone,
                currency: rules.currency,
              });
              writeJson(res, 200, { ok: true, value: report });
              return;
            }
            if (method === "priceSync") {
              // P3: an optional convenience. No stable public price API is
              // guaranteed, so a failed fetch is reported honestly and the
              // manual price sheet stays authoritative.
              const fetched = await fetchPriceCatalog();
              const value = fetched.ok
                ? mergePriceRows(rules.models, fetched.entries, {
                    onlyMissing: body.onlyMissing !== false,
                  })
                : null;
              writeJson(res, 200, {
                ok: true,
                value: {
                  ...fetched,
                  models: value,
                  summary: priceSyncSummary(rules.models, fetched.entries),
                },
              });
              return;
            }
            if (method === "budgetAction") {
              // P3: the only hard action this plugin takes on its own is
              // compacting the session that is actually open. It never changes
              // the model, spends money or publishes anything, and it is off
              // unless the config switch is on.
              const enabled = config?.budgetAction?.enabled === true;
              const sessionId =
                typeof body.sessionId === "string" ? body.sessionId : "";
              const agent =
                sessionId === "" ? undefined : agentForSession(ctx, sessionId);
              const cooldown = config?.budgetAction?.cooldownMs ?? 3_600_000;
              const cooling = Date.now() - lastBudgetActionAt < cooldown;
              if (!enabled || agent === undefined || cooling) {
                writeJson(res, 200, {
                  ok: true,
                  value: {
                    compacted: false,
                    reason: !enabled
                      ? "disabled"
                      : agent === undefined
                        ? "no-session"
                        : "cooldown",
                  },
                });
                return;
              }
              lastBudgetActionAt = Date.now();
              const outcome = await runContextOp("compact", agent);
              const url = config?.budgetAction?.webhookUrl ?? "";
              if (url !== "") {
                try {
                  await fetch(url, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({ at: Date.now(), reason: "budget" }),
                    signal: AbortSignal.timeout(5000),
                  });
                } catch {
                  /* a dead webhook must not fail the action */
                }
              }
              writeJson(res, 200, {
                ok: true,
                value: { compacted: outcome.ok, result: outcome.text },
              });
              return;
            }
            writeJson(res, 404, {
              ok: false,
              error: {
                code: "not-found",
                message: t("api.unknownMethod", { method }),
              },
            });
          } catch (error) {
            ctx.logger?.warn?.(
              `dsh-token-panorama: ${ROUTE}/${method} failed: ${String(error)}`,
            );
            const message =
              error instanceof Error && typeof error.i18nKey === "string"
                ? t(error.i18nKey, error.i18nValues)
                : error instanceof Error
                  ? error.message
                  : String(error);
            writeJson(res, 500, {
              ok: false,
              error: { code: "internal", message },
            });
          }
        },
      }),
    "dsh-token-panorama: usage route",
  );
}

//#endregion

/**
 * The schema the projection unit validates its rows with.
 *
 * The registry calls `.parse` on the state before serving it and on every
 * change notification, so this has to be a real validator — schemastery, which
 * the config uses, has no `.parse` and is not one. Zod is resolved through the
 * profile the same way `lib/schema.js` resolves schemastery, because a linked
 * plugin has no `node_modules` of its own.
 *
 * The schema is deliberately shallow. Its job is to prove the served value is
 * the shape a slot row table has, not to be the fold's own validator: a damaged
 * row is dropped by `slotsOf` when the fold reads it back, which is the one
 * place that has to agree with what a fresh fold would produce.
 * @returns the schema, or undefined when this profile cannot supply zod.
 */
function projectionSchema() {
  const base = process.env.DSH_PROFILE_DIR;
  const probes = [];
  if (typeof base === "string" && base !== "")
    probes.push(join(base, "package.json"));
  probes.push(join(process.cwd(), "package.json"));
  for (const probe of probes) {
    let lib;
    try {
      lib = createRequire(probe)("zod");
    } catch {
      continue;
    }
    const z = lib?.z ?? lib;
    if (typeof z?.object !== "function") continue;
    return z
      .object({
        zone: z.string(),
        title: z.string(),
        rows: z.array(z.array(z.union([z.string(), z.number()]))),
        // P2: the same fold also carries the serialized metric aggregate. It
        // is unknown() rather than a fixed shape so a newer fold cannot be
        // rejected by an older validator; deserializeMetrics() owns the shape.
        metrics: z.unknown().optional(),
      })
      .strict();
  }
  return undefined;
}
