const { BrowserWindow } = require('electron');
const { join } = require('node:path');

async function printSlides(deck, signal = AbortSignal.timeout(60000)) {
  signal.throwIfAborted();
  if (!Array.isArray(deck?.slides) || !deck.slides.length || deck.slides.length > 100
      || typeof deck.title !== 'string' || !deck.title.trim() || deck.title.length > 120
      || deck.slides.some(s => typeof s?.title !== 'string' || !s.title.trim() || typeof s.content !== 'string' || !s.content.trim())) {
    throw new Error('课件需要标题以及 1 至 100 页有标题和正文的内容。');
  }
  const data = JSON.stringify({title:deck.title, templateId: ['navy','ivory','banner'].includes(deck.templateId) ? deck.templateId : 'navy',
    slides:deck.slides.map(({title,content})=>({title,content}))});
  if (Buffer.byteLength(data) > 512 * 1024) throw new Error('单份课件过长，请按章保存。');
  const view = new BrowserWindow({show:false, width:1280, height:720, useContentSize:true,
    webPreferences:{partition:'verymath-print', sandbox:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false}});
  const close = () => { if (!view.isDestroyed()) view.destroy(); };
  signal.addEventListener('abort', close, {once:true});
  try {
    const wc = view.webContents;
    wc.setWindowOpenHandler(() => ({action:'deny'}));
    wc.on('will-navigate', event => event.preventDefault());
    await view.loadFile(join(__dirname,'../dist/print.html'));
    const count = await wc.executeJavaScript(`window.layoutDeck(JSON.parse(${JSON.stringify(data)}))`);
    if (count !== deck.slides.length) throw new Error('课件排版页数不一致。');
    signal.throwIfAborted();
    const buffer = await wc.printToPDF({printBackground:true,preferCSSPageSize:true,displayHeaderFooter:false,
      margins:{top:0,bottom:0,left:0,right:0}});
    if (!buffer.length || buffer.length > 32*1024*1024) throw new Error('课件 PDF 为空或超过 32 MiB。');
    return buffer;
  } finally {
    signal.removeEventListener('abort',close);
    close();
  }
}

function attachSlidePrinter(child) {
  const printing = new Map();
  const respond = (id, result) => {
    if (child.connected) child.send({type:'print-result', id, ...result});
  };
  child.on('message', message => {
    if (!message || typeof message.id !== 'string') return;
    const { id } = message;
    if (message.type === 'cancel-print') return printing.get(id)?.abort();
    if (message.type !== 'print-deck' || printing.has(id)) return;
    const cancel = new AbortController();
    printing.set(id, cancel);
    const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(60000)]);
    void printSlides(message.deck, signal)
      .then(pdf => respond(id,{pdf:pdf.toString('base64')}), error => respond(id,{error:error.message}))
      .finally(() => printing.delete(id));
  });
  child.once('disconnect', () => {
    for (const job of printing.values()) job.abort();
  });
}

module.exports = {printSlides,attachSlidePrinter};
