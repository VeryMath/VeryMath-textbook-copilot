import assert from 'node:assert/strict';
import test from 'node:test';
import {localInference,stopLearningWorkers} from '../server/learning/worker.mjs';

const verify = input => localInference('math',input);
test.after(stopLearningWorkers);

test('按有理数验证多项式等价和导数，能给出反例', async ()=>{
  const fact={kind:'identity',expression:'(x+y)^2',answer:'x^2+2xy+y^2'};
  assert.equal((await verify(fact)).status,'verified');
  const wrong=await verify({...fact,answer:'x^2+y^2'});
  assert.equal(wrong.status,'contradicted');
  assert.notEqual(wrong.evidence.actual,wrong.evidence.claimed);
  assert.equal((await verify({kind:'derivative',expression:'x^2/2',variable:'x',answer:'x'})).status,'verified');
  assert.equal((await verify({kind:'derivative',expression:'x^3 y + y^2',variable:'x',answer:'3x^2y'})).status,'verified');
  assert.equal((await verify({kind:'value',expression:'x^2/2',at:{x:'1/3'},answer:'1/18'})).status,'verified');
  assert.equal((await verify({kind:'identity',expression:'0.1+0.2',answer:'0.3'})).status,'verified');
  assert.equal((await verify({...fact,expression:'x^2',answer:'x^2+0.000000000001'})).status,'contradicted');
});

test('不能用域外等式、零分母或层级过深的表达式获得通过标记',async()=>{
  assert.equal((await verify({kind:'identity',expression:'sin(x)',answer:'s i n x'})).status,'unverified');
  assert.equal((await verify({kind:'identity',expression:'1.0000000000000001',answer:'1'})).status,'contradicted');
  for(const expression of ['x/x','1/0','\\sqrt{x^2}','\\sin(x)','x^{100000}','2\\frac{1}{3}','(x+1)^0','\\frac{1}{']) {
    const check=await verify({kind:'identity',expression,answer:'1'});
    assert.equal(check.status,'unverified',expression);
  }
});

test('参考答案必须绑定题干中的原式，按题中答案独立核验',async()=>{
  const { checkQuestion, reviewQuiz }=await import('../server/learning/quiz-check.mjs');
  const card={prompt:'请对 $x^2/2$ 关于 x 求导。',answer:'$x$',
    mathCheck:{kind:'derivative',variable:'x',expression:'x^2/2'}};
  assert.equal((await checkQuestion(card)).status,'verified');
  assert.equal((await checkQuestion(card,'$2x$')).status,'contradicted');
  assert.equal((await checkQuestion({...card,mathCheck:{...card.mathCheck,expression:'x^3'}})).status,'unverified');
  assert.equal((await checkQuestion({...card,answer:'$0$',mathCheck:{...card.mathCheck,variable:'y'}})).status,'unverified');
  assert.equal((await checkQuestion({...card,prompt:'请计算 $x^2/2$ 在 x=2 处的导数。'})).status,'unverified');
  await assert.rejects(reviewQuiz([{...card,answer:'$2x$'}]),/第 1 题/);
  assert.equal((await checkQuestion({prompt:card.prompt,answer:card.answer})).status,'unverified');
});

test('原练习中三组解均满足最优性条件，改错的边界会被拦截',async()=>{
  const problem={kind:'linear-svm',points:[[3,3],[4,3],[1,1]],labels:[1,1,-1],
    weights:['1/2','1/2'],bias:-2,multipliers:['1/4',0,'1/4']};
  assert.equal((await verify(problem)).status,'verified');
  assert.equal((await verify({...problem,points:[[3,3],[5,4],[1,1]]})).status,'verified');
  const moved={...problem,points:[[3,3],[2,2],[1,1]],weights:[1,1],bias:-3,multipliers:[0,1,1]};
  assert.equal((await verify(moved)).status,'verified');
  const wrong=await verify({...moved,bias:-5});
  assert.equal(wrong.status,'contradicted');
  assert.match(wrong.summary,/第 2/);
});

test('凸二次规划核对原始可行性、乘子、驻点和互补松弛',async()=>{
  const qp={kind:'quadratic',Q:[[2]],c:[0],A:[[-1]],b:[-1],solution:[1],multipliers:[2]};
  assert.equal((await verify(qp)).status,'verified');
  assert.equal((await verify({...qp,Q:[[-2]]})).status,'unverified');
  assert.equal((await verify({...qp,multipliers:[-2]})).status,'contradicted');
  assert.equal((await verify({...qp,multipliers:[0]})).status,'contradicted');
  assert.equal((await verify({...qp,solution:[2],multipliers:[4]})).status,'contradicted');
});

test('只提供原始数据即可独立求解三种样本位置，结果必须通过精确证书检查',async()=>{
  for(const [x,y,b] of [[4,3,'-2'],[5,4,'-2'],[2,2,'-3']]){
    const result=await verify({kind:'linear-svm',solve:true,points:[[3,3],[x,y],[1,1]],labels:[1,1,-1]});
    assert.equal(result.status,'verified');
    assert.deepEqual(result.evidence.solution,b==='-2'?['1/2','1/2',b]:['1','1',b]);
    assert.deepEqual(result.evidence.multipliers,b==='-2'?['1/4','0','1/4']:['0','1','1']);
  }
});

test('独立求解含耦合项的凸二次规划，非凸和不可行问题不得通过',async()=>{
  const problem={kind:'quadratic',solve:true,Q:[[2,1],[1,2]],c:[-3,-3],A:[[1,1]],b:[1]};
  const result=await verify(problem);
  assert.equal(result.status,'verified');
  assert.deepEqual(result.evidence.solution,['1/2','1/2']);
  assert.equal((await verify({...problem,Q:[[1,2],[2,1]]})).status,'unverified');
  assert.equal((await verify({...problem,A:[[1,1],[-1,-1]],b:[1,-2]})).status,'unverified');
});
