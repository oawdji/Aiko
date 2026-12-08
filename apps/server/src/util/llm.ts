import { generateText } from 'ai';
import type { DbHandle } from '../db/client';
import { resolveEffectiveLlmSettings } from '../settings/service';
import { getChatModel } from '../llm/provider';

/**
 * LLM 补全工厂（日记 / 梦境等惰性生成功能共用）：
 * 默认实现 = 生效 LLM 配置的一次最小生成调用；测试可注入自定义 complete。
 * system/prompt 由调用方构造（各自读 prompts.json / composePersonaSystem）。
 */

export type CompleteFn = (input: { system: string; prompt: string; maxOutputTokens?: number }) => Promise<string>;

/** 用生效 LLM 配置创建默认补全函数；未配置 Key 时抛错（调用方按"失败降级"处理）。 */
export function createCompleteFn(handle: DbHandle): CompleteFn {
  return async ({ system, prompt, maxOutputTokens }) => {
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
      // 推理模型（deepseek-flash）会先花 token 在 reasoning_content 上：惰性生成
      // （日记/梦）必须显式给足预算，否则思考吃光配额 → content 空 → 静默少写。
      maxOutputTokens: maxOutputTokens ?? 500,
    });
    return result.text;
  };
}
