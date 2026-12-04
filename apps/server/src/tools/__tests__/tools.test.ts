import { describe, expect, it } from 'vitest';
import { builtinTools, buildSearchTool } from '../index';

describe('builtinTools', () => {
  it('registers three tools: alarm, time, calculator', () => {
    expect(Object.keys(builtinTools)).toEqual(
      expect.arrayContaining(['set_alarm', 'get_current_time', 'calculator']),
    );
  });

  it('set_alarm: sets alarm with time and message', async () => {
    const result = await builtinTools.set_alarm!.execute({
      time: '07:30',
      message: '起床啦',
    });
    expect(result).toContain('07:30');
    expect(result).toContain('起床啦');
  });

  it('get_current_time: returns formatted date with weekday', () => {
    const result = builtinTools.get_current_time!.execute({});
    expect(result).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} 星期[一二三四五六日]/);
  });

  it('calculator: evaluates basic arithmetic', () => {
    expect(builtinTools.calculator!.execute({ expression: '2 + 3 * 4' })).toBe('14');
    expect(builtinTools.calculator!.execute({ expression: '(1 + 2) * (3 + 4)' })).toBe('21');
    expect(builtinTools.calculator!.execute({ expression: '10 / 3' })).toBe('3.3333');
  });

  it('calculator: rejects unsafe expressions', () => {
    expect(builtinTools.calculator!.execute({ expression: 'require("fs")' })).toContain('错误');
    expect(builtinTools.calculator!.execute({ expression: 'process.exit()' })).toContain('错误');
  });

  it('calculator: handles invalid expressions gracefully', () => {
    expect(builtinTools.calculator!.execute({ expression: '2 +' })).toContain('错误');
    expect(builtinTools.calculator!.execute({ expression: '' })).toContain('错误');
  });

  it('get_weather: returns weather string with city name', async () => {
    const result = await builtinTools.get_weather!.execute({ city: 'Beijing' });
    expect(result).toContain('Beijing');
    expect(result).toMatch(/温度.*°C/);
  });

  it('buildSearchTool: returns empty when no API key', () => {
    const tools = buildSearchTool(null);
    expect(Object.keys(tools)).toHaveLength(0);
  });

  it('buildSearchTool: registers web_search when API key provided', () => {
    const tools = buildSearchTool('test-key');
    expect(Object.keys(tools)).toContain('web_search');
    expect(tools.web_search!.description).toContain('搜索');
  });
});
