"""增强流水线：analyze → plan → render → score。

同一份逻辑同时服务于「一次性 JSON」与「SSE 流式」两个接口，
保证两条链路输出完全一致（流式只是把 blocks 切片推出去）。
"""

from __future__ import annotations

import time
from typing import Iterator

from . import visual
from .analyzer import (
    CHANNEL_WORDS, DOMAIN_KEYWORDS, DOMAIN_LABEL, INTENT_KEYWORDS, INTENT_LABEL,
    TONE_WORDS, analyze,
)
from .renderer import Profile, assemble, build_blocks
from .scorer import compare
from .templates import MODE_HINTS, OFFICE_SCENARIOS

MAX_CHARS = 8000
VALID_MODES = ("struct", "concise", "creative", "academic", "code", "agent")
VALID_INTENSITY = ("light", "standard", "deep")
VALID_FORMATS = ("markdown", "text")
CHUNK_SIZE = 160


class EnhanceError(Exception):
    """带错误码的业务异常，由 HTTP 层翻译为 JSON 错误响应。"""

    def __init__(self, code: str, message: str, status: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def normalize(payload: dict | None, max_chars: int = MAX_CHARS,
              image_platform: str = "generic") -> dict:
    """校验与归一化。`max_chars` / `image_platform` 由调用方注入，便于按启动参数调整。"""
    payload = payload or {}
    text = payload.get("text")
    if not isinstance(text, str) or not text.strip():
        raise EnhanceError("EMPTY_INPUT", "text 不能为空", 422)
    text = text.strip()
    if len(text) > max_chars:
        text = text[:max_chars]

    mode = str(payload.get("mode") or "struct").lower()
    if mode not in VALID_MODES:
        mode = "struct"

    intensity = str(payload.get("intensity") or "standard").lower()
    if intensity not in VALID_INTENSITY:
        intensity = "standard"

    fmt = str(payload.get("format") or "markdown").lower()
    if fmt not in VALID_FORMATS:
        fmt = "markdown"

    lang = str(payload.get("lang") or "auto").lower()
    if lang not in ("auto", "zh", "en"):
        lang = "auto"

    # 平台方言：请求未指定时用服务端默认（--image-platform），最终缺省仍是 generic
    platform = visual.pick_platform(payload.get("platform") or image_platform)
    ratio = payload.get("ratio")
    ratio = ratio.strip() if isinstance(ratio, str) else None
    if ratio not in visual.RATIOS:
        ratio = None
    scenario = str(payload.get("scenario") or "").lower()
    if scenario not in OFFICE_SCENARIOS:
        scenario = None

    return {"text": text, "mode": mode, "intensity": intensity, "format": fmt,
            "lang": lang, "platform": platform, "ratio": ratio, "scenario": scenario,
            "truncated": len(payload.get("text") or "") > max_chars}


def _analyze_checked(text: str, lang: str, platform: str, ratio: str | None,
                     enable_image: bool = True, scenario: str | None = None):
    """分析 + 安全前置拦截：红线在生成提示词之前拦下，不写进负面词（规范 §8）。"""
    analysis = analyze(text, lang, platform, ratio, enable_image=enable_image, scenario=scenario)
    image = analysis.image
    if image and image["safety"]["blocked"]:
        reasons = "、".join(image["safety"]["reasons"])
        raise EnhanceError("SAFETY_BLOCKED",
                           f"输入触发安全红线（{reasons}），已停止生成提示词", 422)
    return analysis


def _run(text: str, mode: str, intensity: str, fmt: str, lang: str,
         platform: str = "generic", ratio: str | None = None,
         enable_image: bool = True, scenario: str | None = None):
    analysis = _analyze_checked(text, lang, platform, ratio, enable_image, scenario)
    profile = Profile(mode=mode, lang=analysis.lang, intensity=intensity, fmt=fmt)
    blocks = build_blocks(analysis, profile)
    enhanced = assemble(blocks, fmt)
    return analysis, profile, blocks, enhanced


_ADVICE = {
    "clarity": ("补一句「给谁看、用来做什么」——模型知道交付场景，就不会写正确的废话。",
                "Say who reads it and what it is for."),
    "specificity": ("补 1–2 个具体事实（数字、对象、范围），把「一些」「大概」换成明确值。",
                    "Add one or two concrete facts (numbers, objects, scope)."),
    "structure": ("指定成品结构：分几段、每段讲什么，或直接给一个成品骨架。",
                  "Specify the deliverable structure: how many sections, what each covers."),
    "constraints": ("补上篇幅、语气、渠道或禁区（例如「300 字以内、发小红书、不夸大」）。",
                    "Add length, tone, channel or red lines."),
    "verifiability": ("给出验收标准：怎样算完成、怎样算合格，便于自己回头检查。",
                      "Define acceptance: what counts as done and as good."),
}
_ADVICE_FALLBACK = ("结构已较完备；若还想更准，补一个真实案例或一组数据即可。",
                    "Structure is solid; add one real case or a set of data to sharpen it.")
_ADVICE_WEAK = 85      # 低于此分才算「弱项」，最多给 2 条


def _advice(score: dict, zh: bool) -> dict:
    """v1.5 改进建议：只读 score.dims，挑最弱 1–2 维给可执行动作；不改评分口径。"""
    dims = [d for d in (score.get("dims") or []) if d.get("key") in _ADVICE]
    weakest = sorted(dims, key=lambda d: d.get("after", 0))[:2]
    picked = [d for d in weakest if d.get("after", 0) < _ADVICE_WEAK]
    if not picked:
        text, text_en = _ADVICE_FALLBACK
        return {"items": [], "fallback": text if zh else text_en}
    items = []
    for dim in picked:
        text, text_en = _ADVICE[dim["key"]]
        items.append({"key": dim["key"], "label": dim.get("label", ""),
                      "value": dim.get("after", 0), "action": text if zh else text_en})
    return {"items": items, "fallback": ""}


def _changes(analysis: Analysis, profile: Profile, blocks: list[dict]) -> dict:
    """v1.5 变化摘要：把「这次增强补了什么」结构化成四类，供前端与宿主展示。

    只读 analysis / blocks，不参与评分，也不改动任何旧字段——宿主忽略本字段即可。
    """
    data = analysis.as_dict()
    channels = [c["value"] for c in data["constraints"] if c["kind"] == "channel"]
    tones = [c["value"] for c in data["constraints"] if c["kind"] == "tone"]
    confirmed = {
        "intent": data["intent"], "intent_label": data["intent_label"],
        "domain": data["domain"], "domain_label": data["domain_label"],
    }
    # 办公文种只在 office 意图下带出；组件当前不读取，宿主可按需展示
    if data["intent"] == "office" and data.get("scenario"):
        confirmed["scenario"] = data["scenario"]
        confirmed["scenario_label"] = data.get("scenario_label", "")
    # 图像分支没有「渠道/语气」概念，硬塞只会让摘要失真（会把「海报」当渠道显示）
    if data["intent"] != "image":
        if channels:
            confirmed["channel"] = channels[0]
        if tones:
            confirmed["tone"] = tones[0]

    image = analysis.image or {}
    if image:
        confirmed.update({
            "platform": image.get("platform", "generic"),
            "ratio": image.get("ratio", "1:1"),
            "scene": image.get("scene", ""),
            "scene_label": image.get("scene_label", ""),
        })

    missing = data.get("missing") or []
    return {
        "added_sections": [{"key": b["key"], "title": b["title"]} for b in blocks],
        "confirmed": confirmed,
        "cleared_vague": list(data.get("vague") or []),
        "open_questions": {
            "count": len(missing),
            "items": [m.get("question", "") for m in missing][:5],
        },
    }


def enhance(payload: dict | None, max_chars: int = MAX_CHARS,
            enable_image: bool = True, image_platform: str = "generic") -> dict:
    opts = normalize(payload, max_chars, image_platform)
    started = time.perf_counter()
    analysis, profile, blocks, enhanced = _run(
        opts["text"], opts["mode"], opts["intensity"], opts["format"], opts["lang"],
        opts["platform"], opts["ratio"], enable_image, opts["scenario"])
    score = compare(opts["text"], enhanced, profile.zh)
    result = {
        "original": opts["text"],
        "enhanced": enhanced,
        "analysis": analysis.as_dict(),
        "profile": {"mode": profile.mode, "intensity": profile.intensity,
                    "lang": profile.lang, "format": profile.fmt},
        "score": score,
        "blocks": blocks,
        "changes": _changes(analysis, profile, blocks),
        "advice": _advice(score, profile.zh),
        "truncated": opts["truncated"],
        "elapsed_ms": round((time.perf_counter() - started) * 1000, 2),
    }
    if analysis.image is not None:
        # SDXL 需要独立 negative 字段；正文里已含同一份负面词（规范 §9.2）
        result["negative"] = analysis.image["segments"].get("negative", "")
    return result


def _chunk_text(text: str, size: int = CHUNK_SIZE) -> Iterator[str]:
    """按行优先切片，尽量不把一行劈断，保证前端逐字渲染时行结构稳定。"""
    buf = ""
    for line in text.splitlines(keepends=True):
        if len(buf) + len(line) > size and buf:
            yield buf
            buf = ""
        buf += line
        while len(buf) > size * 2:
            yield buf[:size]
            buf = buf[size:]
    if buf:
        yield buf


def stream(payload: dict | None, pace: float = 0.006,
           max_chars: int = MAX_CHARS, enable_image: bool = True,
           image_platform: str = "generic") -> Iterator[tuple[str, dict]]:
    opts = normalize(payload, max_chars, image_platform)
    started = time.perf_counter()

    # 先分析再推首个事件：安全拦截必须在任何片段下发之前发生
    analysis = _analyze_checked(opts["text"], opts["lang"], opts["platform"], opts["ratio"],
                                enable_image, opts["scenario"])
    zh = analysis.lang == "zh"
    yield "stage", {"stage": "analyze", "progress": 10, "label": "解析意图、约束与信息缺口"}
    yield "analysis", analysis.as_dict()

    mode = opts["mode"]
    yield "stage", {"stage": "plan", "progress": 32, "label": "匹配场景模板与增强模式"}
    profile = Profile(mode=mode, lang=analysis.lang, intensity=opts["intensity"],
                      fmt=opts["format"])
    blocks = build_blocks(analysis, profile)
    yield "plan", {
        "mode": mode,
        "mode_label": {"struct": "结构化", "concise": "精简", "creative": "创意",
                       "academic": "学术", "code": "代码", "agent": "智能体"}[mode],
        "intensity": profile.intensity,
        "sections": [{"key": b["key"], "title": b["title"]} for b in blocks],
        "hint": MODE_HINTS.get(mode, {}).get("zh" if zh else "en", ""),
    }

    yield "stage", {"stage": "render", "progress": 55, "label": "组装结构化提示词"}
    parts: list[str] = []
    last = len(blocks) - 1
    for index, block in enumerate(blocks):
        head = (f"## {block['title']}\n\n" if opts["format"] == "markdown"
                else f"【{block['title']}】\n")
        # 末块不再追加分隔符：保证「流式拼接」与「一次性 JSON」逐字符一致
        piece_text = head + block["body"] + ("" if index == last else "\n\n")
        for piece in _chunk_text(piece_text):
            parts.append(piece)
            yield "chunk", {"delta": piece, "section": block["key"], "index": index}
            if pace:
                time.sleep(pace)

    enhanced = "".join(parts)

    yield "stage", {"stage": "score", "progress": 92, "label": "计算前后质量评分"}
    score = compare(opts["text"], enhanced, zh)

    result = {
        "original": opts["text"],
        "enhanced": enhanced,
        "analysis": analysis.as_dict(),
        "profile": {"mode": profile.mode, "intensity": profile.intensity,
                    "lang": profile.lang, "format": profile.fmt},
        "score": score,
        "changes": _changes(analysis, profile, blocks),
        "advice": _advice(score, zh),
        "truncated": opts["truncated"],
    }
    if analysis.image is not None:
        result["negative"] = analysis.image["segments"].get("negative", "")
    yield "result", result
    yield "done", {"elapsed_ms": round((time.perf_counter() - started) * 1000, 2),
                   "chars": len(enhanced), "sections": len(blocks)}


def _labeled(ids: list[str], table: dict[str, tuple[str, str]]) -> list[dict[str, str]]:
    """把 id 列表翻成 {id, label, label_en}；顺序沿用词典登记顺序（general 收尾）。"""
    return [{"id": key, "label": table[key][0], "label_en": table[key][1]} for key in ids]


def _tags(table: dict[str, str]) -> list[dict[str, str]]:
    """词表 → 去重标签列表。

    渠道/语气没有独立 id：标签本身就是对外值（`constraints[].value`），
    因此 id == label；多语言词条指向同一标签时只保留一条。
    """
    tags: list[dict[str, str]] = []
    seen: set[str] = set()
    for label in table.values():
        if label not in seen:
            seen.add(label)
            tags.append({"id": label, "label": label})
    return tags


def _image_terms(dim: str, limit: int) -> list[dict]:
    """图像维度清单：id 用英文 slug，label 用中文。

    别名与场景权重只服务端使用，不下发——325 条全量词表若原样进 META 会击穿 5 KB 预算。
    """
    return [{"id": en.lower().replace(" ", "-"), "label": zh}
            for zh, en, _aliases, _scenes in visual.TERMS[dim][:limit]]


def _image_meta() -> dict:
    return {
        # v1.3 起 17 条：新增 `概念设定` 若按原 16 条截断，会把 `黏土动画` 挤出 chips（属功能回退）
        "image_styles": _image_terms("style", 17),
        "image_lighting": _image_terms("lighting", 12),
        "image_compositions": _image_terms("composition", 12),
        "image_materials": _image_terms("texture", 8),
        "image_negatives": [{"id": visual.to_en(zh).lower().replace(" ", "-"), "label": zh}
                            for zh in visual.BASE_NEGATIVE],
        "image_ratios": [{"id": ratio, "label": ratio} for ratio in visual.RATIOS],
        "image_platforms": [{"id": key, "label": visual.PLATFORM_LABEL[key][0]}
                            for key in visual.PLATFORMS],
        "image_scenes": [{"id": key, "label": value[0]} for key, value in visual.SCENES.items()],
    }


META = {
    "modes": [
        {"id": "struct", "label": "结构化", "desc": "标准八段式，通用性最好"},
        {"id": "concise", "label": "精简", "desc": "只保留高信息密度部分，适合日常对话"},
        {"id": "creative", "label": "创意", "desc": "鼓励非常规表达，输出双方案对比"},
        {"id": "academic", "label": "学术", "desc": "区分事实/推断/观点，强调来源标注"},
        {"id": "code", "label": "代码", "desc": "以可运行代码为主，解释从简"},
        {"id": "agent", "label": "智能体", "desc": "角色+工具+循环+停止条件"},
    ],
    "intensities": [
        {"id": "light", "label": "轻量", "desc": "4 个章节，最快"},
        {"id": "standard", "label": "标准", "desc": "8 个章节，日常推荐"},
        {"id": "deep", "label": "深度", "desc": "9 个章节，含风险与待确认项"},
    ],
    "formats": [{"id": "markdown", "label": "Markdown"}, {"id": "text", "label": "纯文本"}],
    "limits": {"max_chars": MAX_CHARS},
    "dims": ["清晰度", "具体性", "结构性", "约束完备", "可验证性"],
    # 识别层清单：宿主可直接渲染成筛选/下拉，不必在客户端硬编码
    "intents": _labeled(list(INTENT_KEYWORDS) + ["general"], INTENT_LABEL),
    "domains": _labeled(list(DOMAIN_KEYWORDS) + ["general"], DOMAIN_LABEL),
    "channels": _tags(CHANNEL_WORDS),
    "tones": _tags(TONE_WORDS),
    # 图像维度清单：从 visual 词典派生，不手写，避免词典与元数据两处漂移
    **_image_meta(),
}
