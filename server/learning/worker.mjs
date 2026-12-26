import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';

const workers=new Map();
const filename=fileURLToPath(new URL('./worker-runtime.mjs',import.meta.url));

// 用独立进程隔离本地模型的 CPU 工作。只传当前请求需要的内容。
function start(kind) {
  const child=fork(filename,[kind],{execArgv:[],serialization:'advanced',
    stdio:['ignore','ignore','inherit','ipc'],env:{
      ELECTRON_RUN_AS_NODE:'1', TMPDIR:tmpdir(), TEMP:tmpdir(), TMP:tmpdir(),
      ...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR}:{}),
    }});
  const pending=new Map();
  let idle;
  function close(reason) {
    clearTimeout(idle);
    if(workers.get(kind)?.child===child) workers.delete(kind);
    for (const item of [...pending.values()]) item.finish(reason);
    if (child.exitCode===null && !child.killed) child.kill();
  }
  child.once('error',close);
  child.once('exit',()=>close(new Error('本机计算进程已结束。')));
  child.on('message',message=>{
    const item=pending.get(message.id);
    if(!item) return;
    item.finish(message.error ? new Error(message.error) : null,message.value);
    if(!pending.size) {
      idle=setTimeout(()=>close(new Error('本机计算进程已释放。')),90000);
      idle.unref();
    }
  });
  function run(data,signal) {
    signal?.throwIfAborted();
    if (pending.size>=16) throw new Error('本机任务较多，请稍后重试。');
    clearTimeout(idle);
    return new Promise((accept,reject)=>{
      const id=randomUUID();
      const timeout=setTimeout(()=>close(new Error('本机计算超时，请缩小范围。')),kind==='math'?12000:90000);
      const abort=()=>{
        if(pending.size===1) close(signal.reason);
        else finish(signal.reason);
      };
      function finish(error,value) {
        clearTimeout(timeout);
        signal?.removeEventListener('abort',abort);
        pending.delete(id);
        if(error) reject(error);
        else accept(value);
      }
      pending.set(id,{finish});
      signal?.addEventListener('abort',abort,{once:true});
      child.send({id,data},error=>{if(error)close(error);});
    });
  }
  const worker={child,run,close};
  workers.set(kind,worker);
  return worker;
}

export function localInference(kind,data,signal) {
  signal?.throwIfAborted();
  if(!['embed','formula','math'].includes(kind)) throw new Error('未知的本机计算任务。');
  return (workers.get(kind) ?? start(kind)).run(data,signal);
}

export function stopLearningWorkers() {
  for(const worker of workers.values()) worker.close(new Error('课程服务正在关闭。'));
}
