// 课程状态保存节奏：空闲 200ms 后落盘；流式输出持续不断时最多攒 2s 必须落盘一次。
export const SAVE_DEBOUNCE_MS = 200;
export const SAVE_MAX_WAIT_MS = 2000;

// 距离下一次落盘还要等多久；返回 0 表示立即保存。
export function persistDelay(startedAt: number, now: number): number {
  const elapsed = Math.max(0, now - startedAt);
  if (elapsed >= SAVE_MAX_WAIT_MS) return 0;
  return Math.min(SAVE_DEBOUNCE_MS, SAVE_MAX_WAIT_MS - elapsed);
}
