import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Search, X } from 'lucide-react';
import type { Passage } from '../lib/types';
import { searchBook, bookSearchStatus, type IndexState } from '../lib/storage';
import './study.css';

interface Props {
  bookId:string;
  onLocate:(item:Passage,quote:boolean)=>void;
}
export default function BookSearch({bookId,onLocate}:Props) {
  const [value,setValue]=useState('');
  const [hits,setHits]=useState<Passage[]>();
  const [busy,setBusy]=useState(false);
  const [partial,setPartial]=useState(false);
  const [error,setError]=useState('');
  const [progress,setProgress]=useState<IndexState>();
  const active=useRef<AbortController | null>(null);
  useEffect(()=>{
    let timer:number;
    const abort=new AbortController();
    async function check() {
      try {
        const status=await bookSearchStatus(bookId,abort.signal);
        if(abort.signal.aborted) return;
        setProgress(status);
        if(status.phase==='indexing'||status.phase==='idle') timer=window.setTimeout(check,1800);
      } catch(e) { if(!abort.signal.aborted) setError((e as Error).message); }
    }
    void check();
    return ()=>{window.clearTimeout(timer);abort.abort();active.current?.abort();};
  },[bookId]);
  async function run() {
    if(!value.trim()) return;
    active.current?.abort();
    const abort=new AbortController();
    active.current=abort;
    setBusy(true);setError('');setHits(undefined);setPartial(false);
    try {
      const result=await searchBook(bookId,value.trim(),abort.signal);
      if(!abort.signal.aborted) { setHits(result.hits);setProgress(result.progress);setPartial(result.progress.phase==='indexing'); }
    } catch(e) { if(!abort.signal.aborted) setError((e as Error).message); }
    finally {if(active.current===abort) setBusy(false);}
  }
  return <div className="book-search">
    <form onSubmit={e=>{e.preventDefault();void run();}}>
      <input type="search" value={value} placeholder="输入概念或问题" aria-label="检索教材正文" maxLength={1500}
        onChange={e=>{active.current?.abort();setValue(e.target.value);setHits(undefined);}}/>
      <button aria-label="检索全书" disabled={!value.trim() || busy}><Search size={16}/></button>
    </form>
    <p role="status">{busy?'正在检索…':progress?.phase==='indexing'?`已处理 ${progress.page} / ${progress.end} 页，当前结果可能不全`
      :progress?.phase==='ready'?`本机检索 · ${progress.pages} 页已有文字`:'仅在本机查找教材'}</p>
    {(error || progress?.phase==='error') && <p role="alert">{error || progress?.message}</p>}
    {!busy && hits?.length===0 && <p>没有匹配的原文，请换个说法或检查已有文字。</p>}
    {partial && progress?.phase==='ready' && <button className="study-link" onClick={()=>void run()}>索引已完成，重新检索全部页面</button>}
    <div className="passage-list">{hits?.map(item=><article key={item.page}>
      <button onClick={()=>onLocate(item,false)} className="passage-result">
        <strong>第 {item.page} 页 <ArrowUpRight size={13}/></strong>
        <small>{item.match==='semantic'?'语义相关':item.match==='text'?'正文匹配':'标题匹配'}{item.source==='ocr'?' · OCR':''}</small>
        {item.title && <b>{item.title}</b>}<span>{item.text}</span>
      </button>
      <button className="study-link" onClick={()=>onLocate(item,true)}>引用这段文字</button>
    </article>)}</div>
  </div>;
}

export function PassageDetail({passage,onClose,onQuote}:{passage:Passage;onClose:()=>void;onQuote:()=>void}) {
  return <aside className="passage-detail" aria-label="检索原文">
    <div><strong>PDF 第 {passage.page} 页 · 第 {passage.start+1}–{passage.end} 字符{passage.source==='ocr'?' · OCR':''}</strong>
      <button className="icon-button" onClick={onClose} aria-label="关闭原文"><X size={16}/></button></div>
    <p>{passage.text}</p>
    <button className="study-link" onClick={onQuote}>引用这段文字</button>
  </aside>;
}
