import { PERSONA_ANCHORS, type PersonaEvolvable } from '@aiko/shared';
import { renderTemplate } from '../prompts';

function describeNumeric(value: number, lowAnchor: string, highAnchor: string): string {
  const pct = Math.round(value * 100);
  let tendency: string;
  if (value < 0.33) {
    tendency = `偏向“${lowAnchor}”`;
  } else if (value > 0.67) {
    tendency = `偏向“${highAnchor}”`;
  } else {
    tendency = `居中，介于“${lowAnchor}”与“${highAnchor}”之间`;
  }
  return `${pct}%（${tendency}）`;
}

/**
 * 把 evolvable 配置渲染为注入 system 的风格段（锚点词 + 数值）。
 * 模板来自 prompts.json（persona_style_section），可整体自定义格式；
 * 纯函数：只依赖入参与模板文本，无 DB 访问。
 */
export function renderPersonaStyleSection(e: PersonaEvolvable, version: number): string {
  const a = PERSONA_ANCHORS;
  return renderTemplate('persona_style_section', {
    version: String(version),
    verbosity: a.verbosity.values[e.verbosity],
    verbosityLow: a.verbosity.lowAnchor,
    verbosityHigh: a.verbosity.highAnchor,
    warmth: describeNumeric(e.warmth, a.warmth.lowAnchor, a.warmth.highAnchor),
    humor: describeNumeric(e.humor, a.humor.lowAnchor, a.humor.highAnchor),
    proactive: describeNumeric(e.proactiveQuestions, a.proactiveQuestions.lowAnchor, a.proactiveQuestions.highAnchor),
    notes: e.notes.length > 0 ? e.notes.join('；') : '无',
  });
}
