# 模型对比试跑（2026-10-29）

单样本试跑，只用来定初始路由，**不是结论**。正式评测见 PLAN 第 2.5 节。

- 调用方式：`agy --model <m> --output-format json --sandbox -p=<prompt>`，在空目录运行，单轮。
- 提示词：`task_write.txt`（女频古言追妻火葬场开篇，约 800 字）、`task_extract.txt`（5 条读者评论抽取 JSON）。
- 原始输出：`out/`。

## 数据

| 任务 | 模型 | 耗时 | input | output | thinking | 汉字数 | 备注 |
|---|---|---|---|---|---|---|---|
| 写作 | claude-opus-5-5-medium | 27.1s | 5684 | 1742 | 0 | 861 | |
| 写作 | claude-sonnet-5-5-medium | 17.7s | 5680 | 1464 | 0 | 949 | |
| 写作 | gemini-3.8-flash-medium | 31.5s | 7015 | 2617 | 1676 | 927 | |
| 写作 | gemini-4-argon-medium | 20.7s | 7020 | 869 | 0 | 874 | |
| 抽取 | claude-opus-5-5-medium | 4.1s | 5810 | 408 | 0 | — | JSON 有效 |
| 抽取 | claude-sonnet-5-5-medium | 3.1s | 5810 | 375 | 0 | — | JSON 有效 |
| 抽取 | gemini-3.8-flash-medium | 10.1s | 7100 | 1188 | 976 | — | JSON 有效 |
| 抽取 | gemini-4-argon-medium | 7.1s | 7096 | 357 | 161 | — | JSON 有效 |

## 主观评价（写作）

| 模型 | 优点 | 问题 |
|---|---|---|
| Claude Opus 5.5 | 文笔最好，情绪克制有层次；细节（狼毒箭、《采莲曲》、半块玉佩）把"揭开真相"写得可信；结尾"毒入心脉"的悬念最有力 | 网文爽感偏弱，偏传统言情 |
| Claude Sonnet 5.5 | 质量接近 Opus，速度最快；"只缺一句人话"这类金句好用 | 结尾连抛两个钩子，略散 |
| Gemini 3.8 Flash | 网文味最浓，冲突密度最高，最像番茄爆款的写法 | 用力过猛（撕衣露疤、断指刻字、"挂帅出征"转折突兀）；medium 档思考 token 很多，最慢 |
| Gemini 4 Argon | 第一句钩子最强（把和离书扔进迎亲喜轿）；节奏快、画面感强 | 逻辑小瑕疵（身穿喜服去城门迎人）；输出 token 最省 |

## 主观评价（抽取）

- 四个模型 JSON 都有效，抽取覆盖面都够用。
- Claude 两个模型把"男主洗白""开铺子当老板"放进了 `tropes`，分类不够干净。
- Gemini 两个模型分类更干净、更精炼。
- 抽取任务用 Gemini 即可；Flash 要用 low 档，避免浪费思考 token。

## 初步路由结论

- 正文初稿：Gemini 4 Argon（网文节奏）或 Claude Sonnet 5.5（文笔），待盲评决定。
- 润色、去 AI 味：Claude Sonnet / Opus。
- 抽取、摘要、标签：Gemini 3.8 Flash low。
- 注意：Claude 每次调用的系统开销约 5.7k token，Gemini 约 7.0k。
