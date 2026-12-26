import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { loadImage } from '@napi-rs/canvas';

test('从 RapidLaTeXOCR 原始测试图片识别圆和双曲线的方程', async t => {
  const { createFormulaReader } = await import('../../server/learning/formula-model.mjs');
  const reader = await createFormulaReader();
  t.after(() => reader.close());
  const cases = [['2.png', 'x^{2}+y^{2}=1'], ['6.png', '\\frac{x^{2}}{a^{2}}-\\frac{y^{2}}{b^{2}}=1']];
  for (const [name, expected] of cases) {
    const picture = await loadImage(await readFile(join(process.env.RAPID_LATEX_EXAMPLES, name)));
    const { latex, complete } = await reader.recognize(picture);
    assert(complete);
    assert.equal(latex.replace(/\s/g,'').replace(/\{(\\frac\{[xy]\^\{2\}\}\{[ab]\^\{2\}\})\}/g,'$1'), expected);
  }
});

test('中英文同义概念在本机向量检索中排在无关标题之前', async t => {
  const { createEmbedder } = await import('../../server/learning/embedding-model.mjs');
  const model = await createEmbedder();
  t.after(() => model.close());
  const [a,b,c,d] = await model.embed(['支持向量机','support vector machines','principal component analysis','主成分分析']);
  const dot = (x,y) => x.reduce((v,z,i) => v+z*y[i],0);
  for (const v of [a,b,c,d]) assert(Math.abs(dot(v,v)-1)<1e-5);
  assert(dot(a,b)>dot(a,c));
  assert(dot(c,d)>dot(c,a));
});
