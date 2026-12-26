import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import './print.css';

type Deck = { title: string; templateId: string; slides: { title: string; content: string }[] };
declare global {
  interface Window { layoutDeck: (deck: Deck) => Promise<number> }
}

// 独立的打印页仅接收文字、表格和公式，禁止加载来自教材或模型的外部资源。
const root = createRoot(document.getElementById('slides')!);
window.layoutDeck = async ({ title, templateId, slides }) => {
  document.title = title;
  document.body.className = templateId;
  flushSync(() => root.render(slides.map((slide, i) => <section key={i}>
    <h1>{slide.title}</h1>
    <article>
      <ReactMarkdown skipHtml remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[[rehypeKatex,{trust:false, maxExpand:500, maxSize:20}]]}
        components={{a:({children})=><span>{children}</span>,img:()=> <span className="missing-image" />}}>
        {slide.content}
      </ReactMarkdown>
    </article>
    <footer><span>{title}</span><b>{i+1} / {slides.length}</b></footer>
  </section>)));
  await document.fonts.ready;
  const sections = document.querySelectorAll('section');
  for (const [i, section] of sections.entries()) {
    if (section.querySelector('.katex-error')) throw new Error(`第 ${i+1} 页公式有误，请检查 LaTeX。`);
    if (section.querySelector('.missing-image')) throw new Error(`第 ${i+1} 页含外部图片，请改用文字说明或公式。`);
    const title = section.querySelector('h1')!;
    const body = section.querySelector('article')!;
    if (!body.textContent?.trim()) throw new Error(`第 ${i+1} 页没有可打印的正文。`);
    for (let size = 32; size >= 21; size--) {
      body.style.fontSize = size+'px';
      if (body.scrollHeight <= body.clientHeight + 1 && body.scrollWidth <= body.clientWidth + 1) break;
    }
    if (title.scrollHeight > title.clientHeight + 1 || title.scrollWidth > title.clientWidth + 1
        || body.scrollHeight > body.clientHeight + 1 || body.scrollWidth > body.clientWidth + 1) {
      throw new Error(`课件第 ${i+1} 页内容超出页面，请精简内容或增加一页。`);
    }
  }
  return sections.length;
};
