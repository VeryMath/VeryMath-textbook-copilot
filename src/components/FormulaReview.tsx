import { useEffect,useMemo,useRef,useState, type RefObject } from 'react';
import { Check, Scan, X } from 'lucide-react';
import katex from 'katex';
import { confirmFormula, formulaImageUrl, listFormulas, readFormula, type FormulaRecord, type FormulaRegion } from '../lib/storage';
import './study.css';

type Props = {bookId:string;page:number;pages:RefObject<HTMLDivElement|null>;close:()=>void;quote:(text:string)=>void};
export default function FormulaReview({bookId,page,pages,close,quote}:Props) {
  const [items,setItems]=useState<FormulaRecord[]>([]);
  const [selected,setSelected]=useState<FormulaRecord>();
  const [source,setSource]=useState('');
  const [picking,setPicking]=useState(false);
  const [drag,setDrag]=useState<FormulaRegion>();
  const [busy,setBusy]=useState('');
  const [notice,setNotice]=useState('');
  const request=useRef<AbortController|null>(null);
  const math = useMemo(()=>{
    if(!source.trim() || source.length>4000) return '';
    try { return katex.renderToString(source,{trust:false,displayMode:true,throwOnError:true,maxExpand:400,maxSize:24}); }
    catch {return '';}
  },[source]);

  function select(item:FormulaRecord) {
    setSelected(item);setSource(item.latex ?? item.draft);setNotice('');
  }
  useEffect(()=>{
    const abort=new AbortController();
    void listFormulas(bookId,page,abort.signal).then(records=>{
      if(abort.signal.aborted)return;
      setItems(records);
      if(records.length)select(records[0]);
    },error=>{if(!abort.signal.aborted)setNotice(error.message);});
    return ()=>{abort.abort();request.current?.abort();};
  },[bookId,page]);

  useEffect(()=>{
    if(!picking || !pages.current) return;
    const container=pages.current;
    let origin:{x:number;y:number;id:number;bounds:DOMRect}|undefined;
    function down(event:PointerEvent) {
      const sheet=(event.target as HTMLElement).closest<HTMLElement>('.page[data-page-number]');
      if(!sheet || Number(sheet.dataset.pageNumber)!==page || event.button!==0) return;
      event.preventDefault();event.stopPropagation();
      const bounds=sheet.getBoundingClientRect();
      container.setPointerCapture(event.pointerId);
      origin={x:event.clientX,y:event.clientY,id:event.pointerId,bounds};
    }
    function box(event:PointerEvent) {
      if(!origin || event.pointerId!==origin.id) return;
      const b=origin.bounds;
      const x=Math.min(b.right,Math.max(b.left,event.clientX)), y=Math.min(b.bottom,Math.max(b.top,event.clientY));
      return {x:Math.min(x,origin.x),y:Math.min(y,origin.y),width:Math.abs(origin.x-x),height:Math.abs(origin.y-y)};
    }
    function move(event:PointerEvent) { if(origin) setDrag(box(event)); }
    function cancel() {
      if(origin && container.hasPointerCapture(origin.id)) container.releasePointerCapture(origin.id);
      origin=undefined;setDrag(undefined);setPicking(false);
    }
    function up(event:PointerEvent) {
      const frame=box(event);
      if(!frame || !origin) return;
      event.preventDefault();event.stopPropagation();
      const b=origin.bounds;
      cancel();
      if(frame.width<8||frame.height<5){setNotice('选区太小，请完整框选一个公式。');return;}
      const region={x:(frame.x-b.x)/b.width,y:(frame.y-b.y)/b.height,width:frame.width/b.width,height:frame.height/b.height};
      const abort=new AbortController();
      request.current=abort;
      setBusy('正在本机识别公式…');setNotice('');
      void readFormula(bookId,page,region,abort.signal).then(item=>{
        if(abort.signal.aborted)return;
        setItems(all=>[item,...all]);select(item);
      },error=>{if(!abort.signal.aborted)setNotice(error.message);}).finally(()=>{if(!abort.signal.aborted)setBusy('');});
    }
    function escape(event:KeyboardEvent) {if(event.key==='Escape')cancel();}
    container.classList.add('formula-selecting');
    container.addEventListener('pointerdown',down,true);
    container.addEventListener('pointermove',move,true);
    container.addEventListener('pointerup',up,true);
    container.addEventListener('pointercancel',cancel);
    window.addEventListener('keydown',escape);
    return ()=>{
      container.classList.remove('formula-selecting');
      if(origin && container.hasPointerCapture(origin.id)) container.releasePointerCapture(origin.id);
      container.removeEventListener('pointerdown',down,true);
      container.removeEventListener('pointermove',move,true);
      container.removeEventListener('pointerup',up,true);
      container.removeEventListener('pointercancel',cancel);
      window.removeEventListener('keydown',escape);
    };
  },[picking,pages,bookId,page]);

  async function save(latex:string|null) {
    if(!selected) return;
    setBusy('正在保存…');setNotice('');
    try {
      const saved=await confirmFormula(bookId,selected,latex);
      setItems(all=>all.map(item=>item.id===saved.id?saved:item));
      select(saved);
      setNotice(latex?'已确认。本页问答会优先使用这条公式。':'已撤回确认，保留识别原文。');
    } catch(error) {setNotice((error as Error).message);}
    finally {setBusy('');}
  }
  return <aside className="formula-review" aria-label="公式校对">
    {drag && <div className="formula-marquee" style={{left:drag.x,top:drag.y,width:drag.width,height:drag.height}}/>}
    <div className="study-row">
      <strong>公式校对 · 第 {page} 页</strong>
      <button className="study-link" disabled={!!busy} onClick={()=>{setPicking(!picking);setDrag(undefined);setNotice('');}}>
        <Scan size={14}/>{picking?'取消框选':'框选公式'}</button>
      <button className="icon-button" aria-label="关闭公式校对" onClick={close}><X size={16}/></button>
    </div>
    {picking && <p>在当前页拖动框选一个完整公式，避开编号和正文。</p>}
    {!picking && !selected && !busy && <p>框选后在本机生成 LaTeX，确认后才用于本页问答。</p>}
    {(busy||notice) && <p role="status">{busy||notice}</p>}
    {!picking && selected && <>
      <select aria-label="本页公式" disabled={!!busy} value={selected.id} onChange={e=>select(items.find(s=>s.id===e.target.value)!)}>
        {items.map(item=><option key={item.id} value={item.id}>{item.latex?'已确认':'待校对'} · {(item.latex??item.draft).slice(0,65)}</option>)}
      </select>
      <img alt="教材中的原公式" src={selected.preview?'data:image/png;base64,'+selected.preview:formulaImageUrl(bookId,selected.id)}/>
      {!selected.complete && <p role="alert">识别结果不完整，请补全后再确认。</p>}
      <textarea aria-label="公式 LaTeX" value={source} disabled={!!busy} maxLength={4000} onChange={e=>{setSource(e.target.value);setNotice('');}}/>
      {math?<div className="formula-math" dangerouslySetInnerHTML={{__html:math}}/>:<p role="alert">暂时无法排版，请检查公式。</p>}
      <div className="study-row">
        <button className="study-action" disabled={!math||!!busy||source.trim()===selected.latex} onClick={()=>void save(source.trim())}><Check size={14}/>确认公式</button>
        <button className="study-link" disabled={!!busy||!selected.latex||source.trim()!==selected.latex} onClick={()=>quote('$'+selected.latex+'$')}>引用到提问</button>
        {selected.latex && <button className="study-link" disabled={!!busy} onClick={()=>void save(null)}>撤回确认</button>}
      </div>
    </>}
  </aside>;
}
