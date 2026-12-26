import { useEffect,useRef,useState } from 'react';
import { Calculator, X } from 'lucide-react';
import type { CheckResult } from '../lib/types';
import { checkMath } from '../lib/storage';
import Markdown from './Markdown';

const modes={identity:'多项式等价',derivative:'多项式求导',value:'代入计算','linear-svm':'线性支持向量机',quadratic:'凸二次规划'};
type Mode=keyof typeof modes;
const examples={
  identity:{expression:'(x+y)^2',answer:'x^2+2xy+y^2'},
  derivative:{expression:'x^2/2',variable:'x',answer:'x'},
  value:{expression:'x^2/2',at:'{"x":"1/3"}',answer:'1/18'},
  'linear-svm':{points:'[[3,3],[2,2],[1,1]]',labels:'[1,1,-1]',weights:'[1,1]',bias:'-3',multipliers:'[0,1,1]'},
  quadratic:{Q:'[[2]]',c:'[0]',A:'[[-1]]',b:'[-1]',solution:'[1]',multipliers:'[2]'},
};
const names:Record<string,string>={expression:'原式',answer:'待核验的结果',variable:'求导变量',at:'变量取值',
  points:'样本矩阵，每行一个点',labels:'类别标签',weights:'法向量 w',bias:'常数项 b',multipliers:'乘子向量',
  Q:'二次项矩阵 Q',c:'线性项 c',A:'约束矩阵 A',b:'右端向量 b',solution:'候选解'};
const labels={verified:'给定条件下成立',contradicted:'与给定条件不符',unverified:'待核对'};

export function CheckFeedback({result}:{result:CheckResult}) {
  const {evidence:e}=result;
  return <div role="status" className={'math-verdict '+result.status}>
    <strong>{labels[result.status]}</strong>
    <p>{result.summary}</p>
    {e?.point && Object.keys(e.point).length>0 && <p>取 {Object.entries(e.point).map(([key,value])=>key+' = '+value).join('，')}</p>}
    {e?.actual && <p>计算值 {e.actual}，提交值 {e.claimed}</p>}
    {e?.solution && <p>{e.svm?`w = [${e.solution.slice(0,-1).join(', ')}]，b = ${e.solution.at(-1)}`:`x = [${e.solution.join(', ')}]`}</p>}
    {e?.multipliers && <p>乘子 = [{e.multipliers.join(', ')}]</p>}
    {e?.objective && <p>目标值 {e.objective}，取等号的约束编号 {e.active?.join('、')||'无'}</p>}
    {e?.marginSquared && <p>几何间隔的平方 {e.marginSquared}</p>}
    {e?.residual && <p>检验值 {e.residual}</p>}
  </div>;
}

export default function MathCheck() {
  const dialog=useRef<HTMLDialogElement>(null);
  const [mode,setMode]=useState<Mode>('identity');
  const [values,setValues]=useState<Record<string,string>>({});
  const [result,setResult]=useState<CheckResult>();
  const [error,setError]=useState('');
  const [working,setWorking]=useState(false);
  const request=useRef<AbortController|null>(null);
  const symbolic=['identity','derivative','value'].includes(mode);
  function update(next:Record<string,string>) {setResult(undefined);setError('');setValues(next);}
  useEffect(()=>()=>request.current?.abort(),[]);
  async function verify(solve=false) {
    const controller=new AbortController();
    request.current=controller;
    setWorking(true);setError('');setResult(undefined);
    try {
      const input:Record<string,unknown>={kind:mode,solve};
      for (const key of Object.keys(examples[mode])) {
        if(solve && ['weights','bias','solution','multipliers'].includes(key)) continue;
        const raw=values[key]?.trim();
        if (!raw) throw new Error('请填写'+names[key]+'。');
        if (['expression','answer','variable','bias'].includes(key)) input[key]=raw;
        else {
          try {input[key]=JSON.parse(raw);}
          catch {throw new Error(names[key]+'的格式不正确，请参照输入框中的示例。');}
        }
      }
      const checked=await checkMath(input,controller.signal);
      if(!controller.signal.aborted)setResult(checked);
    } catch(e) {if(!controller.signal.aborted)setError((e as Error).message);}
    finally {if(request.current===controller)setWorking(false);}
  }
  return <>
    <button className="study-link" onClick={()=>dialog.current?.showModal()}><Calculator size={15}/>数学核验</button>
    <dialog ref={dialog} className="study-dialog" aria-label="数学核验" onClose={()=>request.current?.abort()}>
      <div className="study-row"><h2>数学核验</h2><button className="icon-button" aria-label="关闭数学核验" onClick={()=>dialog.current?.close()}><X size={18}/></button></div>
      <fieldset disabled={working}>
        <div className="study-row">
          <select aria-label="核验类型" value={mode} onChange={e=>{setMode(e.target.value as Mode);update({});}}>
            {Object.entries(modes).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          </select>
          <button className="study-link" onClick={()=>update({...examples[mode]})}>载入示例</button>
        </div>
        {symbolic?<p>支持有理系数多项式。使用单个字母表示变量，分数可写为 LaTeX 或 1/2。</p>
          :<><Markdown>{mode==='quadratic'?'核对 $\\min_x\\, x^T Q x/2+c^T x$，约束 $Ax\\le b$。':'核对 $y_i(w^T x_i+b)\\ge 1$ 的最大间隔解。样本顺序需要与标签、乘子一致。'}</Markdown>
            <p>矩阵和向量使用 JSON 数组，分数写成 "1/2"。独立求解只使用问题数据，无需填写候选解和乘子。</p></>}
        {Object.entries(examples[mode]).map(([key,example])=><label key={key}>{names[key]}
          <input autoComplete="off" value={values[key]??''} placeholder={String(example)} onChange={e=>update({...values,[key]:e.target.value})}/>
        </label>)}
        <div className="study-row">
          <button className="study-action" onClick={()=>void verify()}>{working?'正在核验…':'本机核验'}</button>
          {!symbolic && <button className="study-action" onClick={()=>void verify(true)}>独立求解</button>}
          <button className="study-link" onClick={()=>update({})}>清空</button>
        </div>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {result && <CheckFeedback result={result}/>}
      <p>仅检查所填的算式或候选解。请核对输入与原题是否一致。</p>
    </dialog>
  </>;
}
