import type { DbHandle } from '../db/client';
import { getPrompt } from '../prompts';
import { getActivePersona } from './repository';
import { renderPersonaStyleSection } from './render';

/**
 * 人格 system 前缀（内核 + 激活版本风格段）。
 * 聊天、主动消息、书架插件共用这一入口，保证"同一个人设"：
 * 内核读 prompts.json（可编辑），风格段读 DB 激活版本。
 */
export function composePersonaSystem(handle: DbHandle, agentId: string): string {
  const parts: string[] = [getPrompt('persona_core_md')];
  const active = getActivePersona(handle, agentId);
  if (active) parts.push(renderPersonaStyleSection(active.evolvable, active.version));
  return parts.filter((part) => part.length > 0).join('\n\n');
}
