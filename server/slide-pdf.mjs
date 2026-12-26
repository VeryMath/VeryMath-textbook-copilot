import { randomUUID } from 'node:crypto';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const canPrintSlides = process.env.VERY_MATH_SLIDE_PRINT === '1' && Boolean(process.send);

export async function printSlidePdf(deck, parentSignal) {
  if (!canPrintSlides || !process.connected) throw new Error('桌面课件排版服务不可用。');
  const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(65000)]);
  signal.throwIfAborted();
  const id = randomUUID();
  const pdf = await new Promise((accept, reject) => {
    function dispose() {
      signal.removeEventListener('abort', abort);
      process.off('message', receive);
      process.off('disconnect', disconnect);
    }
    function abort() {
      dispose();
      if (process.connected) process.send({type:'cancel-print',id});
      reject(signal.reason);
    }
    function disconnect() {
      dispose();
      reject(new Error('课件排版服务已断开。'));
    }
    function receive(message) {
      if (message?.type !== 'print-result' || message.id !== id) return;
      dispose();
      if (message.error || !message.pdf) return reject(new Error(message.error || '排版未返回 PDF。'));
      accept(Buffer.from(message.pdf,'base64'));
    }
    signal.addEventListener('abort',abort,{once:true});
    process.on('message',receive);
    process.once('disconnect',disconnect);
    process.send({type:'print-deck',id,deck}, error => { if (error) { dispose(); reject(error); } });
  });
  const task = getDocument({data:new Uint8Array(pdf), isEvalSupported:false, verbosity:0, stopAtErrors:true});
  try {
    const document = await task.promise;
    if (document.numPages !== deck.slides.length) throw new Error('课件页数与输入不符，请缩短过长的页面。');
    for (let i = 1; i <= document.numPages; i++) {
      signal.throwIfAborted();
      const page = await document.getPage(i);
      const text = await page.getTextContent();
      if (!text.items.some(entry => entry.str?.trim())) throw new Error(`课件第 ${i} 页缺少文字，请检查排版。`);
      page.cleanup();
    }
  } finally { await task.destroy(); }
  return pdf;
}
