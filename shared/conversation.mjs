// 只有完整的问答进入下一轮，避免把已取消的制作要求重新发给模型。
export function historyForRequest(messages, referenceIds = []) {
  const chosen = new Set(referenceIds);
  const result = [];
  let remaining = 12000;
  for (let i = messages.length - 1; i > 0 && result.length < 12; i--) {
    const answer = messages[i], question = messages[i - 1];
    if (answer.role !== 'assistant' || question.role !== 'user') continue;
    i--;
    if (answer.status && answer.status !== 'done') continue;
    if (!answer.content.trim() || question.references?.some(ref => !chosen.has(ref.id))) continue;
    const size = question.content.length + answer.content.length;
    if (size > remaining) break;
    result.unshift({ role: 'user', content: question.content }, { role: 'assistant', content: answer.content });
    remaining -= size;
  }
  return result;
}

const greeting = /^(?:你好呀?|您好|嗨|谢谢你?|多谢|再见|hi|hello|thanks?|thank you)[!！。,.，\s]*$/iu;
const material = /保存|导出|下载|文件|笔记|制作|导图|图谱|课件|幻灯|作业|出题|练习卡|测验|画图|绘图|绘制|生成图|可视化|工具|教材解析|解析教材|\b(?:save|export|generate|create|slides?|quiz|pptx?|draw|mind[ -]?map|diagram|skills?)\b/iu;

export function answerMode(request) {
  if (request.skillId !== 'chat' && request.skillId !== 'explain') return 'agent';
  if (greeting.test(request.prompt.trim())) return 'greeting';
  if (request.referenceIds?.length || request.artifact || material.test(request.prompt)) return 'agent';
  if (['none', 'page', 'selection'].includes(request.scope)) return 'answer';
  if (request.scope === 'range' && request.pageRange.end - request.pageRange.start < 4) return 'answer';
  if (['book','chapter','section','range'].includes(request.scope)
      && request.prompt.length<=1500 && !/总结|概括|梳理|逐页|所有|全部|逐章|汇总|通读|综述|summari[sz]e|overview|every page/i.test(request.prompt)) return 'answer';
  return 'agent';
}
