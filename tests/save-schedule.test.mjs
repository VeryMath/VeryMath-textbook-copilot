import test from 'node:test';
import assert from 'node:assert/strict';
import { SAVE_DEBOUNCE_MS, SAVE_MAX_WAIT_MS, persistDelay } from '../src/lib/save-schedule.ts';

test('空闲时按 200ms 防抖保存', () => {
  assert.equal(SAVE_DEBOUNCE_MS, 200);
  assert.equal(persistDelay(1000, 1000), 200);
  assert.equal(persistDelay(1000, 1100), 200);
});

test('连续流式输出不断重置防抖时，最多攒 2s 就强制落盘', () => {
  assert.equal(SAVE_MAX_WAIT_MS, 2000);
  // 每 100ms 来一个增量：前 1.9s 仍按防抖等，但等待时间被最长等待截断
  assert.equal(persistDelay(1000, 2500), 200);
  assert.equal(persistDelay(1000, 2900), 100);
  assert.equal(persistDelay(1000, 3000), 0);
  assert.equal(persistDelay(1000, 3500), 0);
});

test('时钟回拨不会产生负延迟', () => {
  assert.equal(persistDelay(5000, 4000), 200);
});
