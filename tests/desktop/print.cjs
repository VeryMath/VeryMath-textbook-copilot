const { app } = require('electron');
const { join } = require('node:path');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdirSync, mkdtempSync, readFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const parent = join(process.cwd(),'.local-checks');
mkdirSync(parent,{recursive:true});
app.setPath('userData',mkdtempSync(join(parent,'print-')));
app.dock?.hide();
app.on('window-all-closed', () => {});

async function verify() {
  const { printSlides, attachSlidePrinter } = require('../../desktop/print-slides.cjs');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const slides = [
    { title:'函数的梯度', content:'给定 $f(x)=x^2/2$，它的导数为 $f\'(x)=x$。' },
    { title:'迭代公式', content:'固定步长 $t>0$。\n\n$$x_{k+1}=x_k-t x_k=(1-t)x_k$$' },
    { title:'收敛条件', content:'对任意初始值，收敛到原点当且仅当 $|1-t|<1$，即 $0<t<2$。' },
  ];
  for (const templateId of ['navy','ivory','banner']) {
    const buffer = await printSlides({title:'梯度下降的步长',templateId,slides});
    const task = getDocument({data:new Uint8Array(buffer),verbosity:0,isEvalSupported:false});
    const pdf = await task.promise;
    assert.equal(pdf.numPages,slides.length);
    for (const [i,slide] of slides.entries()) {
      const page = await pdf.getPage(i+1);
      const {items} = await page.getTextContent();
      assert(items.map(item=>item.str).join('').replace(/\s/g,'').includes(slide.title));
      const {width,height} = page.getViewport({scale:1});
      assert(Math.abs(width/height-16/9)<0.01);
    }
    await task.destroy();
    console.log(templateId,buffer.length,'bytes',slides.length,'pages');
  }
  const readme = readFileSync('README.md','utf8');
  await assert.rejects(printSlides({title:'VeryMath',slides:[{title:'使用说明',content:readme}]}),/外部图片/);
  const guide = readFileSync('docs/agent-integration.md','utf8');
  await assert.rejects(printSlides({title:'VeryMath',slides:[{title:'接入说明',content:guide}]}),/超出|过长/);
  if (process.env.TEXTBOOK_PRINT_BOOK) {
    assert.equal(typeof attachSlidePrinter,'function');
    const child = fork(join(__dirname,'print-service.mjs'),[],{execArgv:[],env:{...process.env,
      ELECTRON_RUN_AS_NODE:'1',VERY_MATH_SLIDE_PRINT:'1',COURSE_COPILOT_HOME:join(app.getPath('userData'),'test-course')}});
    attachSlidePrinter(child);
    const exit = once(child,'exit',{signal:AbortSignal.timeout(60000)});
    child.send({type:'test-deck',slides});
    assert.equal((await exit)[0],0);
  }
}

app.whenReady().then(verify).then(()=>{console.log('三种模板与溢出检查通过');app.quit();},error=>{console.error(error);app.exit(1);});
