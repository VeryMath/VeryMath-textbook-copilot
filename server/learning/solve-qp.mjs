import loadHighs from 'highs';
import Fraction from 'fraction.js';

let loaded;
function sparse(values,first=0) {
  const out={indices:[],values:[]};
  for(let index=first;index<values.length;index++) {
    if(values[index].equals(0))continue;
    out.indices.push(index);
    out.values.push(values[index].valueOf());
  }
  return out;
}

export async function solveQuadratic({Q,c,A,b},requireCondition) {
  const highs=await (loaded??=loadHighs());
  const model=highs.createModel();
  try {
    model.options.set({output_flag:false,time_limit:5});
    for(let i=0;i<c.length;i++){
      model.addVar(-highs.infinity,highs.infinity);
      model.changeColCost(i,c[i].valueOf());
    }
    for(let i=0;i<A.length;i++) model.addRow(-highs.infinity,b[i].valueOf(),sparse(A[i]));
    const starts=[0],indices=[],values=[];
    for (let j=0;j<Q.length;j++){
      const column=sparse(Q.map(row=>row[j]),j);
      indices.push(...column.indices);
      values.push(...column.values);
      starts.push(indices.length);
    }
    if(values.length)model.passHessian({format:'triangular',dimension:Q.length,starts,indices,values});
    model.run();
    const status=model.getModelStatus();
    requireCondition(status===highs.constants.modelStatus.optimal,
      status===highs.constants.modelStatus.infeasible?'求解器报告约束不可行，未取得可核验的解。':'求解器未返回可核验的最优解。');
    const {colValue,rowDual}=model.getSolution();
    // 浮点解只用来构造候选分数，是否通过由原始精确系数的 KKT 条件决定。
    const recover=x=>new Fraction(x).simplify(1e-5);
    return {solution:Array.from(colValue,recover),multipliers:Array.from(rowDual,y=>recover(-y))};
  } finally {model.dispose();}
}
