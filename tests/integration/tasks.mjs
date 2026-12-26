import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {join,resolve} from 'node:path';
import {mkdir,mkdtemp,rm,readFile,readdir,cp,stat} from 'node:fs/promises';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {createPiTools} from '../../server/pi-tools.mjs';

test('制作进程退出后恢复未完成项，已保存资料原件保持不变',async t=>{
  const {beginTask,listTasks,resumeRequest}=await import('../../server/learning/tasks.mjs');
  const parent=resolve('.local-checks');
  await mkdir(parent,{recursive:true});
  const root=await mkdtemp(join(parent,'resume-'));
  t.after(()=>rm(root,{recursive:true}));
  process.env.COURSE_COPILOT_HOME=root;
  const source=process.env.TEXTBOOK_TEST_LIBRARY;
  assert(source);
  await cp(join(source,'textbook'),join(root,'courses/textbook'),{recursive:true});
  const store=await import('../../server/course-store.mjs');
  const [book]=await store.listCourses();
  const context=await store.getCoursePaths(book.id);
  const child=fork(new URL('../helpers/interrupt.mjs',import.meta.url),[],{execArgv:[],env:{...process.env}});
  t.after(()=>{if(!child.killed)child.kill();});
  const [ack]=await once(child,'message',{signal:AbortSignal.timeout(30000)});
  const ended=once(child,'exit');
  child.kill('SIGKILL');
  await ended;
  const [job]=await listTasks(context);
  assert.equal(job.status,'interrupted');
  assert.equal(job.id,ack.id);
  assert.deepEqual(job.items.map(i=>i.done),[true,false]);
  const input=await resumeRequest(context,job.id);
  assert.deepEqual(input.pageRange,{start:134,end:141});
  const file=join(context.outputsDir,'.build/artifacts','result-'+ack.material+'.json');
  const original=await readFile(file);
  const stamp=(await stat(file,{bigint:true})).mtimeNs;
  const task=await beginTask(context,input);
  const save=await store.createGeneratedArtifactSaver(book.id,input);
  const id=randomUUID();
  try {
    const {publish}=await createPiTools({...context,request:input,task,publishArtifact:save,resultId:id,resultPath:join(context.outputsDir,'pending-'+id+'.json')});
    assert.equal((await publish(JSON.parse(original))).id,ack.material);
    const folder=join(context.outputsDir,'knowledge-graphs');
    const graph=JSON.parse(await readFile(join(folder,(await readdir(folder)).find(f=>f.startsWith('kg-')))));
    const saved=await publish(graph);
    assert.notEqual(saved.id,ack.material);
    assert.equal(task.remaining().length,0);
    task.finish('done');
  } finally {save.dispose();}
  assert(original.equals(await readFile(file)));
  assert.equal((await stat(file,{bigint:true})).mtimeNs,stamp);
  assert.equal((await listTasks(context))[0].status,'done');
  await assert.rejects(resumeRequest(context,job.id),{status:409});
  const retry=await beginTask(context,{...input,resumeId:undefined});
  const saveRetry=await store.createGeneratedArtifactSaver(book.id,input);
  const retryId=randomUUID();
  try {
    const {publish}=await createPiTools({...context,request:input,task:retry,publishArtifact:saveRetry,resultId:retryId,resultPath:join(context.outputsDir,'pending-'+retryId+'.json')});
    await assert.rejects(publish({kind:'notes',title:'平方函数'}));
    assert.deepEqual(retry.describe().items,[]);
    await assert.rejects(publish({kind:'quiz',title:'多项式求导'}));
    assert.deepEqual(retry.describe().items,[]);
  } finally { retry.finish('stopped');saveRetry.dispose(); }
});
