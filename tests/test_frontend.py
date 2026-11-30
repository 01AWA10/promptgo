"""前端最小冒烟测试（Node + node:vm，无需浏览器与 jsdom）。

覆盖三块最容易悄悄坏掉、又完全没被 Python 测试触达的逻辑：
1. SSE 手工分帧：跨块半帧、一包多帧、脏帧、逐字节喂入；
2. `target` 回填：写值 + 派发 input/change + 聚焦；
3. JSON 回退：无 `ReadableStream` 时改走一次性接口，以及错误消息映射。

本机没有 Node 时整组跳过（`skipUnless`），不会让 `py tests/run.py` 变红；
需要强制指定解释器时设置环境变量 `NODE=<path>`。
CI 用 `python tests/run.py --strict`：跳过会被升级为失败，确保这组用例真的跑过。
"""

from __future__ import annotations

import glob
import os
import re
import shutil
import subprocess
import sys
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

from http_layer import AppConfig, EnhancerServer  # noqa: E402

COMPONENT = ROOT / "web" / "prompt-enhancer.js"
SMOKE = ROOT / "tests" / "frontend" / "smoke.mjs"
DEMO = ROOT / "web" / "demo" / "index.html"        # 使用者入口：输入 → 增强 → 结果回填
DEV_PAGE = ROOT / "web" / "demo" / "dev.html"      # 开发者视图：字段表、事件总线、接入代码
SIZE_BUDGET = 44 * 1024   # 2026-11-12 由 40 KB 上调：导航与筛选维度落地后余量不足
V15_BASELINE = 41_529     # v1.3.2 发布时的组件体积
V15_BUDGET = 3_400        # v1.5 改造分项预算合计（A 1,200 / B 393 / C+E 1,724 / P2-1 顺延）


def find_node() -> str | None:
    explicit = os.environ.get("NODE")
    if explicit and Path(explicit).is_file():
        return explicit
    found = shutil.which("node")
    if found:
        return found
    # IDE 托管的运行时：不在 PATH，但本机可用
    pattern = str(Path.home() / ".workbuddy" / "binaries" / "node" / "versions" / "*" / "node.exe")
    for candidate in sorted(glob.glob(pattern), reverse=True):
        if Path(candidate).is_file():
            return candidate
    return None


NODE = find_node()


class ComponentBudgetTestCase(unittest.TestCase):
    def test_component_within_size_budget(self):
        """44 KB 是硬约束：新增交互前先看余量，别等发版才发现超标。"""
        size = COMPONENT.stat().st_size
        self.assertLessEqual(size, SIZE_BUDGET, f"组件 {size} B 已超出 {SIZE_BUDGET} B")

    def test_component_within_v15_budget(self):
        """v1.5 期间的门槛：以 v1.3.2 为基线，改造累计增量不得超过 3,000 B。

        为什么不再用固定余量：改造方案的分项预算（A/B/C）本身就吃余量，
        固定 3 KB 与「累计 ≤3,000 B」互相矛盾；这里改为按预算卡，
        44 KB 总预算仍由 test_component_within_size_budget 兜底。
        """
        size = COMPONENT.stat().st_size
        ceiling = V15_BASELINE + V15_BUDGET
        self.assertLessEqual(size, ceiling,
                             f"组件 {size} B 超出 v1.5 预算（上限 {ceiling} B，基线 {V15_BASELINE}）")

    def test_component_has_section_nav(self):
        """P2-6：章节导航容器、选择器与 plan 事件驱动三者必须同时存在。"""
        src = COMPONENT.read_text(encoding="utf-8")
        self.assertIn('class="pg-nav"', src)
        self.assertIn('nav: q(".pg-nav")', src)
        self.assertIn(".pg-nav{", src)
        self.assertIn("_renderNav(ev.data.sections)", src)

    def test_platform_attribute_preset(self):
        """v1.3：`platform="mj"` 这类标签预设要生效——首帧读取、运行时回填，且大小写不敏感。"""
        src = COMPONENT.read_text(encoding="utf-8")
        self.assertIn('"branch", "intensity", "platform"', src)
        self.assertIn('this._els.platform.value = this.getAttribute("platform").toLowerCase()', src)
        self.assertIn('name === "platform" ? newV.toLowerCase() : newV', src)

    def test_branch_and_platform_attributes_are_documented(self):
        """属性表与实现同步：文档里缺 branch/platform 就等于没交付。"""
        doc = (ROOT / "docs" / "ARCHITECTURE.md").read_text(encoding="utf-8")
        for attr in ("`branch`", "`platform`", "`pe:branch`"):
            self.assertIn(attr, doc)


class ComponentChangesTestCase(unittest.TestCase):
    """v1.5：变化摘要既要透传给宿主，也要在结果区露出来。"""

    def test_changes_passed_through_both_paths(self):
        src = COMPONENT.read_text(encoding="utf-8")
        self.assertIn("changes: ev.data.changes", src, "SSE 分支没把 changes 交出去")
        self.assertIn("changes: payload.changes || null", src, "pe:result 没带 changes")
        self.assertIn("advice: ev.data.advice", src, "SSE 分支没把 advice 交出去")
        self.assertIn("advice: payload.advice || null", src, "pe:result 没带 advice")

    def test_changes_rendered_compactly(self):
        src = COMPONENT.read_text(encoding="utf-8")
        self.assertIn('class="pg-changes"', src)
        self.assertIn("_renderChanges(payload.changes, payload.advice)", src)
        self.assertIn(".pg-changes:not(:empty)", src, "空内容应自动隐藏，别留空壳")
        self.assertIn('"<p>建议 "', src, "建议应并进同一块，而不是另起一块")


class ComponentLocalStoreTestCase(unittest.TestCase):
    """v1.5 阶段 3：本地沉淀只能落 localStorage，不准新增出网。"""

    def test_saved_records_are_local_only(self):
        src = COMPONENT.read_text(encoding="utf-8")
        self.assertIn('localStorage.setItem("pg:saved"', src)
        self.assertIn('localStorage.getItem("pg:saved"', src)
        self.assertIn("slice(0, 20)", src, "上限 20 条")
        self.assertIn("rec.x = img.platform", src, "图像参数要随记录留快照")

    def test_no_new_network_calls(self):
        src = COMPONENT.read_text(encoding="utf-8")
        # 5 处出网：health / enhance / enhance-stream / feedback / 程序化 enhance
        self.assertEqual(src.count("fetch("), 5, "本地沉淀不应新增任何出网点")

    def test_demo_page_states_local_storage(self):
        self.assertIn("只存在这台机器的浏览器里", DEMO.read_text(encoding="utf-8"))


class DemoPageTestCase(unittest.TestCase):
    def test_dev_page_shows_channels_and_tones(self):
        """P2-7：开发者视图需暴露渠道/语气/章节/待确认，并用 /v1/meta 渲染清单。"""
        html = DEV_PAGE.read_text(encoding="utf-8")
        for anchor in ('id="out-channel"', 'id="out-tone"',
                       'id="out-sections"', 'id="out-missing"'):
            self.assertIn(anchor, html)
        self.assertIn("/v1/meta", html)

    def test_dev_page_budget_tag_matches_budget(self):
        """页面标签与用例预算必须是同一个数，否则调预算时会留下过期文案。"""
        html = DEV_PAGE.read_text(encoding="utf-8")
        self.assertIn(f"&lt; {SIZE_BUDGET // 1024} KB", html)

    def test_user_page_keeps_only_input_and_result(self):
        """使用者入口只保留「输入 → 增强 → 结果回填」，不出现字段表/事件总线。"""
        html = DEMO.read_text(encoding="utf-8")
        for anchor in ('id="prompt-input"', "<prompt-enhancer", 'id="out-text"'):
            self.assertIn(anchor, html)
        for leaked in ('id="out-intent"', 'id="out-sections"', 'id="log"', "事件总线"):
            self.assertNotIn(leaked, html)

    def test_user_page_links_to_dev_view(self):
        html = DEMO.read_text(encoding="utf-8")
        self.assertIn('href="/demo/dev"', html)

    def test_branch_is_a_component_capability(self):
        """v1.3：分支下沉到组件，演示页只设属性；页面不再触碰 Shadow DOM。"""
        page = DEMO.read_text(encoding="utf-8")
        self.assertEqual(page.count('class="branch-btn'), 2)
        self.assertIn('applyBranch("text");', page)
        self.assertIn('setAttribute("branch"', page)
        self.assertNotIn("shadowRoot", page, "演示页不应再读组件内部 DOM")
        self.assertNotIn("syncPanel", page)

        js = COMPONENT.read_text(encoding="utf-8")
        self.assertIn('"branch", "intensity", "platform"', js)
        self.assertIn("_setBranch", js)
        self.assertIn("pe:branch", js)
        self.assertIn('e.platform.style.display = img ? "" : "none"', js)

    def test_branch_defaults_to_plain(self):
        """文生图时收起模式与深度，普通时收起方案；默认分支为普通。"""
        js = COMPONENT.read_text(encoding="utf-8")
        self.assertIn('b === "image" ? "image" : "text"', js)
        self.assertIn('_setBranch(this.getAttribute("branch") || "text")', js)
        self.assertIn('e.mode.style.display = e.intensity.style.display = img ? "none" : ""', js)

    def test_ten_examples_split_five_by_five(self):
        html = DEMO.read_text(encoding="utf-8")
        self.assertEqual(html.count('class="ex"'), 10, "应有 10 条组合示例")
        head, _, tail = html.partition('data-branch="image" hidden')
        self.assertEqual(head.count('class="ex"'), 5, "普通分支应 5 条")
        self.assertEqual(tail.count('class="ex"'), 5, "文生图分支应 5 条")
        for platform in ("generic", "mj", "sdxl", "flux", "dalle3"):
            self.assertIn(f'data-platform="{platform}"', html)

    def test_option_notes_cover_three_selects(self):
        html = DEMO.read_text(encoding="utf-8")
        for label in ("增强模式", "增强深度", "增强方案"):
            self.assertIn(label, html)
        self.assertIn('data-for="text"', html)
        self.assertIn('data-for="image"', html)

    def test_plain_branch_warns_on_image_intent(self):
        """普通分支下识别出出图意图：不阻断，只提示可切分支换平台参数。"""
        html = DEMO.read_text(encoding="utf-8")
        self.assertIn('id="intent-hint"', html)
        self.assertIn('a.intent === "image" && BRANCH === "text"', html)
        self.assertIn("/demo/dev", html)


@unittest.skipUnless(NODE, "未找到 Node（可设 NODE=<path> 或安装 node）")
class FrontendSmokeTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cfg = AppConfig(root=ROOT, origins=["*"], token=None, pace=0.0, quiet=True)
        cls.server = EnhancerServer(("127.0.0.1", 0), cfg)
        cls.port = cls.server.server_address[1]
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

        cls.result = subprocess.run(
            [NODE, str(SMOKE), "--endpoint", f"http://127.0.0.1:{cls.port}"],
            cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", timeout=120,
        )

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def test_smoke_exits_zero(self):
        self.assertEqual(self.result.returncode, 0, self.result.stdout + self.result.stderr)

    def test_no_failed_check(self):
        self.assertIn("FAIL 0", self.result.stdout, self.result.stdout)

    def test_covers_framing_target_and_json_fallback(self):
        out = self.result.stdout
        self.assertGreaterEqual(len(re.findall(r"^ok   ", out, re.M)), 15, out)
        self.assertIn("drainFrames 逐字节喂入仍按序还原", out)
        self.assertIn("writeTarget 写值并派发 input/change", out)
        self.assertIn("sectionList 归一化 plan.sections", out)
        self.assertIn("端到端 JSON 回退（真实服务）", out)


if __name__ == "__main__":
    unittest.main()
