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
- 人物卡只是你的参考，外貌、服饰不要成段搬进正文，挑一两个读者记得住的细节放在动作里带出来；第一人称只能写“我”看得见、听得到的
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


# What the reviewer scores, each 0-100 where higher reads more machine-made.
# ai_score is their mean, computed by us, so the number can't drift from the parts.
AI_DIMENSIONS = {
    "句式模板": "反复出现的句式：不是A而是B、一字一顿式短句收尾、每段都用金句或钩子结尾、三连排比、“像X一样”的比喻密度",
    "陈词套话": "网文和 AI 共用的现成说法：瞳孔骤缩、死一般的寂静、全场死寂、倒吸一口凉气、嘴角勾起、黑沉沉的眸子",
    "描写堆砌": "人物一出场就把外貌、服饰、品牌、气质整段列出来，读着像把人物卡抄进正文；形容词串",
    "情绪直给": "把情绪和潜台词直接写明，替读者下结论；缺少留白，反应都是同一种夸张幅度",
    "对话失真": "台词工整得像念稿，人人说完整句子，没有打断、跑题、口头习惯；台词只为推情节和解释设定",
    "细节空泛": "细节是通用的、可替换到任何故事里的；缺少只有这个行当、这个人才知道的具体观察",
    "节奏单调": "段落长短和起承转合过于均匀，一路同样的强度，每个场景都是同一种冲突—打脸结构",
}


def review(payload: dict, ctx: dict) -> str:
    cur = ctx["current"]
    dims = "\n".join(f"- {k}：{v}" for k, v in AI_DIMENSIONS.items())
    shape = ", ".join(f'"{k}":0' for k in AI_DIMENSIONS)
    return f"""你同时是从业多年的网文主编和中文 AI 文本鉴别专家。仔细通读下面这段短故事正文，别急着下结论，逐句找证据。

{_book_head(ctx)}

{_characters(ctx)}

全篇分段：
{_outline_lines(ctx)}

{('上一段结尾：' + chr(10) + ctx['previous_tail']) if ctx.get('previous_tail') else '这是全篇第一段。'}

待审正文（第 {cur['ord']} 段《{cur['title']}》）：
<正文>
{ctx.get('current_text', '')}
</正文>

一、AI 味打分。按下面每个维度给 0-100 分，分数越高越像机器写的：
{dims}

分档标准（严格执行，不要客气，也不要都打中间分）：
- 0-20：像成熟作者写的，几乎找不到模式化痕迹
- 21-40：整体像人写的，偶有模式化的地方，读者不会起疑
- 41-60：有经验的读者能感觉到模板味，需要改
- 61-80：明显是 AI 写完再润色的，大段都是这种味道
- 81-100：典型的 AI 原始输出

每个分数都要能在正文里找到证据。网文本来就有类型套路，只有当它读起来模式化、没有人味时才算 AI 味。

二、故事质量 quality（0-100，越高越好）：钩子、人物是否立得住、情节逻辑、是否想继续读。

三、列出最值得改的问题，最多 12 条，每条引用原文（30 字以内，必须一字不差）。type 取 AI味 / 逻辑 / 人设 / 节奏 之一。
逻辑问题要特别留意：前后矛盾、人物知道了不该知道的事、前文没交代的东西突然出现。

四、rewrite_brief：写给改写作者的 3-6 条具体指令，说清楚要怎么改、不能动什么（情节走向和节拍不能动）。

只输出一个 JSON 对象，不要代码块，格式：
{{"dimensions":{{{shape}}},"quality":0,"verdict":"两三句总评，直说","strengths":["这段写得好、改写时要保留的地方"],"issues":[{{"type":"AI味","quote":"","problem":"","fix":""}}],"rewrite_brief":["",""]}}"""


def score_review(report: dict) -> dict:
    """Validate a review reply and add ai_score; raises ValueError if unusable."""
    dims = report.get("dimensions") or {}
    try:
        values = [float(dims[k]) for k in AI_DIMENSIONS]
    except (KeyError, TypeError, ValueError) as e:
        raise ValueError(f"review reply is missing a dimension: {e}") from e
    if any(not 0 <= v <= 100 for v in values):
        raise ValueError("review dimension out of range")
    report["ai_score"] = round(sum(values) / len(values))
    return report


def rewrite(payload: dict, ctx: dict) -> str:
    cur = ctx["current"]
    report = ctx.get("review") or {}
    issues = "\n".join(
        f"- [{i.get('type', '')}] “{i.get('quote', '')}”：{i.get('problem', '')}{(' 建议：' + i['fix']) if i.get('fix') else ''}"
        for i in report.get("issues") or []
    )
    brief = "\n".join(f"- {b}" for b in report.get("rewrite_brief") or [])
    keep = "\n".join(f"- {k}" for k in report.get("strengths") or [])
    return f"""你是有十年经验的网文作者。下面这段正文被主编打回了，读起来太像 AI 写的。请你用自己的笔重写这一段，不是逐句改词。

{_book_head(ctx)}

{_characters(ctx)}

全篇分段：
{_outline_lines(ctx)}

{('上一段结尾（请自然衔接）：' + chr(10) + ctx['previous_tail']) if ctx.get('previous_tail') else ''}

主编的审稿意见（AI 味 {report.get('ai_score', '?')} 分）：
{report.get('verdict', '')}

要改的问题：
{issues or '（无）'}

改写指令：
{brief or '（无）'}

要保留的地方：
{keep or '（无）'}

硬性要求：
- 情节走向、节拍顺序、人物关系、已埋的线索一个都不能动；逻辑问题按意见修
- 人物卡只是你的参考。外貌、服饰不要成段搬进正文，挑一两个读者记得住的细节，放在动作里带出来
- 少用比喻，别让每段都以金句或钩子收尾；长短段落要有变化，有的地方可以平淡、可以闲笔
- 台词要像真人说话：可以说半句、打断、答非所问
- 多写只有干这一行、只有这个人才会注意到的细节
- 人称和全文语气与原文一致；使用中文全角标点（，。：；！？“”）；字数在原文的 85%-110% 之间{('；' + ctx['instruction']) if ctx.get('instruction') else ''}

原文：
{ctx.get('current_text', '')}

只输出重写后的完整正文，不写标题和说明。正文写完后，另起一行输出 {SUMMARY_MARK}，然后用 100 字以内概括本段发生的事（给后续段落做上下文用）。"""


def _whole_book(ctx: dict) -> str:
    return "\n\n".join(f"【第 {c['ord']} 段 {c.get('title', '')}】\n{c.get('text', '')}" for c in ctx.get("book_chapters") or [])


def logic_check(payload: dict, ctx: dict) -> str:
    return f"""你是小说的连续性校对，只查“硬错误”：读者对照全书能指出来、不需要审美判断的矛盾。

{_book_head(ctx)}

全书正文：
{_whole_book(ctx)}

只检查第 {ctx['current']['ord']} 段，其他段落用来核对。要查的类型：
- 时间：钟点、时长、日期、先后顺序算不上。先把这一段和相关段落的时间点按顺序列出来，再逐个核对“半个钟头前”“两三天以前”这类说法
- 知情：人物说了或做了此刻不可能知道的事
- 事实：与已发生的事不符（谁接的谁、谁在场、东西在哪、伤在哪、称呼、年龄、数字）
- 因果：动作或场景衔接不上，比如人没进门就在屋里

不要报这些：文风、节奏、AI 味；伏笔和反转安排得好不好；情节够不够精彩；不确定的猜测。人物明知故说（撒谎、挑衅、演戏），且上下文能看出来的，不算错。

只输出 JSON，不要代码块：
{{
  "timeline": ["按先后列出的时间点，每条注明第几段"],
  "issues": [
    {{
      "type": "时间/知情/事实/因果",
      "quote": "第 {ctx['current']['ord']} 段里出错的原文，逐字引用，40 字以内",
      "evidence": "矛盾的依据，注明第几段并逐字引用",
      "problem": "错在哪，一句话",
      "fix": "改动最小的修法，一句话"
    }}
  ]
}}
没有硬错误时 issues 为 []。"""


def check_logic_report(report: dict) -> dict:
    if not isinstance(report.get("issues"), list):
        raise ValueError("logic report has no issues list")
    return report


def logic_fix(payload: dict, ctx: dict) -> str:
    issues = "\n".join(
        f"- [{i.get('type', '')}] “{i.get('quote', '')}”：{i.get('problem', '')} 依据：{i.get('evidence', '')} 建议：{i.get('fix', '')}"
        for i in (ctx.get("logic") or {}).get("issues") or []
    )
    return f"""你是小说的责任编辑。校对在第 {ctx['current']['ord']} 段查出了下面这些连续性错误。只修这些错误，其他一个字都不要动，不改情节，不润色。

{_book_head(ctx)}

全书正文：
{_whole_book(ctx)}

校对查出的错误：
{issues}

要求：
- 先对照全书核实。校对说错了，或者要改情节才能修的，不要改，写进 skipped
- old 从第 {ctx['current']['ord']} 段逐字复制，在这一段只出现一次，够定位就好，通常是一句话
- new 只改到矛盾消失为止，长度接近原句，语气和上下文一致，使用中文全角标点

只输出 JSON，不要代码块：
{{
  "edits": [{{ "old": "原句", "new": "改后的句子", "why": "修了什么，一句话" }}],
  "skipped": [{{ "quote": "校对引用的原文", "why": "为什么不改，一句话" }}]
}}"""


def apply_edits(text: str, reply: dict) -> dict:
    """Apply a logic_fix reply. An edit is only used if its text occurs exactly once."""
    edits = reply.get("edits")
    if not isinstance(edits, list):
        raise ValueError("logic fix has no edits list")
    applied, skipped = [], list(reply.get("skipped") or [])
    for e in edits:
        old, new = str(e.get("old") or ""), str(e.get("new") or "")
        if old and new and text.count(old) == 1:
            text = text.replace(old, normalize_punct(new))
            applied.append(e)
        else:
            skipped.append({"quote": old, "why": "没有改：这句在原文里找不到或不止一处"})
    if edits and not applied:
        raise ValueError("no edit matched the text")
    return {"text": text, "edits": applied, "skipped": skipped}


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
