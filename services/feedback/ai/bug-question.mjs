// Only standalone, read-only requests may bypass report triage.
export function statusRequest({ message, attachments = [] }) {
  if (message?.type !== "text" || attachments.length) return null;
  const text = message.text.replace(/@_user_\d+/g, "").trim();
  const repo = /([\w.-]+\/[\w.-]+)\s*[#＃]\d+/.exec(text)?.[1];
  const number = Number(/[#＃](\d+)/.exec(text)?.[1]) || undefined;
  if (text.length > 260 || !(number || /bug|缺陷|问题|工单|报障|反馈/i.test(text))) return null;
  if (
    /我遇到|发现问题|又崩|卡住了|一直不|无法使用|反馈一个|新报|又出现|再次出现|复现步骤|报错了|帮我修|请修复|新建|指派给|改为|改成|^关闭|重新打开|^补充|实际表现|期望结果/.test(
      text,
    )
  )
    return null;
  if (
    !number &&
    /闪退|被裁切|黑屏|白屏|点不动|打不开|没反应|无响应|不显示|无法打开/.test(text) &&
    !/[?？]|哪些|谁在|几次|进展|处理到哪|优先级/.test(text)
  )
    return null;
  const repeated = /一直|反复|重复|频繁|多次|高频|最多|复发|两次以上/.test(text);
  if (
    !/哪些|哪几|谁在|谁负责|多少|几次|多少次|反馈次数|进度(?!条)|进展|进到哪|处理到哪|处理得|优先级|负责人|状态(?!栏|条)|修好了?[吗没？?]|修完了?[吗没？?]|查一下|查询|列出|看看|清单|一览|汇总|统计|排期|有谁|有人处理|到哪一步|处理人|情况如何|处理情况|怎么样/.test(
      text,
    ) &&
    !(repeated && /[？?]|吗$/.test(text))
  )
    return null;
  return {
    ...(repo ? { repo } : {}),
    number,
    repeated,
    historical: /历史|史上|19\s*(?:个|条|张)/.test(text),
    all: /全部|所有|都列|逐条|分别|完整/.test(text),
    unassigned: /没人|没有人|无人|未指派|未认领/.test(text),
  };
}
