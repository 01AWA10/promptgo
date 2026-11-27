"""巡检脚本自身的守护：30 条固定语料必须全过。

为什么单独测：`tools/drift_check.py` 是 CI 里的独立步骤，一旦它自己坏了（比如新增
场景没进语料、断言写错），红灯会被当成噪音，最后又被忽略——这正是 v1.3.1 那条
静默错判走过的路。
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))
sys.path.insert(0, str(ROOT / "tools"))

import drift_check  # noqa: E402


class DriftCheckTestCase(unittest.TestCase):
    def test_case_count_is_thirty(self):
        total, _passed, _failures = drift_check.run()
        self.assertEqual(total, 30, "巡检语料应为 30 条（6 图像 + 18 文本 + 6 平台）")

    def test_all_cases_pass(self):
        total, passed, failures = drift_check.run()
        self.assertEqual(failures, [], f"巡检失败：{failures}")
        self.assertEqual(passed, total)
