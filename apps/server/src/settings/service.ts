import { eq } from 'drizzle-orm';
import { generateText } from 'ai';
import {
  LlmConnectionInfoSchema,
  SettingsResponseSchema,
  type LlmConnectionInfo,
  type LlmConnectionTestResponse,
  type SettingsResponse,
  type UpdateSettingsRequestBody,
} from '@aiko/shared';
import {
  LLM_DEFAULT_BASE_URL,
  LLM_DEFAULT_MODEL,
  type LlmConfig,
} from '../config/llm';
import type { DbHandle } from '../db/client';
import { appSettings } from '../db/schema';
import { getChatModel } from '../llm/provider';
import { loadProactiveConfig } from '../proactive/config';
import { getMemoryRetrievalStatus } from '../chat/memory-client';
import { DEFAULT_MAX_CONTEXT_MESSAGES } from '../chat/recent-window';

/** §12.4 推导规则失败（maxContextMessages 为奇数等）时抛出，route 映射 400。 */
export class SettingsValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SettingsValidationError';
  }
}

const THEME_KEY = 'theme';
const RECENT_WINDOW_ROUNDS_KEY = 'recent_window_rounds';
const MAX_CONTEXT_MESSAGES_KEY = 'max_context_messages';
const LLM_BASE_URL_KEY = 'llm_base_url';
const LLM_MODEL_KEY = 'llm_model';
const LLM_API_KEY_KEY = 'llm_api_key';

const PROACTIVE_KEYS = {
  enabled: 'proactive_enabled',
  arousalThreshold: 'proactive_arousal_threshold',
  maxPer24h: 'proactive_max_per_24h',
  quietStart: 'proactive_quiet_start',
  quietEnd: 'proactive_quiet_end',
  minIntervalMinutes: 'proactive_min_interval_minutes',
} as const;

const INNER_LIFE_KEY = 'inner_life';

/** 内心生活开关默认值：日记与梦境默认开启。 */
export const INNER_LIFE_DEFAULTS = { diary: true, dreams: true } as const;

/** 读取内心生活开关（日记/梦境生成与梦痕浮出共用）；缺失回退默认。 */
export function readInnerLife(handle: DbHandle): { diary: boolean; dreams: boolean } {
  const raw = readSettingValue(handle, INNER_LIFE_KEY) as { diary?: boolean; dreams?: boolean } | undefined;
  return {
    diary: raw?.diary ?? INNER_LIFE_DEFAULTS.diary,
    dreams: raw?.dreams ?? INNER_LIFE_DEFAULTS.dreams,
  };
}

export function readSettingValue(handle: DbHandle, key: string): unknown {
  const row = handle.db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .get();
  return row ? JSON.parse(row.valueJson) : undefined;
}

/** 聊天近期窗口大小（用户可调；缺失/非法时回退全局默认 30，钳制 2~200 防呆）。 */
export function readMaxContextMessages(handle: DbHandle): number {
  const raw = readSettingValue(handle, MAX_CONTEXT_MESSAGES_KEY);
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_MAX_CONTEXT_MESSAGES;
  return Math.min(200, Math.max(2, Math.round(n)));
}

function writeSettingValue(handle: DbHandle, key: string, value: unknown, now: string): void {
  const valueJson = JSON.stringify(value);
  const existing = handle.db
    .select()
    .from(appSettings)
    .where(eq(appSettings.key, key))
    .get();
  if (existing) {
    handle.db
      .update(appSettings)
      .set({ valueJson, updatedAt: now })
      .where(eq(appSettings.key, key))
      .run();
  } else {
    handle.db.insert(appSettings).values({ key, valueJson, updatedAt: now }).run();
  }
}

function clearSettingValue(handle: DbHandle, key: string): void {
  handle.db.delete(appSettings).where(eq(appSettings.key, key)).run();
}

/** 从 app_settings 键值表读取并组装 AppSettings（seed 保证键存在）。 */
export function readAppSettings(handle: DbHandle) {
  const rows = handle.db.select().from(appSettings).all();
  const values = new Map(rows.map((row) => [row.key, JSON.parse(row.valueJson)]));

  return SettingsResponseSchema.shape.settings.parse({
    defaultAgentId: values.get('default_agent_id'),
    recentWindowRounds: values.get('recent_window_rounds'),
    maxContextMessages: values.get('max_context_messages'),
    theme: values.get('theme'),
    proactive: loadProactiveConfig(handle),
    innerLife: readInnerLife(handle),
  });
}

export type EffectiveLlmSettings = {
  baseUrl: string;
  model: string;
  apiKey: string | null;
};

/**
 * 生效 LLM 配置：app_settings 覆盖 > 环境变量 > DeepSeek 默认值。
 * Key 只写不读（api-contract.md §12.6），任何响应不得回显完整 Key。
 */
export function resolveEffectiveLlmSettings(handle: DbHandle): EffectiveLlmSettings {
  const dbBaseUrl = readSettingValue(handle, LLM_BASE_URL_KEY);
  const dbModel = readSettingValue(handle, LLM_MODEL_KEY);
  const dbApiKey = readSettingValue(handle, LLM_API_KEY_KEY);
  const envApiKey = process.env.LLM_API_KEY?.trim();

  return {
    baseUrl:
      (typeof dbBaseUrl === 'string' && dbBaseUrl) ||
      process.env.LLM_BASE_URL?.trim() ||
      LLM_DEFAULT_BASE_URL,
    model:
      (typeof dbModel === 'string' && dbModel) ||
      process.env.LLM_MODEL?.trim() ||
      LLM_DEFAULT_MODEL,
    apiKey:
      (typeof dbApiKey === 'string' && dbApiKey) ||
      (envApiKey ? envApiKey : null),
  };
}

function toConnectionInfo(settings: EffectiveLlmSettings): LlmConnectionInfo {
  const configured = typeof settings.apiKey === 'string' && settings.apiKey.length > 0;
  return LlmConnectionInfoSchema.parse({
    baseUrl: settings.baseUrl,
    model: settings.model,
    apiKeyConfigured: configured,
    apiKeyHint: configured ? '****' + settings.apiKey!.slice(-4) : null,
  });
}

export function getSettingsResponse(handle: DbHandle): SettingsResponse {
  const searchKey = readSettingValue(handle, 'search_api_key');
  return SettingsResponseSchema.parse({
    settings: readAppSettings(handle),
    llm: toConnectionInfo(resolveEffectiveLlmSettings(handle)),
    searchApiKeyConfigured: typeof searchKey === 'string' && searchKey.length > 0,
    memory: getMemoryRetrievalStatus(),
  });
}

/**
 * PATCH /api/settings（§12）：只更新传入字段；
 * rounds/maxContext 满足 §12.4 推导规则（单传一个自动推导）。
 */
export function updateSettings(
  handle: DbHandle,
  body: UpdateSettingsRequestBody,
  now: string,
): SettingsResponse {
  if (body.theme !== undefined) {
    writeSettingValue(handle, THEME_KEY, body.theme, now);
  }

  let rounds = body.recentWindowRounds;
  let maxContext = body.maxContextMessages;
  if (rounds !== undefined && maxContext === undefined) {
    maxContext = rounds * 2;
  }
  if (maxContext !== undefined && rounds === undefined) {
    if (maxContext % 2 !== 0) {
      throw new SettingsValidationError(
        'maxContextMessages must be even to derive recentWindowRounds',
      );
    }
    rounds = maxContext / 2;
  }
  if (rounds !== undefined) {
    writeSettingValue(handle, RECENT_WINDOW_ROUNDS_KEY, rounds, now);
  }
  if (maxContext !== undefined) {
    writeSettingValue(handle, MAX_CONTEXT_MESSAGES_KEY, maxContext, now);
  }

  if (body.llmBaseUrl !== undefined) {
    writeSettingValue(handle, LLM_BASE_URL_KEY, body.llmBaseUrl, now);
  }
  if (body.llmModel !== undefined) {
    writeSettingValue(handle, LLM_MODEL_KEY, body.llmModel, now);
  }
  if (body.llmApiKey !== undefined) {
    if (body.llmApiKey === null) {
      clearSettingValue(handle, LLM_API_KEY_KEY);
    } else {
      writeSettingValue(handle, LLM_API_KEY_KEY, body.llmApiKey, now);
    }
  }
  if (body.searchApiKey !== undefined) {
    if (body.searchApiKey === null) {
      clearSettingValue(handle, 'search_api_key');
    } else {
      writeSettingValue(handle, 'search_api_key', body.searchApiKey, now);
    }
  }

  if (body.proactive !== undefined) {
    // 部分更新：与当前配置合并后逐键写入（seed 保证键存在，write 为 upsert）
    const current = loadProactiveConfig(handle);
    const merged = { ...current, ...body.proactive };
    writeSettingValue(handle, PROACTIVE_KEYS.enabled, merged.enabled, now);
    writeSettingValue(handle, PROACTIVE_KEYS.arousalThreshold, merged.arousalThreshold, now);
    writeSettingValue(handle, PROACTIVE_KEYS.maxPer24h, merged.maxPer24h, now);
    writeSettingValue(handle, PROACTIVE_KEYS.quietStart, merged.quietStart, now);
    writeSettingValue(handle, PROACTIVE_KEYS.quietEnd, merged.quietEnd, now);
    writeSettingValue(handle, PROACTIVE_KEYS.minIntervalMinutes, merged.minIntervalMinutes, now);
  }

  if (body.innerLife !== undefined) {
    // 部分更新：与当前开关合并后整体写入（默认开启）
    const merged = { ...readInnerLife(handle), ...body.innerLife };
    writeSettingValue(handle, INNER_LIFE_KEY, merged, now);
  }

  return getSettingsResponse(handle);
}

/** §12.6 连接测试：一次最小真实调用，不改变现有配置，失败不回显 Key。 */
export async function testLlmConnection(handle: DbHandle): Promise<LlmConnectionTestResponse> {
  const settings = resolveEffectiveLlmSettings(handle);
  if (!settings.apiKey) {
    return { ok: false, latencyMs: 0, errorCode: 'LLM_REQUEST_FAILED' };
  }
  const config: LlmConfig = {
    baseUrl: settings.baseUrl,
    model: settings.model,
    apiKey: settings.apiKey,
  };
  const start = Date.now();
  try {
    await generateText({
      model: getChatModel(config),
      system: 'You are a connection probe. Reply with exactly: ok',
      prompt: 'ping',
    });
    return { ok: true, latencyMs: Date.now() - start, errorCode: null };
  } catch {
    return { ok: false, latencyMs: Date.now() - start, errorCode: 'LLM_REQUEST_FAILED' };
  }
}
/** F36 调试模式开关（app_settings.debug_mode，默认关闭）。 */
export function isDebugModeEnabled(handle: DbHandle): boolean {
  return readSettingValue(handle, 'debug_mode') === true;
}
