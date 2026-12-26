import { test } from 'node:test';
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { basename, join } from 'node:path';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';

test('普通状态查询不启动课件程序，手动检查仍返回检测结果', async t => {
  const parent = join(process.cwd(), '.local-checks');
  await mkdir(parent, { recursive: true });
  const home = await mkdtemp(join(parent, 'status-'));
  t.after(() => rm(home, { recursive: true }));
  process.env.COURSE_COPILOT_HOME = home;
  process.env.PI_OFFLINE = '1';
  const { initModelRuntime, getPiAgentStatus, disposePiAgent } = await import('../server/pi-agent.mjs');
  await initModelRuntime(home);
  t.after(disposePiAgent);
  const children = [];
  const monitor = channel('child_process');
  const record = ({ process }) => children.push(process);
  monitor.subscribe(record);
  t.after(() => monitor.unsubscribe(record));
  const status = await getPiAgentStatus();
  assert.equal(status.latex?.engine, undefined);
  assert.equal(children.filter(p => /^(xelatex|kpsewhich)(\.exe)?$/.test(basename(p.spawnfile))).length, 0);
  const explicit = await getPiAgentStatus(true);
  assert.equal(typeof explicit.latex.engine, 'string');
  assert(Array.isArray(explicit.latex.missing));
  if (explicit.latex.engine) assert(children.some(p => basename(p.spawnfile).startsWith('xelatex')));
});
