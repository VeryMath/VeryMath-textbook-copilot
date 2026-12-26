import { unified } from 'unified';
import parse from 'remark-parse';
import math from 'remark-math';
import { visit } from 'unist-util-visit';
import { localInference } from './worker.mjs';

const parser=unified().use(parse).use(math);
const compact=s=>s.replace(/\s/g,'');
const unavailable=summary=>({status:'unverified',summary});

export async function checkQuestion(question,answer=question.answer,signal) {
  const spec=question.mathCheck;
  if(!spec || !['derivative','identity','value'].includes(spec.kind) || typeof spec.expression!=='string' || !spec.expression.trim()) {
    return unavailable('本题没有可直接核验的算式。请结合题面和解析检查。');
  }
  if(typeof answer!=='string' || !answer.trim()) return unavailable('请先填写一个算式。');
  const written=[];
  visit(parser.parse(question.prompt),['math','inlineMath'],node=>written.push(compact(node.value)));
  if(!written.includes(compact(spec.expression))) return unavailable('核验所用原式与题干公式不一致。');
  if(spec.kind==='derivative'){
    const sentence=question.prompt.replace(/[\s$]/gu,'');
    if(!/求导|导数|differentiat|derivative/i.test(sentence) ||
      /在.+处|处的|阶导|二次求导|多元求导|secondderivative|at[a-z]=/i.test(sentence)) {
      return unavailable('需要核对求导的阶数、变量或取值。');
    }
    const declared=sentence.match(/(?:关于|对|相对于|withrespectto)([A-Za-z])(?:求导|的导数|[，。,.]|$)/i)?.[1];
    const names=new Set(spec.expression.replace(/\\[a-zA-Z]+/g,'').match(/[a-zA-Z]/g)??[]);
    if (declared ? declared!==spec.variable : names.size!==1 || !names.has(spec.variable)) {
      return unavailable('求导变量与题干未明确对应。');
    }
  }
  if(spec.kind==='value' && (!spec.at || !Object.entries(spec.at).every(([k,v])=>written.includes(compact(k+'='+v))))) {
    return unavailable('代入条件未在题面中逐项给出。');
  }
  return localInference('math',{kind:spec.kind,expression:spec.expression,variable:spec.variable,at:spec.at,answer},signal);
}

export async function reviewQuiz(questions) {
  for (const [i,question] of questions.entries()) {
    delete question.verification;
    if(!question.mathCheck || !question.answer) continue;
    const result=await checkQuestion(question);
    if(result.status==='contradicted') {
      const evidence=JSON.stringify(result.evidence);
      throw Object.assign(new Error('第 '+(i+1)+' 题的参考答案与原式不符。'+evidence),{status:422});
    }
    question.verification=result;
  }
}
