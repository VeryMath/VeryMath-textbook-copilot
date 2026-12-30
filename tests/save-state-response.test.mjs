import test from 'node:test';
import assert from 'node:assert/strict';
import { saveCourseState } from '../src/lib/storage.ts';

test('保存课程状态后会把服务端返回的状态响应体读完，避免占住连接', async () => {
  const original = globalThis.fetch;
  let calls = 0;
  let returned;
  globalThis.fetch = async (url, options) => {
    calls++;
    assert.equal(String(url), '/api/courses/course-1/state');
    assert.equal(options.method, 'PUT');
    returned = new Response('{"messages":[]}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    return returned;
  };
  try {
    await saveCourseState('course-1', { page: 1, bookmarks: [], notes: [], conversationId: 'c1', messages: [], artifacts: [] });
    assert.equal(calls, 1);
    assert.equal(returned.bodyUsed, true);
  } finally {
    globalThis.fetch = original;
  }
});
