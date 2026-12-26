import { useEffect,useRef,useState } from 'react';
import { CheckCircle, Circle, ListChecks, X } from 'lucide-react';
import type { Artifact, StudyTask } from '../lib/types';
import { listTasks } from '../lib/storage';

const labels:Record<string,string>={done:'已完成',stopped:'已停止',interrupted:'已中断',running:'制作中',limit:'已到处理上限',timeout:'已超时',error:'未完成'};
interface Props {
  bookId:string;busy:boolean;artifacts:Artifact[];
  onResume:(task:StudyTask)=>void;
  onOpen:(item:Artifact)=>void;
}
export default function StudyTasks({bookId,busy,artifacts,onResume,onOpen}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,setOpen]=useState(false);
  const [tasks,setTasks]=useState<StudyTask[]>();
  const [error,setError]=useState('');
  useEffect(()=>{
    if(!open)return;
    const controller=new AbortController();
    let next:number;
    async function refresh() {
      try {
        const items=await listTasks(bookId,controller.signal);
        if(controller.signal.aborted)return;
        setTasks(items);
        if(items.some(item=>item.status==='running')) next=window.setTimeout(refresh,1400);
      } catch(e) {if(!controller.signal.aborted)setError((e as Error).message);}
    }
    setError('');void refresh();
    return ()=>{controller.abort();clearTimeout(next);};
  },[bookId,open,busy]);
  return <>
    <button className="study-link" onClick={()=>{setTasks(undefined);setOpen(true);dialog.current?.showModal();}}><ListChecks size={15}/>任务记录</button>
    <dialog className="study-dialog" aria-label="任务记录" ref={dialog} onClose={()=>setOpen(false)}>
      <div className="study-row"><h2>任务记录</h2><button className="icon-button" aria-label="关闭任务记录" onClick={()=>dialog.current?.close()}><X size={16}/></button></div>
      <p>继续时沿用原来的要求、阅读范围和所选资料，使用当前模型。已登记的清单项会保留。</p>
      {error?<p role="alert">{error}</p>:!tasks?<p>正在读取…</p>:!tasks.length?<p>这里会显示使用课程工具制作的任务。</p>:null}
      {tasks?.map(task=><article className="study-task" key={task.id}>
        <div className="study-row"><strong>{labels[task.status]??'待检查'}</strong>
          <small>{new Date(task.updated).toLocaleString('zh-CN')}</small>
          {task.scope!=='none' && <small>{task.scope==='book'?'全书':task.pageRange?`第 ${task.pageRange.start}–${task.pageRange.end} 页`:`第 ${task.page} 页`}</small>}
          {task.references>0 && <small>{task.references} 份辅助资料</small>}
        </div>
        <p>{task.prompt}</p>
        {task.items.map(item=>{
          const saved=artifacts.find(a=>a.id===item.id);
          return <button className="study-task-item" key={item.id} disabled={!saved} onClick={()=>{if(saved){dialog.current?.close();onOpen(saved);}}}>
            {item.done?<CheckCircle size={14}/>:<Circle size={14}/>}
            {item.done?'已保存':'待制作'} · {saved?.title??item.title}
          </button>;
        })}
        {!['done','running'].includes(task.status) && <>
          {!task.planned && <p>本次没有完整清单。继续时助手会参考原要求和已有资料。</p>}
          <button className="study-action" disabled={busy} onClick={()=>{dialog.current?.close();onResume(task);}}>继续未完成项</button>
        </>}
      </article>)}
    </dialog>
  </>;
}
