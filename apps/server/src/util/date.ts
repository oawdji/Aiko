/**
 * 日期工具（日记 / 梦境等"惰性生成"功能共用）：
 * - 本地时区 YYYY-MM-DD（服务器运行在用户本机，本地时区即用户时区）；
 * - 本地日期的 [start, end] ISO 边界（按本地零点构造）；
 * - "昨天"的本地日期（now 减 24h 再取本地日期，bootstrap 惰性入口共用）。
 */

/** 本地时区 YYYY-MM-DD。 */
export function localDateString(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid date: ${iso}`);
  return d.toLocaleDateString('sv-SE');
}

/** 本地日期的 [startIso, endIso] 边界。 */
export function dayBounds(date: string): { startIso: string; endIso: string } {
  const start = new Date(`${date}T00:00:00`);
  const end = new Date(`${date}T23:59:59.999`);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

/** now 减 24 小时后的本地日期（"昨天"）。 */
export function yesterdayLocalDate(iso: string): string {
  return localDateString(new Date(Date.parse(iso) - 24 * 3600_000).toISOString());
}
