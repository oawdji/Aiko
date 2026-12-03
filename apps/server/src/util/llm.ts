import { generateText } from 'ai';
import type { DbHandle } from '../db/client';
import { resolveEffectiveLlmSettings } from '../settings/service';
import { getChatModel } from '../llm/provider';

/**
 * LLM 补全工厂（日记 / 梦境等惰性生成功能共用）：
 * 默认实现 = 生效 LLM 配置的一次最小生成调用；测试可注入自定义 complete。
 * system/prompt 由调用方构造（各自读 prompts.json / composePersonaSystem）。
 */

export type CompleteFn = (input: { system: string; prompt: string }) => Promise<string>;

/** 用生效 LLM 配置创建默认补全函数；未配置 Key 时抛错（调用方按"失败降级"处理）。 */
export function createCompleteFn(handle: DbHandle): CompleteFn {
  return async ({ system, prompt }) => {
    const settings = resolveEffectiveLlmSettings(handle);
    if (!settings.apiKey) {
      throw new Error('LLM API key is not configured');
    }
    const result = await generateText({
      model: getChatModel({
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey: settings.apiKey,
      }),
      system,
      prompt,
    });
    return result.text;
  };
}
