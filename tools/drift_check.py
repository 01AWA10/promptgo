"""静默错判巡检：30 条固定输入复跑，断言「意图 + 关键段 + 平台尾巴」。

为什么需要它：反馈看板只统计「没用票 / retry」，v1.3.1 修的「概念场景图」缺陷
被记成普通 enhance，看板完全抓不到。这里用固定语料主动巡检，把「静默错判」变成红灯。

用法：
    python tools/drift_check.py        # 退出码 0 = 全部通过；1 = 有错判

口径：
    - 图像类：intent 必须是 image；成品里要出现期望比例；不得出现 `## ` 标题（图像输出是单段）
    - 文本类：intent 不得是 image；章节数必须等于强度对应值（light 4 / standard 8 / deep 9）
    - 平台类：图像成品必须带该平台方言的特征串
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

from engine import enhance  # noqa: E402

# 6 个场景各一条：营销 / 电商 / 插画 / 头像 / 海报 / 概念
IMAGE_CASES = [
    ("mk-cafe", "做一张咖啡馆品牌宣传图，暖调，木质桌面", "16:9"),
    ("ec-cup", "做一张保温杯产品主图，白底，1:1", "1:1"),
    ("il-book", "画一张儿童绘本插画，2:3，水彩质感，温柔", "2:3"),
    ("av-portrait", "做一张商务人士头像，1:1，浅灰背景", "1:1"),
    ("ps-poster", "做一张悬疑电影海报，9:16，冷色调，雨夜", "9:16"),
    ("cd-farm", "做一张无人农场概念场景图，21:9，清晨薄雾", "21:9"),
]

# 6 条文本需求 × 3 档深度 = 18 条
TEXT_CASES = [
    ("t-copy", "帮我写一条新能源汽车的小红书文案，突出充电 5 分钟续航 300 公里"),
    ("t-code", "写个 python 函数，合并两个字典，同名 key 求和"),
    ("t-mail", "客户投诉物流太慢，帮我写一封正式回复邮件"),
    ("t-explain", "给非技术同事解释一下什么是缓存穿透"),
    ("t-name", "给露营品牌起 3 个名字，要有记忆点"),
    ("t-plan", "整理一份新员工入职第一周的执行计划"),
]
SECTION_OF_INTENSITY = {"light": 4, "standard": 8, "deep": 9}

# 同一句出图需求 × 5 平台 + 1 个换比例 = 6 条
PLATFORM_MARK = {
    "generic": "；避免 ",
    "mj": "--ar ",
    "sdxl": "negative: ",
    "flux": "; avoid ",
    "dalle3": "画面中不要出现",
}
PLATFORM_CASES = [
    ("p-generic", "做一张新能源发布会宣传图，16:9", "generic"),
    ("p-mj", "做一张新能源发布会宣传图，16:9", "mj"),
    ("p-sdxl", "做一张新能源发布会宣传图，16:9", "sdxl"),
    ("p-flux", "做一张新能源发布会宣传图，16:9", "flux"),
    ("p-dalle3", "做一张新能源发布会宣传图，16:9", "dalle3"),
    ("p-mj-vertical", "做一张音乐节海报，9:16，霓虹灯", "mj"),
]


def count_sections(text: str) -> int:
    return text.count("\n## ") + (1 if text.startswith("## ") else 0)


def check_image(case_id: str, text: str, ratio: str) -> list[str]:
    result = enhance({"text": text})
    problems = []
    if result["analysis"]["intent"] != "image":
        problems.append(f"意图应为 image，实为 {result['analysis']['intent']}")
    body = result["enhanced"]
    if ratio not in body:
        problems.append(f"成品缺少比例 {ratio}")
    if "## " in body:
        problems.append("图像成品混入了 Markdown 标题")
    return problems


def check_text(case_id: str, text: str, intensity: str) -> list[str]:
    result = enhance({"text": text, "intensity": intensity})
    problems = []
    if result["analysis"]["intent"] == "image":
        problems.append("文本需求被判成了图像任务")
    want = SECTION_OF_INTENSITY[intensity]
    got = count_sections(result["enhanced"])
    if got != want:
        problems.append(f"章节数应为 {want}，实为 {got}")
    return problems


def check_platform(case_id: str, text: str, platform: str) -> list[str]:
    result = enhance({"text": text, "platform": platform})
    problems = []
    if result["analysis"]["intent"] != "image":
        problems.append("平台类样本没进图像链路")
    if PLATFORM_MARK[platform] not in result["enhanced"]:
        problems.append(f"缺少 {platform} 方言特征 {PLATFORM_MARK[platform]!r}")
    return problems


def run() -> tuple[int, int, list[str]]:
    """返回 (总数, 通过数, 失败明细)。"""
    total, passed, failures = 0, 0, []

    for case_id, text, ratio in IMAGE_CASES:
        total += 1
        problems = check_image(case_id, text, ratio)
        if problems:
            failures.append(f"[image] {case_id}: {'；'.join(problems)}  ← {text}")
        else:
            passed += 1

    for case_id, text in TEXT_CASES:
        for intensity in ("light", "standard", "deep"):
            total += 1
            problems = check_text(case_id, text, intensity)
            if problems:
                failures.append(f"[text/{intensity}] {case_id}: {'；'.join(problems)}  ← {text}")
            else:
                passed += 1

    for case_id, text, platform in PLATFORM_CASES:
        total += 1
        problems = check_platform(case_id, text, platform)
        if problems:
            failures.append(f"[platform/{platform}] {case_id}: {'；'.join(problems)}  ← {text}")
        else:
            passed += 1

    return total, passed, failures


def main() -> int:
    total, passed, failures = run()
    print(f"## 静默错判巡检：{passed}/{total} 通过")
    for line in failures:
        print("  ✗", line)
    if failures:
        print(f"失败 {len(failures)} 条：先修引擎，别急着加 UI（新界面会放大错判）")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
