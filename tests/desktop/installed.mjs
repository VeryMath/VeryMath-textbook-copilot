import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import semver from 'semver';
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

if (process.platform === 'darwin') {
  const plist = join(root, '../../Info.plist');
  const property = name => execFileSync('plutil', ['-extract', name, 'raw', plist], { encoding: 'utf8' }).trim();
  assert.equal(property('CFBundleShortVersionString'), manifest.version);
  const minimum = property('LSMinimumSystemVersion');
  assert.equal(minimum, manifest.build.mac.minimumSystemVersion);
  const native = join(root, 'node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64');
  for (const file of [
    process.execPath,
    join(root, '../../Frameworks/Electron Framework.framework/Electron Framework'),
    join(native, 'onnxruntime_binding.node'),
    join(native, 'libonnxruntime.1.dylib'),
  ]) {
    const info = execFileSync('otool', ['-arch', 'arm64', '-l', file], { encoding: 'utf8' });
    const required = info.match(/^\s*minos\s+([\d.]+)$/m)?.[1];
    assert.ok(required, file);
    assert.ok(semver.gte(semver.coerce(minimum), semver.coerce(required)),
      `${file} requires macOS ${required}, package declares ${minimum}`);
  }
}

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
