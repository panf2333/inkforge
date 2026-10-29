"""Prompt templates. Each builder takes the job payload and the Worker-built context."""

from __future__ import annotations

import json
import re

SUMMARY_MARK = "===摘要==="


def _j(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, indent=1)


def _book_head(ctx: dict) -> str:
    b = ctx["book"]
    idea = ctx.get("idea") or {}
    lines = [
        f"书名：{b['title']}",
        f"频道：{b['channel']}；形态：{'短故事' if b['form'] == 'short' else '长篇'}；目标总字数：约 {b['target_words']} 字",
        f"标签：{'、'.join(ctx.get('tags') or [])}",
        f"一句话梗概：{b.get('premise') or idea.get('logline', '')}",
    ]
    for k, label in (("hook", "开篇钩子"), ("twist", "反转"), ("ending", "结局")):
        if idea.get(k):
            lines.append(f"{label}：{idea[k]}")
    if b.get("style"):
        lines.append(f"文风要求：{b['style']}")
    return "\n".join(lines)


def _characters(ctx: dict) -> str:
    out = []
    for c in ctx.get("characters") or []:
        out.append(_j(c))
    rel = [f"{r['from']} → {r['to']}：{r['type']}{('（' + r['note'] + '）') if r.get('note') else ''}" for r in ctx.get("relations") or []]
    return "人物卡：\n" + "\n".join(out) + ("\n人物关系：\n" + "\n".join(rel) if rel else "")


IDEA_SHAPE = (
    '{"ideas":[{"title":"不超过15字的标题","logline":"一句话梗概，40-80字，交代主角、处境、核心冲突",'
    '"tags":["频道","题材","元素"...],"hook":"开篇第一幕的强冲突","twist":"核心反转","ending":"结局走向"}]}'
)


def idea_generate(payload: dict, ctx: dict) -> str:
    tags = payload.get("tags") or []
    existing = "\n".join(f"- {e['title']}：{e['logline']}" for e in ctx.get("existing") or [])
    return f"""你是资深网文编辑，擅长番茄、知乎盐言的短故事选题。
请给出 {payload.get('count', 10)} 个原创短故事创意（1-3 万字体量）。

要求：
- 标签方向：{'、'.join(tags) if tags else '不限，优先当前女频短故事热门方向'}
- {payload.get('hint') or '每个创意都要有一个在同类题材里少见的差异点'}
- 开篇钩子必须是具体的场景冲突，不要抽象概括
- 反转要出人意料但逻辑自洽；结局可以反套路
- 不要和下面已有的创意重复：
{existing or '（暂无）'}

只输出一个 JSON 对象，不要代码块，格式：
{IDEA_SHAPE}"""


def idea_variants(payload: dict, ctx: dict) -> str:
    idea = ctx["idea"]
    return f"""你是资深网文编辑。下面是一个短故事创意，请给出 {payload.get('count', 4)} 个变体。
每个变体只改一个关键维度（换反转 / 换人设 / 换结局 / 换开篇场景 / 换题材背景），并在 title 里体现差异。
{('额外方向：' + payload['direction']) if payload.get('direction') else ''}

原创意：
{_j({k: idea.get(k) for k in ('title', 'logline', 'tags', 'hook', 'twist', 'ending')})}

只输出一个 JSON 对象，不要代码块，格式：
{IDEA_SHAPE}"""


def idea_normalize(payload: dict, ctx: dict) -> str:
    idea = ctx["idea"]
    return f"""把用户粘贴的灵感整理成标准的短故事创意卡。保留用户原意，不要擅自改核心设定；缺的字段可以合理补全。
用户已选标签：{'、'.join(payload.get('tags') or []) or '无'}

用户原文：
{idea.get('raw_text')}

只输出一个 JSON 对象，不要代码块，格式：
{{"idea":{IDEA_SHAPE[10:-2]}}}"""


def characters(payload: dict, ctx: dict) -> str:
    return f"""你是网文作者，为下面这个短故事设计人物卡。

{_book_head(ctx)}

要求：
- 3-6 个人物：主角、对手/男主、关键配角；每个人都要有明确动机和一个反差点
- 外貌描写具体到可以画出来，image_prompt 用于生成立绘（中文，描述外貌、服饰、气质、构图）
- 关系要服务冲突，可以在故事中变化（since/until 填段落序号，没有变化就省略）
- slug 用拼音小写加连字符

只输出一个 JSON 对象，不要代码块，格式：
{{"characters":[{{"slug":"shen-zhiyi","name":"","role":"女主/男主/反派/配角","gender":"","age":"","appearance":"","personality":["",""],"motivation":"","secret":"","speech_style":"","arc":"","bio":"100字以内小传","image_prompt":""}}],
"relations":[{{"from":"slug","to":"slug","type":"","note":""}}]}}"""


def beats(payload: dict, ctx: dict) -> str:
    target = ctx["book"]["target_words"]
    n = max(3, min(8, round(target / 3000)))
    return f"""你是网文作者，为下面这个短故事做分段节拍表。

{_book_head(ctx)}

{_characters(ctx)}

要求：
- 分成 {n} 段，每段 2000-4000 字，合计约 {target} 字
- 整体结构：开篇钩子 → 冲突升级 → 反转（1-2 次）→ 高潮 → 结局/爽点回收
- 第一段的第一个节拍必须就是强冲突场景
- 每段 3-5 个节拍，每个节拍写清楚：发生什么、谁在场、情绪点（爽/虐/甜/悬）
- 每段结尾要有让人想往下看的钩子

只输出一个 JSON 对象，不要代码块，格式：
{{"segments":[{{"title":"段标题","purpose":"这一段在全篇的作用","target_words":3000,"beats":[{{"event":"","characters":["slug"],"emotion":"","hook":"段尾钩子，只有最后一个节拍需要"}}]}}]}}"""


def _outline_lines(ctx: dict) -> str:
    out = []
    for s in ctx.get("segments") or []:
        mark = "【当前】" if ctx.get("current") and s["chapter_id"] == ctx["current"]["chapter_id"] else ""
        line = f"第{s['ord']}段{mark}《{s['title']}》：{s.get('purpose', '')}"
        if s.get("summary") and not mark:
            line += f"\n  已写内容摘要：{s['summary']}"
        out.append(line)
    return "\n".join(out)


def draft(payload: dict, ctx: dict) -> str:
    cur = ctx["current"]
    beats_text = "\n".join(
        f"{i + 1}. {b.get('event', '')}（情绪：{b.get('emotion', '')}）{('；段尾钩子：' + b['hook']) if b.get('hook') else ''}"
        for i, b in enumerate(cur.get("beats") or [])
    )
    prev = ctx.get("previous_tail")
    return f"""你是女频短故事作者，现在写第 {cur['ord']} 段正文。

{_book_head(ctx)}

{_characters(ctx)}

全篇分段：
{_outline_lines(ctx)}

本段节拍：
{beats_text}

{('上一段结尾（请自然衔接）：' + chr(10) + prev) if prev else '这是第一段，第一句话就要把读者拽进冲突。'}

{('作者额外要求：' + ctx['instruction']) if ctx.get('instruction') else ''}

写作要求：
- 本段约 {cur.get('target_words') or 3000} 字，第一人称（除非设定另有要求），对话推动，节奏快
- 每个节拍都要写成具体场景，不要概括；人物说话符合各自 speech_style
- 不要出现"总之""不禁""仿佛""心中五味杂陈"这类套话，不要每段都用排比和感叹
- 不写标题、不写解释，直接输出正文

正文写完后，另起一行输出 {SUMMARY_MARK}，然后用 100 字以内概括本段发生的事（给后续段落做上下文用）。"""


def polish(payload: dict, ctx: dict) -> str:
    cur = ctx["current"]
    return f"""你是资深网文编辑，润色下面这段短故事正文。

{_book_head(ctx)}

{_characters(ctx)}

润色目标：
- 去 AI 味：删掉套话、空泛形容、重复句式、每句都有的比喻；对话要像真人说话
- 强化情绪点和段尾钩子，节奏更紧，但不改情节走向、不增删人物
- 保持人物说话风格一致
- 使用中文全角标点（，。：；！？“”），不要改成英文半角标点
- 字数不少于原文的 90%{('；' + ctx['instruction']) if ctx.get('instruction') else ''}

原文：
{ctx.get('current_text', '')}

只输出润色后的完整正文，不写标题和说明。"""


_CJK = r"[　-〿一-鿿＀-￯“”‘’]"
_HALF = {",": "，", ":": "：", ";": "；", "?": "？", "!": "！"}


def normalize_punct(text: str) -> str:
    """Turn half-width punctuation next to Chinese text into full-width; fix straight quotes."""
    for half, full in _HALF.items():
        esc = re.escape(half)
        text = re.sub(rf"(?<={_CJK}){esc}|{esc}(?={_CJK})", full, text)
    text = re.sub(rf"(?<=[一-鿿])\.(?!\d)", "。", text)  # not decimals
    out, open_q = [], True
    for ch in text:
        if ch == '"':
            out.append("“" if open_q else "”")
            open_q = not open_q
        else:
            if ch == "\n":
                open_q = True  # a stray quote never leaks past a paragraph
            out.append(ch)
    return "".join(out)


def split_summary(text: str) -> tuple[str, str]:
    if SUMMARY_MARK in text:
        body, summary = text.rsplit(SUMMARY_MARK, 1)
        return body.strip(), summary.strip()
    return text.strip(), ""
