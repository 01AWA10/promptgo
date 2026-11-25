"""演示页示例守护：10 条「点一下就能用」的示例必须始终成立。

背景：v1.3.1 修的缺陷（`概念场景图` 被判成 general）正是 /demo/ 第 9 条示例本身——
示例从来没有被断言覆盖过，改坏也不会有人发现。这里把示例当契约来测，**一条示例一条用例**：

    普通 5 条   → 不得进图像链路（intent != image），模式/深度取值合法
    文生图 5 条 → 必须进图像链路，且尾巴带该平台方言的特征

断言只读 `web/demo/index.html` 的 data-* 属性，示例文本不会两处维护。
"""

from __future__ import annotations

import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

from engine import enhance  # noqa: E402

PAGE = ROOT / "web" / "demo" / "index.html"

MODES = {"struct", "concise", "creative", "academic", "code", "agent"}
INTENSITIES = {"light", "standard", "deep"}
PLATFORMS = {"generic", "mj", "sdxl", "flux", "dalle3"}

# 平台尾巴的特征串：改方言实现时这里会先红
PLATFORM_MARK = {
    "generic": "；避免 ",
    "mj": "--ar ",
    "sdxl": "negative: ",
    "flux": "; avoid ",
    "dalle3": "画面中不要出现",
}


def examples() -> list[dict]:
    """按出现顺序解析示例按钮上的 data-* 属性。"""
    html = PAGE.read_text(encoding="utf-8")
    start = html.index('class="samples"')
    end = html.index('id="options"', start)
    items: list[dict] = []
    for tag in re.findall(r'<button class="ex"[^>]*>', html[start:end], re.S):
        attrs = dict(re.findall(r'(data-[a-z]+)="([^"]*)"', tag))
        items.append({key.replace("data-", ""): value for key, value in attrs.items()})
    return items


class DemoExamplesTestCase(unittest.TestCase):
    def test_ten_examples_five_by_five(self):
        items = examples()
        self.assertEqual(len(items), 10, "演示页应有 10 条示例")
        self.assertEqual(sum(1 for i in items if "platform" in i), 5, "文生图示例应为 5 条")
        self.assertEqual(sum(1 for i in items if "platform" not in i), 5, "普通示例应为 5 条")
        for item in items:
            self.assertIn("input", item, "示例缺少 data-input")

    def test_image_examples_have_subject(self):
        """出图示例要能直接出成品：主体不能落到占位文案。"""
        for item in (i for i in examples() if "platform" in i):
            with self.subTest(text=item["input"]):
                image = enhance({"text": item["input"], "platform": item["platform"]})["analysis"]["image"]
                self.assertTrue(image["segments"].get("subject"))
                self.assertNotIn("missing_subject",
                                 [w.get("type") for w in image.get("warnings", [])])


def _example_case(item: dict):
    """为一条示例生成一个用例：分支不同，断言不同。"""
    def test(self):
        result = enhance({"text": item["input"], "platform": item.get("platform", "generic")})
        if "platform" in item:
            self.assertIn(item["platform"], PLATFORMS)
            self.assertEqual(result["analysis"]["intent"], "image", item["input"])
            self.assertIn(PLATFORM_MARK[item["platform"]], result["enhanced"], item["input"])
        else:
            self.assertNotEqual(result["analysis"]["intent"], "image", item["input"])
            self.assertIn(item["mode"], MODES, item["input"])
            self.assertIn(item["intensity"], INTENSITIES, item["input"])
    return test


for _index, _item in enumerate(examples(), 1):
    setattr(DemoExamplesTestCase, f"test_example_{_index:02d}", _example_case(_item))
