/**
 * Built-in model price presets, filled from prices fetched off the network.
 *
 * Every row records where its numbers come from and when they were read,
 * because a price sheet is only true on the day it was published: the
 * settings window shows the data date beside each preset and asks the user
 * to re-check before trusting an old one. Nothing here is guessed — the
 * numbers were transcribed from the cited pages on `asOf`.
 *
 * Units are the same as the config sheet: price per 1M tokens, in the
 * currency named on each preset. `row` matches `ModelConfig` so applying a
 * preset is a plain assignment into the draft, re-validated by `Config` on
 * save like any hand-typed value.
 */

import { modelRow } from "./schema.js";

/** The day the built-in numbers were read off the cited pages. */
export const PRESETS_AS_OF = "2026-12-18";

/**
 * One price preset.
 * @typedef {object} PricePreset
 * @property {string} id - stable key the settings window selects on.
 * @property {string} provider - whose price list this came from.
 * @property {string[]} models - every config sheet key this row fills.
 * @property {string} label - what the picker shows.
 * @property {"CNY"|"USD"} currency - the currency the source lists.
 * @property {string} asOf - the day the numbers were fetched.
 * @property {string} source - the page the numbers were read from.
 * @property {string} note - caveats the picker shows beside the row.
 * @property {object} row - the `ModelConfig` row to write.
 * @property {object} [peakProfile] - peak schedule to ensure exists, keyed
 *   `peakProfileName`, when the source publishes one.
 * @property {string} [peakProfileName] - key of the schedule to ensure.
 */

/**
 * The DeepSeek peak schedule, expressed the way their docs define it.
 *
 * The footnote on the pricing page is exact: peak is Beijing-time Monday
 * through Friday, excluding Chinese statutory holidays, 09:00-12:00 and
 * 14:00-18:00; weekends and statutory holidays are off-peak all day. That is
 * the `workweek` mode — a plain weekday list would bill a holiday Tuesday at
 * peak, and the older `workday` mode bills an ordinary Saturday at peak.
 * The windows are wall-clock in the configured billing zone, so a zone other
 * than Asia/Shanghai has to shift them by hand; the preset says so.
 */
const DEEPSEEK_PEAK = {
  mode: "workweek",
  windows: [
    { start: "09:00", end: "12:00" },
    { start: "14:00", end: "18:00" },
  ],
  weekdays: [1, 2, 3, 4, 5],
  offPeakRatio: 0.5,
};

/**
 * The built-in price sheet.
 *
 * A cache write is billed the way each provider bills it, not by a shared
 * rule. Rows use the default 5-minute write tier unless the note says
 * otherwise: DeepSeek charges the miss rate, OpenAI 1.25× the input for its
 * 30-minute write (2.5× for 12-hour retention), Anthropic 1.25× for five
 * minutes and 2× for an hour, Kimi 1× input for its default five-minute TTL
 * (2× for an hour), and MiMo waives it. Gemini's implicit caching has no
 * separate write charge today; Google has announced that Gemini 4 writes
 * will cost 1.25× the input rate from 2027-01-12. Every row is the standard
 * list price per 1M tokens in the named currency; context tiers and future
 * price changes stay in the note because one row cannot express them.
 * @type {PricePreset[]}
 */
export const PRICE_PRESETS = [
  {
    id: "deepseek-flash",
    provider: "DeepSeek",
    models: ["deepseek-flash", "deepseek-v4-flash", "deepseek-v4.1-flash"],
    label: "DeepSeek deepseek-flash (V4.1-Flash-1214)",
    currency: "CNY",
    asOf: PRESETS_AS_OF,
    source: "https://api-docs.deepseek.com/zh-cn/quick_start/pricing",
    note: "官方中文价目（元/百万 tokens）取高峰价；空闲价=0.5x。缓存写入按未命中价计。官方模型名为 deepseek-flash（V4.1-Flash-1214）；旧名 deepseek-v4-flash 仍可调用并按 Flash 价计费。峰值窗口按北京时间，计费时区非 Asia/Shanghai 时请手动换算。",
    row: modelRow(2, 0.04, 2, 8, "deepseek-standard"),
    peakProfile: DEEPSEEK_PEAK,
    peakProfileName: "deepseek-standard",
  },
  {
    id: "deepseek-v4-pro",
    provider: "DeepSeek",
    models: ["deepseek-v4-pro", "deepseek-v4-pro-0813"],
    label: "DeepSeek deepseek-v4-pro (V4-Pro-0813)",
    currency: "CNY",
    asOf: PRESETS_AS_OF,
    source: "https://api-docs.deepseek.com/zh-cn/quick_start/pricing",
    note: "官方中文价目取高峰价；空闲价=0.5x。缓存写入按未命中价计。峰值窗口按北京时间。",
    row: modelRow(9, 0.3, 9, 27, "deepseek-standard"),
    peakProfile: DEEPSEEK_PEAK,
    peakProfileName: "deepseek-standard",
  },
  {
    id: "kimi-k3.1-pro",
    provider: "Moonshot",
    models: ["kimi-k3.1-pro"],
    label: "Kimi kimi-k3.1-pro",
    currency: "CNY",
    asOf: PRESETS_AS_OF,
    source: "https://platform.kimi.com/docs/pricing/chat",
    note: "官方中文价目（元/百万 tokens）；缓存写入按默认 5min TTL 档计为 13 元，1h TTL 档为 26 元；无峰谷差价。",
    row: modelRow(13, 1.3, 13, 68, ""),
  },
  {
    id: "kimi-k3",
    provider: "Moonshot",
    models: ["kimi-k3"],
    label: "Kimi kimi-k3",
    currency: "CNY",
    asOf: PRESETS_AS_OF,
    source: "https://platform.kimi.com/docs/pricing/chat",
    note: "官方中文价目（元/百万 tokens）；缓存写入按默认 5min TTL 档计为 20 元，1h TTL 档为 40 元；无峰谷差价。",
    row: modelRow(20, 2, 20, 100, ""),
  },
  {
    id: "mimo-v2.6-flash",
    provider: "Xiaomi",
    models: ["mimo-v2.6-flash"],
    label: "Xiaomi MiMo mimo-v2.6-flash",
    currency: "CNY",
    asOf: PRESETS_AS_OF,
    source: "https://mimo.mi.com/static/docs/price/pay-as-you-go.md",
    note: "官方中文价目（元/百万 tokens）；缓存写入限时免费（0）；无峰谷差价。",
    row: modelRow(1, 0.02, 0, 2, ""),
  },
  {
    id: "claude-sonnet-5.5",
    provider: "Anthropic",
    models: ["claude-sonnet-5-5", "claude-sonnet-5.5"],
    label: "Claude Sonnet 5.5",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://platform.claude.com/docs/en/about-claude/pricing (对照 apicostcheck.com/models/claude-sonnet-5-5/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=官方 cached input 价；缓存写按 5min TTL 档计（1.25×输入价，$2.50），1h TTL 档为 $4.00。无峰谷差价。",
    row: modelRow(2, 0.1, 2.5, 10, ""),
  },
  {
    id: "claude-opus-5.5",
    provider: "Anthropic",
    models: ["claude-opus-5-5", "claude-opus-5.5"],
    label: "Claude Opus 5.5",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://platform.claude.com/docs/en/about-claude/pricing (对照 apicostcheck.com/models/claude-opus-5-5/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=官方 cached input 价；缓存写按 5min TTL 档计（1.25×输入价，$5.00），1h TTL 档为 $8.00。无峰谷差价。",
    row: modelRow(4, 0.2, 5, 20, ""),
  },
  {
    id: "claude-haiku-5.5",
    provider: "Anthropic",
    models: ["claude-haiku-5-5", "claude-haiku-5.5"],
    label: "Claude Haiku 5.5",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://platform.claude.com/docs/en/about-claude/pricing (对照 apicostcheck.com/models/claude-haiku-5-5/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=官方 cached input 价；缓存写按 5min TTL 档计（1.25×输入价，$0.125），1h TTL 档为 $0.20。无峰谷差价。",
    row: modelRow(0.1, 0.01, 0.125, 0.5, ""),
  },
  {
    id: "claude-sonnet-4.6",
    provider: "Anthropic",
    models: ["claude-sonnet-4-6", "claude-sonnet-4.6"],
    label: "Claude Sonnet 4.6",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://platform.claude.com/docs/en/about-claude/pricing (对照 apicostcheck.com/models/claude-sonnet-4-6/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=官方 cached input 价；缓存写按 5min TTL 档计（1.25×输入价，$3.75），1h TTL 档为 $6.00。无峰谷差价。",
    row: modelRow(3, 0.3, 3.75, 15, ""),
  },
  {
    id: "claude-fable-5.2",
    provider: "Anthropic",
    models: ["claude-fable-5-2", "claude-fable-5.2"],
    label: "Claude Fable 5.2",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://platform.claude.com/docs/en/about-claude/pricing (对照 apicostcheck.com/models/claude-fable-5-2/，2026-12-18)",
    note: "USD/百万 tokens；缓存读为输入价的 2.5%（$0.20）；缓存写按 5min TTL 档计（1.25×输入价，$10.00），1h TTL 档为 $16.00。无峰谷差价。",
    row: modelRow(8, 0.2, 10, 40, ""),
  },
  {
    id: "claude-mythos-5.2",
    provider: "Anthropic",
    models: ["claude-mythos-5-2", "claude-mythos-5.2"],
    label: "Claude Mythos 5.2",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://platform.claude.com/docs/en/about-claude/pricing (对照 apicostcheck.com/models/claude-mythos-5-2/，2026-12-18)",
    note: "USD/百万 tokens；缓存读为输入价的 2.5%（$0.20）；缓存写按 5min TTL 档计（1.25×输入价，$10.00），1h TTL 档为 $16.00。无峰谷差价。",
    row: modelRow(8, 0.2, 10, 40, ""),
  },
  {
    id: "gpt-6.1-sol",
    provider: "OpenAI",
    models: ["gpt-6.1-sol"],
    label: "GPT-6.1 Sol",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://developers.openai.com/api/docs/pricing (对照 apicostcheck.com/models/gpt-6.1-sol/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=cached input；缓存写取官方 30min 档（1.25×输入价，$2.50），12h 档为输入价 2.5×。本行为标准档（≤272K 输入），超 272K 整次请求按长上下文档计费（输入 $4.00、缓存读 $0.20、缓存写 $5.00、输出 $15.00）。无峰谷差价。",
    row: modelRow(2, 0.1, 2.5, 10, ""),
  },
  {
    id: "gpt-6-astra",
    provider: "OpenAI",
    models: ["gpt-6-astra"],
    label: "GPT-6 Astra",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://developers.openai.com/api/docs/pricing (对照 apicostcheck.com/models/gpt-6-astra/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=cached input；缓存写取官方 30min 档（1.25×输入价，$12.50），12h 档为输入价 2.5×。本行为标准档（≤272K 输入），超 272K 整次请求按长上下文档计费（输入 $20.00、缓存读 $2.00、缓存写 $25.00、输出 $75.00）。无峰谷差价。",
    row: modelRow(10, 1, 12.5, 50, ""),
  },
  {
    id: "gpt-5.6-terra",
    provider: "OpenAI",
    models: ["gpt-5.6-terra"],
    label: "GPT-5.6 Terra",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://developers.openai.com/api/docs/pricing (对照 apicostcheck.com/models/gpt-5.6-terra/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=cached input；缓存写取官方 30min 档（1.25×输入价，$2.50），12h 档为输入价 2.5×。本行为标准档（≤272K 输入），超 272K 整次请求按长上下文档计费（输入 $4.00、缓存读 $0.40、缓存写 $5.00、输出 $18.00）。无峰谷差价。",
    row: modelRow(2, 0.2, 2.5, 12, ""),
  },
  {
    id: "gpt-6.2-sol",
    provider: "OpenAI",
    models: ["gpt-6.2-sol"],
    label: "GPT-6.2 Sol",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://developers.openai.com/api/docs/pricing (对照 apicostcheck.com/models/gpt-6.2-sol/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=cached input；缓存写取官方 30min 档（1.25×输入价，$2.50），12h 档为输入价 2.5×。本行为标准档（≤272K 输入），超 272K 整次请求按长上下文档计费（输入 $4.00、缓存读 $0.20、缓存写 $5.00、输出 $15.00）。无峰谷差价。",
    row: modelRow(2, 0.1, 2.5, 10, ""),
  },
  {
    id: "gpt-6.3-astra",
    provider: "OpenAI",
    models: ["gpt-6.3-astra"],
    label: "GPT-6.3 Astra",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://developers.openai.com/api/docs/pricing (对照 apicostcheck.com/models/gpt-6.3-astra/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=cached input；缓存写取官方 30min 档（1.25×输入价，$10.00），12h 档为输入价 2.5×。本行为标准档（≤272K 输入），超 272K 整次请求按长上下文档计费（输入 $16.00、缓存读 $0.80、缓存写 $20.00、输出 $60.00）。无峰谷差价。",
    row: modelRow(8, 0.4, 10, 40, ""),
  },
  {
    id: "gpt-6.1-terra",
    provider: "OpenAI",
    models: ["gpt-6.1-terra"],
    label: "GPT-6.1 Terra",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://developers.openai.com/api/docs/pricing (对照 apicostcheck.com/models/gpt-6.1-terra/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=cached input；缓存写取官方 30min 档（1.25×输入价，$1.25），12h 档为输入价 2.5×。本行为标准档（≤272K 输入），超 272K 整次请求按长上下文档计费（输入 $2.00、缓存读 $0.10、缓存写 $2.50、输出 $7.50）。无峰谷差价。",
    row: modelRow(1, 0.05, 1.25, 5, ""),
  },
  {
    id: "gemini-4-carbon",
    provider: "Google",
    models: ["gemini-4-carbon", "gemini-4-argon"],
    label: "Gemini 4 Carbon",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://aistudio.google.com/docs/pricing (对照 apicostcheck.com/models/gemini-4-carbon/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=官方 cached input 价（$0.20）；目前隐式缓存不单独收写入费，cacheWrite=0。2026-12-01 起输入/输出/缓存读均较此前翻倍；2026-12-15 起旧名 gemini-4-argon 自动路由到本模型并按 Carbon 价计费，故本行同时覆盖旧名。官方公告自 2027-01-12 起 Gemini 4 缓存写入按 1.25×输入价计费（届时 $5.00）。无峰谷差价。",
    row: modelRow(4, 0.2, 0, 20, ""),
  },
  {
    id: "gemini-3.8-flash",
    provider: "Google",
    models: ["gemini-3.8-flash"],
    label: "Gemini 3.8 Flash",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://aistudio.google.com/docs/pricing (对照 apicostcheck.com/models/gemini-3.8-flash/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=官方 cached input 价（$0.075）；目前隐式缓存不单独收写入费，cacheWrite=0。官方已公告自 2027-01-01 起上调为输入 $1.50、缓存读 $0.15、输出 $7.50；当前仍按 $0.75 / $0.075 / $3.75 计价。无峰谷差价。",
    row: modelRow(0.75, 0.075, 0, 3.75, ""),
  },
  {
    id: "gemini-4-neon",
    provider: "Google",
    models: ["gemini-4-neon"],
    label: "Gemini 4 Neon",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://aistudio.google.com/docs/pricing (对照 apicostcheck.com/models/gemini-4-neon/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=官方 cached input 价（$0.15）；目前隐式缓存不单独收写入费，cacheWrite=0。官方公告自 2027-01-12 起 Gemini 4 缓存写入按 1.25×输入价计费（届时 $3.75）。无峰谷差价。",
    row: modelRow(3, 0.15, 0, 15, ""),
  },
  {
    id: "gemini-4-hydrogen",
    provider: "Google",
    models: ["gemini-4-hydrogen"],
    label: "Gemini 4 Hydrogen",
    currency: "USD",
    asOf: PRESETS_AS_OF,
    source:
      "https://aistudio.google.com/docs/pricing (对照 apicostcheck.com/models/gemini-4-hydrogen/，2026-12-18)",
    note: "USD/百万 tokens；缓存读=官方 cached input 价（$0.075）；目前隐式缓存不单独收写入费，cacheWrite=0。官方公告自 2027-01-12 起 Gemini 4 缓存写入按 1.25×输入价计费（届时 $1.875）。无峰谷差价。",
    row: modelRow(1.5, 0.075, 0, 7.5, ""),
  },
];

/**
 * The wire view of the presets the settings window picks from.
 *
 * Flattened with the peak schedule's key spelled out so the Client never has
 * to know which presets carry a schedule; the Host merges any schedule into
 * the draft on apply.
 * @returns the preset list with its data date.
 */
export function pricePresetCatalog() {
  return {
    asOf: PRESETS_AS_OF,
    presets: PRICE_PRESETS.map((preset) => ({
      id: preset.id,
      provider: preset.provider,
      label: preset.label,
      models: preset.models,
      currency: preset.currency,
      asOf: preset.asOf,
      source: preset.source,
      note: preset.note,
      row: preset.row,
      peakProfileName: preset.peakProfileName ?? "",
    })),
  };
}

/**
 * Merge one preset into a draft config value, without touching other rows.
 *
 * Applied rows still go through `Config` on save — this only copies values,
 * so a preset can never write anything the schema would refuse.
 * @param draft - the draft config object the modal holds.
 * @param presetId - the preset to apply.
 * @returns the model keys written, or null when the preset is unknown.
 */
export function applyPricePreset(draft, presetId) {
  const preset = PRICE_PRESETS.find((candidate) => candidate.id === presetId);
  if (preset === undefined) return null;
  const models =
    draft.models !== undefined && draft.models !== null ? draft.models : {};
  for (const key of preset.models) models[key] = { ...preset.row };
  draft.models = models;
  if (preset.peakProfile !== undefined && preset.peakProfileName !== "") {
    const profiles =
      draft.peakProfiles !== undefined && draft.peakProfiles !== null
        ? draft.peakProfiles
        : {};
    profiles[preset.peakProfileName] = { ...preset.peakProfile };
    draft.peakProfiles = profiles;
  }
  return preset.models;
}
