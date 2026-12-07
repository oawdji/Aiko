import { z } from 'zod';

/**
 * 内置工具集（Phase 1：闹钟 / 日期时间 / 计算器）。
 * 工具定义给 LLM 看（description + zod 参数 schema），execute 在服务端执行。
 * LLM 自主决定何时调用哪个工具——AI SDK 拦截 tool-call → execute → 结果回传。
 */

export type ToolDefinition = {
  description: string;
  parameters: z.ZodType;
  execute: (args: unknown) => Promise<string> | string;
};

/** 闹钟：设定一个提醒（本地应用，存入内存表供 UI 展示）。 */
const setAlarmTool: ToolDefinition = {
  description:
    '设定一个闹钟/提醒。用户说"提醒我""叫我""设个闹钟"时调用。' +
    'time 格式 "HH:MM"（24 小时制），message 是提醒内容。' +
    '返回确认信息，包括设定时间。',
  parameters: z.object({
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, '时间格式 HH:MM（24 小时制）'),
    message: z.string().min(1).max(100, '提醒内容不超过 100 字'),
  }),
  execute: (args) => {
    const { time, message } = args as { time: string; message: string };
    return `闹钟已设定：${time}，提醒内容：${message}`;
  },
};

/** 日期时间：获取当前日期时间。 */
const getCurrentTimeTool: ToolDefinition = {
  description:
    '获取当前的日期和时间（本地时区）。用户问"今天几号""现在几点""星期几"时调用。' +
    '返回格式：YYYY-MM-DD HH:MM:SS 星期X。',
  parameters: z.object({}),
  execute: () => {
    const now = new Date();
    const days = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
      `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())} ` +
      `${days[now.getDay()]}`;
  },
};

/** 计算器：安全数学运算。 */
const calculatorTool: ToolDefinition = {
  description:
    '执行数学计算。用户问"算一下""多少""等于多少"时调用。' +
    'expression 是数学表达式，只支持 + - * / ( ) 和数字。' +
    '返回计算结果（保留 4 位小数）。',
  parameters: z.object({
    expression: z.string().min(1).max(200, '表达式不超过 200 字符'),
  }),
  execute: (args) => {
    const { expression } = args as { expression: string };
    // 安全求值：只允许数字和运算符
    if (!/^[\d\s+\-*/().eE]+$/.test(expression)) {
      return '错误：表达式包含不支持的字符';
    }
    try {
      const result = Function(`"use strict"; return (${expression})`)() as number;
      if (!Number.isFinite(result)) return '错误：计算结果无效';
      return String(Math.round(result * 10000) / 10000);
    } catch {
      return '错误：表达式格式不正确';
    }
  },
};

/** 天气：查询城市天气（wttr.in 免费，无需 API key）。 */
const getWeatherTool: ToolDefinition = {
  description:
    '查询城市天气。用户问"今天天气怎么样""XX 天气"时调用。' +
    'city 是城市名（中文或英文）。返回天气、温度、湿度。',
  parameters: z.object({
    city: z.string().min(1).max(50, '城市名不超过 50 字符'),
  }),
  execute: async (args) => {
    const { city } = args as { city: string };
    try {
      const url = `https://wttr.in/${encodeURIComponent(city)}?format=j1`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return `查询失败：HTTP ${res.status}`;
      const data = await res.json() as {
        current_condition?: Array<{
          temp_C?: string;
          humidity?: string;
          weatherDesc?: Array<{ value?: string }>;
        }>;
      };
      const cur = data.current_condition?.[0];
      if (!cur) return '没有获取到天气数据';
      const temp = cur.temp_C ?? '?';
      const humidity = cur.humidity ?? '?';
      const desc = cur.weatherDesc?.[0]?.value ?? '未知';
      return `${city} 当前天气：${desc}，温度 ${temp}°C，湿度 ${humidity}%`;
    } catch {
      return '查询失败：网络错误';
    }
  },
};

/** 全部内置工具（Phase 1 + Phase 2 天气）。 */
export const builtinTools: Record<string, ToolDefinition> = {
  set_alarm: setAlarmTool,
  get_current_time: getCurrentTimeTool,
  calculator: calculatorTool,
  get_weather: getWeatherTool,
};

/**
 * 网页搜索工具（Phase 2）：需要 API key 才注册。
 * key 从 app_settings.search_api_key 或环境变量 SEARCH_API_KEY 读取。
 */
export function buildSearchTool(apiKey: string | null): Record<string, ToolDefinition> | Record<string, never> {
  if (!apiKey) return {};
  return {
    web_search: {
      description:
        '搜索互联网获取信息。用户问"帮我查一下""搜一下""最新消息"时调用。' +
        'query 是搜索关键词。返回搜索结果摘要（前 3 条）。',
      parameters: z.object({
        query: z.string().min(1).max(200, '搜索词不超过 200 字符'),
      }),
      execute: async (args) => {
        const { query } = args as { query: string };
        try {
          const res = await fetch('https://api.tavily.com/search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              api_key: apiKey,
              query,
              max_results: 3,
            }),
            signal: AbortSignal.timeout(15_000), // Tavily 挂起时避免 LLM 流卡死
          });
          if (!res.ok) return `搜索失败：HTTP ${res.status}`;
          const data = await res.json() as { results?: Array<{ title: string; content: string }> };
          if (!data.results || data.results.length === 0) return '没有找到相关结果';
          return data.results
            .map((r, i) => `${i + 1}. ${r.title}\n${r.content.slice(0, 200)}`)
            .join('\n\n');
        } catch {
          return '搜索失败：网络错误';
        }
      },
    },
  };
}
