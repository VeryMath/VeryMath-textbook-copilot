import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import bundle from '../../scripts/check-bundle.cjs';

// 只用已安装的 Electron 和它自带的模块执行计算。
assert.ok(process.versions.electron, '请设置 ELECTRON_RUN_AS_NODE=1 并使用 VeryMath 运行。');
assert.equal(process.arch, { darwin: 'arm64', win32: 'x64' }[process.platform]);
const root = join(dirname(process.execPath), process.platform === 'darwin' ? '../Resources/app' : 'resources/app');
const manifest = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
const installed = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
assert.equal(installed.version, manifest.version);
assert.equal(installed.name, manifest.name);
await bundle.verifyBundle(root);

const learning = file => import(pathToFileURL(join(root, 'server/learning', file)));
const { localInference, stopLearningWorkers } = await learning('worker.mjs');
try {
  const [cn, en, other] = await localInference('embed', [
    '支持向量机', 'support vector machines', 'principal component analysis',
  ]);
  const similarity = x => cn.reduce((sum, v, i) => sum + v * x[i], 0);
  assert.ok(similarity(en) > similarity(other));
  const result = await localInference('math', {
    kind: 'quadratic', solve: true, Q: [[2, 1], [1, 2]], c: [-3, -3], A: [[1, 1]], b: [1],
  });
  assert.equal(result.status, 'verified');
  assert.deepEqual(result.evidence.solution, ['1/2', '1/2']);
} finally {
  stopLearningWorkers();
}

const { createFormulaReader } = await learning('formula-model.mjs');
const reader = await createFormulaReader();
await reader.close();
console.log('VeryMath', installed.version, process.platform, process.arch, '跨语言检索、二次规划求解及公式模型加载通过。');
