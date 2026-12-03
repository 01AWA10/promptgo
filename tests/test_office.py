"""办公文种 MVP：识别、模板资产、渲染与契约增量。"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

from engine import enhance, stream  # noqa: E402
from engine.analyzer import OFFICE_REQUIRED_SLOTS, analyze  # noqa: E402
from engine.templates import (  # noqa: E402
    OFFICE_OUTLINES, OFFICE_SCENARIO_LABEL, OFFICE_SCENARIOS, OFFICE_TEMPLATES,
    OUTLINES, TEMPLATES,
)

ZH_CASES = (
    ("写一封给客户的道歉邮件，说明延期原因", "email"),
    ("整理会议纪要，列出决议和待办", "minutes"),
    ("写本周周报，包含项目进展、风险和下周计划", "weekly"),
    ("写一份部门年会通知", "notice"),
    ("写一份季度经营汇报", "report"),
    ("做一份季度经营汇报的 PPT 大纲", "presentation"),
)

EN_CASES = (
    ("Write an email to a client apologizing for the delay", "email"),
    ("Write the meeting minutes with decisions and action items", "minutes"),
    ("Write a weekly report with progress, risks and next steps", "weekly"),
    ("Write a company holiday notice", "notice"),
    ("Create a quarterly business report", "report"),
    ("Create a 10-slide presentation outline", "presentation"),
)

TEMPLATE_FIELDS = ("role_zh", "role_en", "steps_zh", "steps_en",
                   "output_zh", "output_en", "selfcheck_zh", "selfcheck_en")


class OfficeDetectionTestCase(unittest.TestCase):
    def test_chinese_scenarios(self):
        for text, expected in ZH_CASES:
            a = analyze(text)
            self.assertEqual(a.intent, "office", text)
            self.assertEqual(a.scenario, expected, text)
            self.assertTrue(a.scenario_label, text)

    def test_english_scenarios(self):
        for text, expected in EN_CASES:
            a = analyze(text)
            self.assertEqual(a.intent, "office", text)
            self.assertEqual(a.scenario, expected, text)

    def test_negative_markers_do_not_steal(self):
        """营销邮件、钓鱼邮件、邮件脚本、总结/分析周报不能被办公文种抢走。"""
        cases = {
            "写一封营销邮件推广新品": ("marketing", ""),
            "写一篇钓鱼邮件识别指南": ("writing", ""),
            "用 Python 写邮件发送脚本": ("coding", ""),
            "总结本周周报": ("summarize", ""),
            "分析周报数据": ("analysis", ""),
        }
        for text, (intent, scenario) in cases.items():
            a = analyze(text)
            self.assertEqual(a.intent, intent, text)
            self.assertEqual(a.scenario, scenario, text)

    def test_english_analysis_request_not_office(self):
        a = analyze("Make sense of the weekly report")
        self.assertNotEqual(a.intent, "office")
        self.assertEqual(a.scenario, "")

    def test_forced_scenario_via_api(self):
        result = enhance({"text": "帮我整理一份材料", "scenario": "email"})
        self.assertEqual(result["analysis"]["intent"], "office")
        self.assertEqual(result["analysis"]["scenario"], "email")
        self.assertEqual(result["analysis"]["scenario_label"], "邮件")
        self.assertIn("主题行", result["enhanced"])

    def test_invalid_scenario_is_ignored(self):
        result = enhance({"text": "写周报", "scenario": "bogus"})
        self.assertEqual(result["analysis"]["intent"], "office")
        self.assertEqual(result["analysis"]["scenario"], "weekly")

    def test_non_office_has_no_scenario_field(self):
        result = enhance({"text": "写个新能源汽车营销文案"})
        self.assertNotEqual(result["analysis"]["intent"], "office")
        self.assertNotIn("scenario", result["analysis"])


class OfficeAssetTestCase(unittest.TestCase):
    def test_every_scenario_has_complete_assets(self):
        self.assertEqual(set(OFFICE_SCENARIOS), set(OFFICE_TEMPLATES) - {"general"})
        for scenario in OFFICE_SCENARIOS:
            tpl = OFFICE_TEMPLATES[scenario]
            for field in TEMPLATE_FIELDS:
                self.assertIn(field, tpl, f"{scenario} 缺少 {field}")
            self.assertEqual(len(tpl["steps_zh"]), len(tpl["steps_en"]))
            self.assertGreaterEqual(len(tpl["steps_zh"]), 4)
            self.assertGreaterEqual(len(tpl["selfcheck_zh"]), 3)
            outline = OFFICE_OUTLINES[scenario]
            self.assertEqual(len(outline["zh"]), len(outline["en"]))
            self.assertGreaterEqual(len(outline["zh"]), 4)
            self.assertIn(scenario, OFFICE_SCENARIO_LABEL)
            self.assertIn(scenario, OFFICE_REQUIRED_SLOTS)

    def test_office_fallback_registered(self):
        self.assertIn("office", TEMPLATES)
        self.assertIn("office", OUTLINES)
        self.assertEqual(TEMPLATES["office"], OFFICE_TEMPLATES["general"])
        self.assertEqual(OUTLINES["office"], OFFICE_OUTLINES["general"])

    def test_required_slots_are_known(self):
        from engine.analyzer import SLOT_QUESTIONS
        for scenario, slots in OFFICE_REQUIRED_SLOTS.items():
            for slot in slots:
                self.assertIn(("zh", slot), SLOT_QUESTIONS, f"{scenario}/{slot} 缺中文追问")
                self.assertIn(("en", slot), SLOT_QUESTIONS, f"{scenario}/{slot} 缺英文追问")


class OfficeRenderTestCase(unittest.TestCase):
    def test_scenario_skeleton_is_used(self):
        expectations = {
            "写一封给客户的道歉邮件": ("email", "主题行"),
            "整理会议纪要": ("minutes", "会议信息"),
            "写本周周报": ("weekly", "已完成"),
            "写一份部门通知": ("notice", "主送对象"),
            "写一份季度汇报": ("report", "结论先行"),
            "做一份 PPT 大纲": ("presentation", "封面与总论点"),
        }
        for text, (scenario, token) in expectations.items():
            result = enhance({"text": text})
            self.assertEqual(result["analysis"]["scenario"], scenario, text)
            self.assertIn(token, result["enhanced"], text)

    def test_english_rendering_uses_english_outline(self):
        result = enhance({"text": "Write a weekly report with progress and risks"})
        self.assertIn("Completed", result["enhanced"])
        self.assertNotIn("已完成", result["enhanced"])

    def test_english_objective_has_no_double_article(self):
        result = enhance({"text": "Write an email to a client"})
        self.assertIn("draft a ready-to-send email", result["enhanced"])
        self.assertNotIn("a a ", result["enhanced"])

    def test_office_missing_slots_ask_for_facts_and_deadline(self):
        a = analyze("写周报")
        slots = {m["slot"] for m in a.missing}
        self.assertIn("facts", slots)
        self.assertIn("deadline", slots)

    def test_changes_carries_scenario_without_breaking_shape(self):
        result = enhance({"text": "写一封给客户的道歉邮件"})
        changes = result["changes"]
        self.assertEqual(set(changes), {"added_sections", "confirmed", "cleared_vague", "open_questions"})
        self.assertEqual(changes["confirmed"]["scenario"], "email")
        self.assertEqual(changes["confirmed"]["scenario_label"], "邮件")

    def test_stream_carries_scenario(self):
        events = list(stream({"text": "写周报", "scenario": "weekly"}, pace=0))
        analysis = next(data for name, data in events if name == "analysis")
        result = next(data for name, data in events if name == "result")
        self.assertEqual(analysis["scenario"], "weekly")
        self.assertEqual(result["analysis"]["scenario"], "weekly")
        self.assertEqual(result["changes"]["confirmed"]["scenario"], "weekly")


if __name__ == "__main__":
    unittest.main()
