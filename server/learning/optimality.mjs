import Fraction from 'fraction.js';

const zero=new Fraction(0);
const sum=values=>values.reduce((s,v)=>s.add(v),zero);
const dot=(a,b)=>sum(a.map((v,i)=>v.mul(b[i])));
const failed=(summary,v)=>({status:'contradicted',summary,evidence:{residual:v.toFraction()}});

// 对称消元逐步检查 Schur 补。半正定矩阵的零对角元所在行必须为零。
function positiveSemidefinite(Q) {
  const a=Q.map(row=>row.slice());
  for(let k=0;k<a.length;k++){
    const pivot=a[k][k];
    if(pivot.compare(0)<0)return false;
    if(pivot.equals(0)){
      if(a[k].slice(k).some(v=>!v.equals(0)))return false;
      continue;
    }
    for(let i=k+1;i<a.length;i++) for(let j=k+1;j<a.length;j++) {
      a[i][j]=a[i][j].sub(a[i][k].mul(a[k][j]).div(pivot));
    }
  }
  return true;
}

export async function checkOptimality(input,{rational,requireCondition}) {
  function vector(values,n) {
    requireCondition(Array.isArray(values)&&values.length===n,'向量长度与题目维度不一致。');
    return values.map(v=>{
      requireCondition(typeof v==='string'||typeof v==='number','矩阵与向量只接受有理数。');
      return rational(v);
    });
  }
  function matrix(values,m,n) {
    requireCondition(Array.isArray(values)&&values.length===m,'矩阵行数与题目维度不一致。');
    return values.map(row=>vector(row,n));
  }
  const svm=input.kind==='linear-svm';
  const m=svm?input.points?.length:input.A?.length;
  const n=svm?input.points?.[0]?.length:input.Q?.length;
  requireCondition(Number.isInteger(m)&&m>=0&&m<=100 && Number.isInteger(n)&&n>0&&n<=16,'支持 1 至 16 个变量及至多 100 个约束。');
  let Q,c,A,b;
  if(svm){
    const labels=vector(input.labels,m);
    requireCondition(labels.every(v=>v.abs().equals(1)) && labels.some(v=>v.equals(1)) && labels.some(v=>v.equals(-1)),
      '分类标签应同时包含 1 和 -1。');
    const samples=matrix(input.points,m,n);
    Q=Array.from({length:n+1},(_,i)=>Array.from({length:n+1},(_,j)=>new Fraction(i===j&&i<n?1:0)));
    A=samples.map((row,i)=>[...row,new Fraction(1)].map(v=>v.mul(labels[i]).neg()));
    b=labels.map(()=>new Fraction(-1));
    c=Array(n+1).fill(zero);
  }else{
    Q=matrix(input.Q,n,n);
    c=vector(input.c,n);
    A=matrix(input.A,m,n);
    b=vector(input.b,m);
    requireCondition(Q.every((row,i)=>row.every((v,j)=>v.equals(Q[j][i]))),'请提供对称矩阵 Q。');
    requireCondition(positiveSemidefinite(Q),'Q 不能确认为半正定矩阵，不据此判断全局最优性。');
  }
  if(input.solve===true) {
    const {solveQuadratic}=await import('./solve-qp.mjs');
    const candidate=await solveQuadratic({Q,c,A,b},requireCondition);
    const result=certify({Q,c,A,b,svm,...candidate});
    if(result.status!=='verified') return {status:'unverified',summary:'数值解未能通过精确 KKT 核验。请检查数据或手动提供精确候选解和乘子。'};
    result.evidence.solution=candidate.solution.map(v=>v.toFraction());
    result.evidence.multipliers=candidate.multipliers.map(v=>v.toFraction());
    result.evidence.svm=svm;
    return result;
  }
  const solution=svm?[...vector(input.weights,n),rational(input.bias)]:vector(input.solution,n);
  return certify({Q,c,A,b,svm,solution,multipliers:vector(input.multipliers,m)});
}

function certify({Q,c,A,b,svm,solution,multipliers}) {
  const active=[];
  const m=A.length;
  for(let i=0;i<m;i++) {
    const slack=b[i].sub(dot(A[i],solution));
    if(slack.compare(0)<0) return failed(`第 ${i+1} 个${svm?'样本不满足分类间隔约束':'不等式约束未满足'}。`,slack);
    if(slack.equals(0)) active.push(i+1);
    if(multipliers[i].compare(0)<0) return failed(`第 ${i+1} 个乘子为负。`,multipliers[i]);
    const complement=slack.mul(multipliers[i]);
    if(!complement.equals(0))return failed(`第 ${i+1} 个约束不满足互补松弛。`,complement);
  }
  const linear=Q.map(row=>dot(row,solution));
  for(let j=0;j<solution.length;j++) {
    const residual=linear[j].add(c[j]).add(sum(A.map((row,i)=>row[j].mul(multipliers[i]))));
    if(!residual.equals(0))return failed(`第 ${j+1} 个变量的驻点条件未满足。`,residual);
  }
  const objective=dot(solution,linear).div(2).add(dot(c,solution));
  return {status:'verified',summary:'原始可行性、乘子非负性、驻点条件与互补松弛均通过。给定凸问题的候选解全局最优。',
    evidence:{objective:objective.toFraction(),active,...(svm?{marginSquared:objective.mul(2).inverse().toFraction()}: {})}};
}
