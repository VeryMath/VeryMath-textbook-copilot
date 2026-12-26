import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';

test('停止请求等到资源释放，不能影响另一个请求', async () => {
  const { beginRun, stopRun } = await import('../server/run-control.mjs');
  const id = randomUUID();
  const active = beginRun({requestId:id, skillId:'chat', scope:'none'}, 'answer');
  assert.equal(await stopRun(randomUUID()), false);
  assert(!active.signal.aborted);
  const done = stopRun(id);
  assert(active.signal.aborted);
  let acknowledged = false;
  done.then(() => { acknowledged = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert(!acknowledged);
  assert.equal(active.finish().status, 'stopped');
  assert.equal(await done, true);
  assert.equal(await stopRun(id), false);
});

test('相同页面连续重复读取会停止，记录中不含教材或问题', async () => {
  const { beginRun } = await import('../server/run-control.mjs');
  const request = {skillId:'chat',scope:'page',prompt:'请用一句话解释梯度下降，限30个字。'};
  const active = beginRun(request,'agent');
  active.turn();
  active.readPages(134,141,'none');
  active.readPages(135,135,'none');
  assert(!active.signal.aborted);
  for (let i=0;i<4 && !active.signal.aborted;i++) active.readPages(135,135,'none');
  assert(active.signal.aborted);
  const summary = active.finish();
  assert.equal(summary.status,'limit');
  assert(!JSON.stringify(summary).includes(request.prompt));
  assert(!('page' in summary) && !('pageRange' in summary));
});

test('正常完成记录首字和模型轮次，计时使用单调时钟', async () => {
  const { beginRun } = await import('../server/run-control.mjs');
  const active = beginRun({skillId:'explain',scope:'page'},'answer');
  active.turn();
  active.text();
  const summary = active.finish('done');
  assert.equal(summary.turns,1);
  assert.equal(summary.status,'done');
  assert(summary.modelStartMs <= summary.firstTextMs && summary.firstTextMs <= summary.elapsedMs);
});
