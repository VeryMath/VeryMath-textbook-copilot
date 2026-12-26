import { ComputeEngine } from '@cortex-js/compute-engine';
import Fraction from 'fraction.js';
import { checkOptimality } from './optimality.mjs';

const engine=new ComputeEngine();
const zero=new Fraction(0);
const one=new Fraction(1);
class OutsideDomain extends Error {}
function requireCondition(ok,message) { if(!ok) throw new OutsideDomain(message); }
const bounded=value=>{
  requireCondition(value.n.toString().length+value.d.toString().length<2048,'精确分数过长。');
  return value;
};

function rational(value) {
  const s=String(value);
  if (/^-?\d{1,48}\/[1-9]\d{0,47}$/.test(s)) return new Fraction(s);
  const decimal=s.match(/^(-?\d{1,48}(?:\.\d{1,48})?)(?:[eE]([+-]?\d{1,2}))?$/);
  requireCondition(decimal && Math.abs(Number(decimal[2]??0))<=32,'请使用有限小数、整数或有理分数。');
  return new Fraction(decimal[1]).mul(new Fraction(10).pow(Number(decimal[2]??0)));
}

// 语法由 Compute Engine 解析。只在明确支持的有理多项式上进行证明。
function polynomial(input, variable) {
  requireCondition(typeof input==='string' && input.trim() && input.length<=800,'表达式应为 1 至 800 个字符的 LaTeX。');
  const text=input.trim().replace(/^\$\$?([\s\S]+?)\$\$?$/,'$1');
  requireCondition(!/(?:sin|cos|tan|cot|sinh|cosh|log|exp|sqrt|ln|abs|lim|arctan|arcsin|arccos)\s*[(\[{]/i.test(text),
    '函数名可能与变量连乘混淆，目前只核验多项式。');
  const parsed=engine.parse(text,{canonical:false});
  requireCondition(parsed.isValid,'请检查表达式的括号和命令。');
  let count=0;
  const constant=value=>({degrees:{},evaluate:()=>[value,zero]});
  function convert(node,depth=0) {
    requireCondition(++count<=160 && depth<=24,'表达式层级或项数过多。');
    if(typeof node==='number'||node?.num!==undefined) return constant(rational(node.num??node));
    if(typeof node==='string') {
      requireCondition(/^[a-zA-Z]$/.test(node),'只支持普通拉丁字母变量。');
      return {degrees:{[node]:1},evaluate:point=>[point[node],node===variable?one:zero]};
    }
    requireCondition(Array.isArray(node),'无法识别本次表达式。');
    const [op,...terms]=node;
    if(op==='Delimiter' && terms.length===1) return convert(terms[0],depth+1);
    if(op==='Negate' && terms.length===1) {
      const child=convert(terms[0],depth+1);
      return {degrees:child.degrees,evaluate:p=>child.evaluate(p).map(n=>n.neg())};
    }
    if(op==='Power') {
      const [base,n]=terms;
      requireCondition(terms.length===2 && Number.isInteger(n)&&n>=1&&n<=16,'只核验 1 至 16 的正整数次幂。');
      const child=convert(base,depth+1);
      const degrees=Object.fromEntries(Object.entries(child.degrees).map(([k,v])=>[k,v*n]));
      requireCondition(Object.values(degrees).every(v=>v<=24),'多项式次数超出核验范围。');
      return {degrees,evaluate:p=>{
        const [v,d]=child.evaluate(p);
        return [bounded(v.pow(n)),bounded(v.pow(n-1).mul(d).mul(n))];
      }};
    }
    if(['Divide','Rational'].includes(op) && terms.length===2) {
      const top=convert(terms[0],depth+1),bottom=convert(terms[1],depth+1);
      requireCondition(!Object.keys(bottom.degrees).length,'分母含变量，需要先核对定义域。');
      const divisor=bottom.evaluate({})[0];
      requireCondition(!divisor.equals(0),'分母不能为零。');
      return {degrees:top.degrees,evaluate:p=>top.evaluate(p).map(v=>bounded(v.div(divisor)))};
    }
    const product=op==='Multiply'||op==='InvisibleOperator';
    requireCondition((product||op==='Add'||op==='Subtract') && terms.length>=2,'目前仅核验多项式及有理数运算。');
    const children=terms.map(item=>convert(item,depth+1));
    if(op==='InvisibleOperator') {
      requireCondition(!terms.some((term,i)=>i && typeof terms[i-1]==='number' && (typeof term==='number'||term?.[0]==='Divide')),
        '带分数和隐含乘法可能混淆，请明确写出运算符。');
    }
    const degrees={};
    for(const child of children) for(const [k,v] of Object.entries(child.degrees)) {
      degrees[k]=product?(degrees[k]??0)+v:Math.max(degrees[k]??0,v);
    }
    return {degrees,evaluate:p=>children.map(c=>c.evaluate(p)).reduce(([x,dx],[y,dy])=>{
      if(product) return [bounded(x.mul(y)),bounded(dx.mul(y).add(x.mul(dy)))];
      if(op==='Subtract') return [bounded(x.sub(y)),bounded(dx.sub(dy))];
      return [bounded(x.add(y)),bounded(dx.add(dy))];
    })};
  }
  return convert(parsed.json);
}

function compare(input) {
  const derivative=input.kind==='derivative',substitute=input.kind==='value';
  requireCondition(!derivative || /^[a-zA-Z]$/.test(input.variable??''),'请选择一个拉丁字母作为求导变量。');
  const left=polynomial(input.expression,derivative?input.variable:undefined);
  const right=polynomial(input.answer);
  const variables=[...new Set([...Object.keys(left.degrees),...Object.keys(right.degrees)])].sort();
  const point={};
  let checked=0;
  if(substitute) {
    requireCondition(input.at && typeof input.at==='object' && !Array.isArray(input.at),'请填写变量的取值。');
    requireCondition(!Object.keys(right.degrees).length,'代入结果需要填写常数。');
    requireCondition(Object.keys(input.at).sort().join(',')===variables.join(','),'代入值必须和题中变量一一对应。');
    for (const k of variables) point[k]=rational(input.at[k]);
  }
  const degrees=variables.map(k=>Math.max(left.degrees[k]??0,right.degrees[k]??0));
  requireCondition(degrees.every(v=>v<=24) && (substitute || degrees.reduce((a,b)=>a*(b+1),1)<=2048),'需要核验的多项式次数或网格过大。');
  function evaluate() {
    const a=left.evaluate(point)[derivative?1:0],b=right.evaluate(point)[0];
    checked++;
    const evidence={point:Object.fromEntries(Object.entries(point).map(([k,v])=>[k,v.toFraction()])),
      actual:a.toFraction(),claimed:b.toFraction()};
    if(!a.equals(b))return {status:'contradicted',summary:'精确计算得到的值与提交结果不同。',evidence};
    if (substitute || !variables.length) return {status:'verified',summary:'代入后两边的精确值相同。',evidence};
  }
  // 对次数上界为 d 的变量分别取 d+1 个不同整数，逐变量使用多项式恒等定理。
  function visit(i) {
    if(substitute || i===variables.length) return evaluate();
    for(let x=0;x<=degrees[i];x++){
      point[variables[i]]=new Fraction(x);
      const result=visit(i+1);
      if(result)return result;
    }
  }
  return visit(0) ?? {status:'verified',summary:`已用有理数精确核对 ${checked} 个点，按各变量的次数上界可确定多项式恒等。`,
    evidence:{degrees:Object.fromEntries(variables.map((k,i)=>[k,degrees[i]])),checked}};
}

export async function checkMath(input) {
  try {
    if(['linear-svm','quadratic'].includes(input?.kind)) return await checkOptimality(input,{rational,requireCondition});
    requireCondition(['identity','derivative','value'].includes(input?.kind),'未选择可核验的问题类型。');
    return compare(input);
  } catch(error) {
    if(error instanceof OutsideDomain) return {status:'unverified',summary:error.message};
    throw error;
  }
}
