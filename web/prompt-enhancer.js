/*!
 * PromptGo · 可嵌入的离线提示词增强组件
 * 单文件、零依赖、Shadow DOM 隔离。ES2020+。
 * 用法：
 *   <script src="http://127.0.0.1:7317/prompt-enhancer.js" defer></script>
 *   <prompt-enhancer target="#my-input" mode="struct" layout="bubble"></prompt-enhancer>
 */
(function () {
  "use strict";

  if (window.customElements && window.customElements.get("prompt-enhancer")) return;

  var VERSION = "1.5.0-alpha";
  var DEFAULT_PORT = 7317;
  var SELF_SCRIPT = document.currentScript;

  /* 工具 */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function inlineMd(s) {
    return s
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>");
  }

  /* 极简 Markdown：只支持本工具产出的语法，不引第三方解析器 */
  function renderMd(src) {
    var lines = esc(src).split("\n");
    var html = "";
    var list = null;
    var inFence = false;
    var fenceBuf = [];

    function closeList() {
      if (list) { html += "</" + list + ">"; list = null; }
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].replace(/\s+$/, "");
      var m;

      if (/^```/.test(line.trim())) {
        if (inFence) {
          html += '<pre class="pg-pre">' + fenceBuf.join("\n") + "</pre>";
          fenceBuf = [];
          inFence = false;
        } else {
          closeList();
          inFence = true;
        }
        continue;
      }
      if (inFence) { fenceBuf.push(lines[i]); continue; }

      if (!line.trim()) { closeList(); continue; }

      if ((m = line.match(/^###\s+(.*)$/))) { closeList(); html += "<h5>" + inlineMd(m[1]) + "</h5>"; continue; }
      if ((m = line.match(/^##\s+(.*)$/))) { closeList(); html += "<h4>" + inlineMd(m[1]) + "</h4>"; continue; }
      if ((m = line.match(/^#\s+(.*)$/))) { closeList(); html += "<h3>" + inlineMd(m[1]) + "</h3>"; continue; }

      if ((m = line.match(/^[-*]\s+\[\s?\]\s*(.*)$/))) {
        if (list !== "ul") { closeList(); html += "<ul>"; list = "ul"; }
        html += '<li class="pg-check"><i></i><span>' + inlineMd(m[1]) + "</span></li>";
        continue;
      }
      if ((m = line.match(/^[-*]\s+(.*)$/))) {
        if (list !== "ul") { closeList(); html += "<ul>"; list = "ul"; }
        html += "<li>" + inlineMd(m[1]) + "</li>";
        continue;
      }
      if ((m = line.match(/^\d+[.)]\s+(.*)$/))) {
        if (list !== "ol") { closeList(); html += "<ol>"; list = "ol"; }
        html += "<li>" + inlineMd(m[1]) + "</li>";
        continue;
      }
      closeList();
      html += "<p>" + inlineMd(line) + "</p>";
    }
    closeList();
    if (inFence && fenceBuf.length) html += '<pre class="pg-pre">' + fenceBuf.join("\n") + "</pre>";
    return html;
  }

  function parseFrame(frame) {
    var event = "message";
    var data = [];
    frame.split("\n").forEach(function (line) {
      if (line.indexOf("event:") === 0) event = line.slice(6).trim();
      else if (line.indexOf("data:") === 0) data.push(line.slice(5).trim());
    });
    if (!data.length) return null;
    try { return { event: event, data: JSON.parse(data.join("\n")) }; }
    catch (e) { return null; }
  }

  /* SSE 分帧：把新到的文本并入缓冲，切出所有完整帧（以 \n\n 结尾）。
     返回 events（已解析）与 rest（半帧残留），纯函数，便于单测。 */
  function drainFrames(buffer, chunk) {
    var text = buffer + (chunk || "");
    var events = [];
    var idx;
    while ((idx = text.indexOf("\n\n")) >= 0) {
      var ev = parseFrame(text.slice(0, idx));
      text = text.slice(idx + 2);
      if (ev) events.push(ev);
    }
    return { events: events, rest: text };
  }

  /* 回填目标框：写值并派发 input/change，React/Vue 受控组件才能感知 */
  function writeTarget(el, text) {
    el.value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    if (el.focus) el.focus();
    return true;
  }

  /* 响应体能否流式读取，否则回退 JSON */
  function supportsStream(res) {
    return !!(res && res.body && res.body.getReader);
  }

  /* 非 2xx / 非 JSON / ok:false 一律转成可读错误 */
  async function readJSONResponse(res) {
    var data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error && data.error.message) || ("服务返回 " + res.status));
    }
    return data;
  }

  /* truncated 统计汇总成「另有 N 项未展示」 */
  function droppedCount(a) {
    var t = (a && a.truncated) || {};
    return (t.channel || 0) + (t.tone || 0);
  }

  /* plan.sections 与 JSON blocks 形状不同，统一成 {key,title} */
  function sectionList(src) {
    return (src || []).filter(function (s) { return s && s.title; })
      .map(function (s) { return { key: String(s.key || s.title), title: String(s.title) }; });
  }

  function detectEndpoint(el) {
    var explicit = el.getAttribute("endpoint");
    if (explicit) return explicit.replace(/\/$/, "");
    try {
      var stored = localStorage.getItem("pg:endpoint");
      if (stored) return stored.replace(/\/$/, "");
    } catch (e) { /* 隐私模式 */ }
    if (SELF_SCRIPT && SELF_SCRIPT.src) {
      try { return new URL(SELF_SCRIPT.src).origin; } catch (e) { /* noop */ }
    }
    return "http://127.0.0.1:" + DEFAULT_PORT;
  }

  /* 样式 */
  var CSS = `
  :host{all:initial;--pg-accent:#4f46e5;--pg-bg:#fff;--pg-bg-2:#f7f8fc;--pg-fg:#14161f;--pg-fg-2:#5b6178;--pg-line:#e6e8f0;--pg-ok:#059669;--pg-warn:#d97706;--pg-bad:#dc2626;--pg-radius:16px;--pg-bd:1px solid var(--pg-line);--pg-shadow:0 18px 48px #14161f2e,0 2px 8px #14161f14;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:var(--pg-fg);display:block;contain:layout style}
  @media (prefers-color-scheme:dark){:host{--pg-bg:#171a24;--pg-bg-2:#1e2230;--pg-fg:#eef0f7;--pg-fg-2:#9aa2ba;--pg-line:#2b3040;--pg-shadow:0 18px 48px #00000080,0 2px 8px #0000004d}}
  :host([theme="dark"]){--pg-bg:#171a24;--pg-bg-2:#1e2230;--pg-fg:#eef0f7;--pg-fg-2:#9aa2ba;--pg-line:#2b3040;--pg-shadow:0 18px 48px #00000080}
  *{box-sizing:border-box}
  button,select,textarea{font:inherit;color:inherit}
  button{cursor:pointer;border:0;background:none}
  .pg-bubble{position:fixed;right:24px;bottom:24px;z-index:var(--pg-z,2147483000);display:flex;align-items:center;gap:8px;padding:12px 18px;border-radius:999px;color:#fff;font-weight:600;letter-spacing:.2px;background:var(--pg-accent);box-shadow:0 10px 26px #4f46e561;transition:transform .18s,box-shadow .18s}
  .pg-bubble:hover{transform:translateY(-2px);box-shadow:0 14px 32px #4f46e575}
  .pg-bubble:active{transform:scale(.98)}
  .pg-bubble svg{width:17px;height:17px}
  :host([position="left"]) .pg-bubble{right:auto;left:24px}
  .pg-bubble[hidden]{display:none}
  .pg-panel{position:fixed;right:24px;bottom:88px;z-index:var(--pg-z,2147483000);width:min(392px,calc(100vw - 32px));max-height:min(688px,calc(100vh - 120px));display:flex;flex-direction:column;background:var(--pg-bg);border:var(--pg-bd);border-radius:var(--pg-radius);box-shadow:var(--pg-shadow);overflow:hidden;opacity:0;transform:translateY(12px) scale(.98);pointer-events:none;transition:opacity .2s,transform .2s}
  :host([open]) .pg-panel{opacity:1;transform:none;pointer-events:auto}
  :host([position="left"]) .pg-panel{right:auto;left:24px}
  :host([layout="inline"]) .pg-panel{position:static;opacity:1;transform:none;pointer-events:auto;width:100%;max-height:none;box-shadow:none}
  :host([layout="inline"]) .pg-bubble{display:none}
  .pg-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:var(--pg-bd);background:var(--pg-bg-2)}
  .pg-title{font-weight:600;font-size:13.5px;display:flex;align-items:center;gap:7px}
  .pg-dot{width:7px;height:7px;border-radius:50%;background:var(--pg-fg-2);flex:none}
  .pg-dot.ok{background:var(--pg-ok);box-shadow:0 0 0 3px #05966929}
  .pg-dot.bad{background:var(--pg-bad);box-shadow:0 0 0 3px #dc262629}
  .pg-dot.busy{background:var(--pg-accent);animation:pg-pulse 1s infinite}
  @keyframes pg-pulse{0%,100%{opacity:1}50%{opacity:.35}}
  .pg-spacer{flex:1}
  .pg-ver{font-size:11px;color:var(--pg-fg-2)}
  .pg-icon-btn{width:26px;height:26px;border-radius:8px;display:grid;place-items:center;color:var(--pg-fg-2)}
  .pg-icon-btn:hover{background:var(--pg-line);color:var(--pg-fg)}
  .pg-icon-btn svg{width:14px;height:14px}

  .pg-body{padding:12px 14px;overflow-y:auto;overscroll-behavior:contain;flex:1;min-height:0}
  .pg-label{font-size:11.5px;font-weight:600;letter-spacing:.4px;text-transform:uppercase;color:var(--pg-fg-2);margin:2px 0 6px}
  .pg-input{width:100%;min-height:84px;max-height:180px;resize:vertical;padding:10px 12px;border:var(--pg-bd);border-radius:10px;background:var(--pg-bg);font-size:13.5px;line-height:1.6;outline:none}
  .pg-input:focus{border-color:var(--pg-accent);box-shadow:0 0 0 3px #4f46e51f}
  .pg-input::placeholder{opacity:.6}
  .pg-row{display:flex;gap:8px;margin-top:10px;align-items:center}
  .pg-row-mt{margin-top:12px}
  .pg-branch{display:inline-flex;padding:2px;margin:10px 0 0;border:var(--pg-bd);border-radius:9px}
  .pg-branch-btn{border:0;background:transparent;color:var(--pg-fg-2);font:inherit;font-size:12px;padding:4px 14px;border-radius:7px;cursor:pointer}
  .pg-branch-btn[aria-pressed="true"]{background:var(--pg-accent);color:#fff;font-weight:600}
  .pg-select{flex:1;min-width:0;padding:7px 9px;border:var(--pg-bd);border-radius:9px;background:var(--pg-bg);font-size:12.5px;outline:none}
  .pg-select:focus{border-color:var(--pg-accent)}
  .pg-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:8px 14px;border-radius:9px;font-size:13px;font-weight:600;background:var(--pg-bg-2);color:var(--pg-fg);border:var(--pg-bd);white-space:nowrap}
  .pg-btn:hover{filter:brightness(.97)}
  .pg-btn.primary{background:var(--pg-accent);color:#fff;border-color:transparent;box-shadow:0 4px 14px #4f46e54d;flex:1}
  .pg-btn.primary[disabled]{box-shadow:none}
  .pg-btn svg{width:14px;height:14px}
  .pg-btn[disabled]{opacity:.45;cursor:not-allowed}
  .pg-btn.ghost{border-color:transparent;background:transparent;color:var(--pg-fg-2)}
  .pg-btn.ghost:hover{background:var(--pg-bg-2);color:var(--pg-fg)}

  .pg-chips{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 2px}
  .pg-changes{display:none;margin:4px 0 0;font-size:11.5px;line-height:1.7;color:var(--pg-fg-2)}
  .pg-changes:not(:empty){display:block}
  .pg-changes p{margin:0}
  .pg-saved{margin:4px 0 0;font-size:11.5px;color:var(--pg-fg-2)}
  .pg-chip{font-size:11.5px;padding:3px 9px;border-radius:999px;background:var(--pg-bg-2);border:var(--pg-bd);color:var(--pg-fg-2)}
  .pg-chip b{color:var(--pg-fg);font-weight:600}
  .pg-chip.warn{color:var(--pg-warn);border-color:#d977064d;background:#d9770614}
  .pg-result{margin-top:12px;border:var(--pg-bd);border-radius:12px;background:var(--pg-bg-2);overflow:hidden;display:none}
  .pg-result.show{display:block}
  .pg-result-head{display:flex;align-items:center;gap:6px;padding:7px 10px;border-bottom:var(--pg-bd);font-size:11.5px;font-weight:600;letter-spacing:.4px;text-transform:uppercase;color:var(--pg-fg-2)}
  .pg-nav{display:flex;flex-wrap:wrap;gap:4px;padding:7px 10px;border-bottom:var(--pg-bd);background:var(--pg-bg)}
  .pg-nav[hidden]{display:none}
  .pg-nav button{padding:2px 8px;font-size:11px}
  .pg-nav button:hover{border-color:var(--pg-accent);color:var(--pg-accent)}
  .pg-md{padding:10px 12px;max-height:260px;overflow-y:auto;font-size:13px;line-height:1.68}
  :host([layout="inline"]) .pg-md{max-height:none}
  .pg-md h3,.pg-md h4,.pg-md h5{margin:10px 0 4px;font-size:13px;font-weight:700}
  .pg-md h3{font-size:14px}
  .pg-md h4{color:var(--pg-accent)}
  .pg-md h4:first-child,.pg-md h3:first-child{margin-top:0}
  .pg-md p{margin:0 0 6px}
  .pg-md ul,.pg-md ol{margin:0 0 8px;padding-left:18px}
  .pg-md li{margin:2px 0}
  .pg-md li.pg-check{list-style:none;display:flex;gap:7px;align-items:flex-start;margin-left:-14px}
  .pg-md li.pg-check i{width:12px;height:12px;margin-top:4px;border:1.5px solid var(--pg-line);border-radius:3px;flex:none}
  .pg-md code{background:#4f46e51a;color:var(--pg-accent);padding:1px 4px;border-radius:4px;font-size:12px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
  .pg-md .pg-pre{background:var(--pg-bg);border:var(--pg-bd);border-radius:8px;padding:8px 10px;overflow-x:auto;font-size:12px;margin:0 0 8px}
  .pg-md strong{font-weight:600}
  .pg-caret{display:inline-block;width:2px;height:13px;background:var(--pg-accent);vertical-align:-2px}

  .pg-score{padding:8px 12px;border-top:1px solid var(--pg-line);display:none;font-size:11.5px;color:var(--pg-fg-2)}
  .pg-score.show{display:block}
  .pg-score summary{cursor:pointer;color:var(--pg-accent);font-size:11.5px;margin-top:6px}
  .pg-score p{display:flex;align-items:center;gap:8px;margin:4px 0}
  .pg-score p span{flex:0 0 56px}
  .pg-score meter{flex:1;height:5px;border:0;background:var(--pg-line)}
  .pg-score em{font-style:normal;font-weight:600;color:var(--pg-fg);min-width:22px;text-align:right}
  .pg-foot{display:flex;gap:8px;padding:10px 14px;border-top:1px solid var(--pg-line);background:var(--pg-bg-2)}
  .pg-note{font-size:11.5px;color:var(--pg-fg-2);padding:8px 10px;border-radius:9px;background:var(--pg-bg-2);border:1px dashed var(--pg-line);display:none;margin-top:10px}
  .pg-note.show{display:block}
  .pg-note code{background:#4f46e51a;padding:1px 5px;border-radius:4px;font-family:ui-monospace,monospace;font-size:11.5px}
  .pg-note.err{border-style:solid;border-color:#dc262659;color:var(--pg-bad);background:#dc26260f}
  .pg-toast{position:absolute;left:50%;bottom:14px;transform:translate(-50%,8px);background:var(--pg-fg);color:var(--pg-bg);font-size:12px;padding:6px 12px;border-radius:999px;opacity:0;pointer-events:none;transition:all .22s;z-index:5}
  .pg-toast.show{opacity:1;transform:translate(-50%,0)}
  .pg-loading{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--pg-fg-2)}
  .pg-loading i{width:13px;height:13px;border:2px solid var(--pg-line);border-top-color:var(--pg-accent);border-radius:50%;animation:pg-spin .7s linear infinite}
  @keyframes pg-spin{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
  `;

  /* 组件 */
  class PromptEnhancer extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._state = { status: "idle", result: null, analysis: null, score: null, text: "" };
      this._health = null;
      this._abort = null;
      this._toastTimer = null;
    }

    /* 生命周期 */
    connectedCallback() {
      if (this._built) return;
      this._built = true;
      this.endpoint = detectEndpoint(this);
      this._build();
      this._bind();
      this._restoreDraft();
      if (this.hasAttribute("open")) this.open();
      this._checkHealth();
    }

    disconnectedCallback() {
      if (this._abort) this._abort.abort();
      if (this._docKey) document.removeEventListener("keydown", this._docKey);
    }

    static get observedAttributes() {
      return ["open", "mode", "theme", "branch", "intensity", "platform"];
    }

    attributeChangedCallback(name, oldV, newV) {
      if (!this._built) return;
      if (name === "open") {
        var panel = this.shadowRoot && this.shadowRoot.querySelector(".pg-panel");
        if (panel) panel.setAttribute("aria-hidden", newV === null ? "true" : "false");
        return;
      }
      if (name === "branch") return this._setBranch(newV || "text");
      var sel = this._els && this._els[name];
      if (sel && newV) sel.value = name === "platform" ? newV.toLowerCase() : newV;
    }

    /** 分支只改「哪些选项可见」：出图时模式与深度不参与生成（引擎走单段提示词），收起以免误导。 */
    _setBranch(b) {
      var e = this._els;
      this._branch = b === "image" ? "image" : "text";
      if (!e || !e.branch) return;
      var img = this._branch === "image";
      var btns = e.branch.querySelectorAll(".pg-branch-btn");
      for (var i = 0; i < btns.length; i++) {
        btns[i].setAttribute("aria-pressed",
          btns[i].getAttribute("data-branch") === this._branch ? "true" : "false");
      }
      e.mode.style.display = e.intensity.style.display = img ? "none" : "";
      e.platform.style.display = img ? "" : "none";
    }

    /* 构建 DOM */
    _build() {
      var root = this.shadowRoot;
      var style = document.createElement("style");
      style.textContent = CSS;
      root.appendChild(style);

      var wrap = document.createElement("div");
      wrap.className = "pg-root";
      wrap.innerHTML = [
        '<button class="pg-bubble" type="button" title="提示词增强">',
        '  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v3M12 18v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M3 12h3M18 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/><circle cx="12" cy="12" r="3.2"/></svg>',
        "  <span>" + esc(this.getAttribute("label") || "提示词增强") + "</span>",
        "</button>",
        '<section class="pg-panel" role="dialog" aria-label="提示词增强" aria-hidden="true">',
        '  <header class="pg-head">',
        '    <span class="pg-title"><span class="pg-dot"></span>PromptGo</span>',
        '    <span class="pg-spacer"></span>',
        '    <span class="pg-ver">v' + VERSION + "</span>",
        '    <button class="pg-icon-btn pg-clear" type="button" title="清空">',
        '      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
        "    </button>",
        '    <button class="pg-icon-btn pg-close" type="button" title="收起 (Esc)">',
        '      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>',
        "    </button>",
        "  </header>",
        '  <div class="pg-body">',
        '    <div class="pg-label">原始需求</div>',
        '    <textarea class="pg-input" placeholder="用一句话描述你要做什么，越具体越好&#10;例如：写一条新能源车企的小红书文案"></textarea>',
        '    <div class="pg-note pg-health"></div>',
        '    <div class="pg-branch" role="group" aria-label="任务类型">',
        '      <button class="pg-branch-btn" type="button" data-branch="text" aria-pressed="true">普通</button>',
        '      <button class="pg-branch-btn" type="button" data-branch="image" aria-pressed="false">文生图</button>',
        "    </div>",
        '    <div class="pg-row">',
        '      <select class="pg-select pg-mode" title="增强模式">',
        '        <option value="struct">结构化</option><option value="concise">精简</option>',
        '        <option value="creative">创意</option><option value="academic">学术</option>',
        '        <option value="code">代码</option><option value="agent">智能体</option>',
        "      </select>",
        '      <select class="pg-select pg-intensity" title="增强深度">',
        '        <option value="light">轻量</option><option value="standard" selected>标准</option>',
        '        <option value="deep">深度</option>',
        "      </select>",
        '      <select class="pg-select pg-platform" title="目标平台方言">',
        '        <option value="generic" selected>通用</option><option value="mj">MJ</option>',
        '        <option value="sdxl">SDXL</option><option value="flux">Flux</option>',
        '        <option value="dalle3">DALL·E 3</option>',
        "      </select>",
        "    </div>",
        '    <div class="pg-chips"></div>',
        '    <div class="pg-changes"></div>',
        '    <details class="pg-saved"></details>',
        '    <div class="pg-row pg-row-mt">',
        '      <button class="pg-btn primary pg-run" type="button">',
        '        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
        "        <span>增强 (Ctrl+Enter)</span>",
        "      </button>",
        "    </div>",
        '    <div class="pg-result">',
        '      <div class="pg-result-head"><span class="pg-result-title">增强结果</span><span class="pg-spacer"></span><span class="pg-len"></span></div>',
        '      <div class="pg-nav" hidden></div>',
        '      <div class="pg-md"></div>',
        '      <div class="pg-score"></div>',
        "    </div>",
        "  </div>",
        '  <footer class="pg-foot">',
        '    <button class="pg-btn pg-copy" type="button" disabled>复制</button>',
        '    <button class="pg-btn pg-replace" type="button" disabled>替换原文</button>',
        '    <span class="pg-spacer"></span>',
        '    <button class="pg-btn ghost pg-vote-up" type="button" hidden title="结果有用">有用</button>',
        '    <button class="pg-btn ghost pg-vote-down" type="button" hidden title="结果没用">没用</button>',
        '    <button class="pg-btn ghost pg-retry" type="button" title="重新生成">重试</button>',
        "  </footer>",
        '  <div class="pg-toast"></div>',
        "</section>"
      ].join("");
      root.appendChild(wrap);

      var q = root.querySelector.bind(root);
      this._els = {
        bubble: q(".pg-bubble"),
        panel: q(".pg-panel"),
        body: q(".pg-body"),
        input: q(".pg-input"),
        branch: q(".pg-branch"),
        mode: q(".pg-mode"),
        intensity: q(".pg-intensity"),
        platform: q(".pg-platform"),
        voteUp: q(".pg-vote-up"),
        voteDown: q(".pg-vote-down"),
        run: q(".pg-run"),
        chips: q(".pg-chips"),
        changes: q(".pg-changes"),
        saved: q(".pg-saved"),
        result: q(".pg-result"),
        resultTitle: q(".pg-result-title"),
        len: q(".pg-len"),
        nav: q(".pg-nav"),
        md: q(".pg-md"),
        score: q(".pg-score"),
        copy: q(".pg-copy"),
        replace: q(".pg-replace"),
        retry: q(".pg-retry"),
        close: q(".pg-close"),
        clear: q(".pg-clear"),
        dot: q(".pg-dot"),
        toast: q(".pg-toast"),
        health: q(".pg-health")
      };

      if (this.getAttribute("mode")) this._els.mode.value = this.getAttribute("mode");
      if (this.getAttribute("intensity")) this._els.intensity.value = this.getAttribute("intensity");
      if (this.getAttribute("platform")) {
        this._els.platform.value = this.getAttribute("platform").toLowerCase();
      }
      this._setBranch(this.getAttribute("branch") || "text");
      this._renderSaved();
      if (this.getAttribute("z")) this.style.setProperty("--pg-z", this.getAttribute("z"));
      if (this.hasAttribute("layout") === false) this.setAttribute("layout", "bubble");

      var ph = this.getAttribute("placeholder");
      if (ph) this._els.input.placeholder = ph;
    }

    /* 事件 */
    _bind() {
      var self = this;
      var e = this._els;

      e.bubble.addEventListener("click", function () { self.open(); });
      e.close.addEventListener("click", function () { self.close(); });
      e.clear.addEventListener("click", function () { self._reset(); });

      e.saved.addEventListener("click", function (ev) {
        var a = ev.target.closest("a");
        if (!a) return;
        ev.preventDefault();
        var rec = self._saved()[Number(a.getAttribute("data-i"))];
        if (rec) {                 // 再编辑：把原文放回输入框，改完再增强
          e.input.value = rec.t || "";
          e.input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });

      e.branch.addEventListener("click", function (ev) {
        var btn = ev.target.closest(".pg-branch-btn");
        if (!btn) return;
        self.setAttribute("branch", btn.getAttribute("data-branch"));   // 经 observedAttributes 落到 _setBranch
        self.dispatchEvent(new CustomEvent("pe:branch",
          { bubbles: true, detail: { branch: self._branch } }));
      });

      e.run.addEventListener("click", function () { self.enhance(); });
      e.retry.addEventListener("click", function () { self._feedback("retry", {}); self.enhance(); });
      e.copy.addEventListener("click", function () { self._copy(); });
      e.replace.addEventListener("click", function () { self._replace(); });
      e.voteUp.addEventListener("click", function () { self._vote(true); });
      e.voteDown.addEventListener("click", function () { self._vote(false); });

      e.input.addEventListener("keydown", function (ev) {
        if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") { ev.preventDefault(); self.enhance(); }
      });

      this.shadowRoot.addEventListener("keydown", function (ev) {
        if (ev.key === "Escape") { self.close(); }
      });

      this._els.input.addEventListener("input", function () {
        clearTimeout(self._draftTimer);
        self._draftTimer = setTimeout(function () { self._persistDraft(); }, 400);
      });

      document.addEventListener("keydown", this._docKey = function (ev) {
        if (ev.key === "Escape" && self.hasAttribute("open")) self.close();
      });
    }

    /* 公开 API */
    open() {
      if (this.getAttribute("layout") === "inline") return;
      this.setAttribute("open", "");
      this._els.panel.setAttribute("aria-hidden", "false");
      this._pullFromTarget();
      this._checkHealth();
      this._emit("pe:open", {});
      var self = this;
      requestAnimationFrame(function () { self._els.input.focus(); });
    }

    close() {
      this.removeAttribute("open");
      this._els.panel.setAttribute("aria-hidden", "true");
      this._emit("pe:close", {});
    }

    toggle() { this.hasAttribute("open") ? this.close() : this.open(); }

    get value() { return this._els ? this._els.input.value : ""; }

    set value(v) { if (this._els) this._els.input.value = v; }

    /* 采集 */
    _targetEl() {
      var sel = this.getAttribute("target");
      if (!sel) return null;
      try { return document.querySelector(sel); } catch (err) { return null; }
    }

    _pullFromTarget() {
      var t = this._targetEl();
      if (t && typeof t.value === "string" && t.value.trim() && !this._els.input.value.trim()) {
        this._els.input.value = t.value;
      }
    }

    _persistDraft() {
      try { localStorage.setItem("pg:draft", this._els.input.value); } catch (e) { /* noop */ }
    }

    _restoreDraft() {
      try {
        var d = localStorage.getItem("pg:draft");
        if (d && !this._els.input.value) this._els.input.value = d;
      } catch (e) { /* noop */ }
    }

    /* 健康检查 */
    _checkHealth() {
      var self = this;
      var headers = {};
      var token = this.getAttribute("token");
      if (token) headers["X-PE-Token"] = token;
      fetch(this.endpoint + "/v1/health", { headers: headers })
        .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error("HTTP " + r.status)); })
        .then(function (data) {
          self._health = data;
          self._setDot("ok");
          self._els.health.classList.remove("show", "err");
        })
        .catch(function () {
          self._health = null;
          self._setDot("bad");
          self._els.health.classList.add("show", "err");
          self._els.health.innerHTML =
            "未连接到本地服务 <code>" + esc(self.endpoint) + "</code><br><code>python server/app.py</code>";
        });
    }

    _setDot(kind) {
      this._els.dot.className = "pg-dot" + (kind ? " " + kind : "");
    }

    /* 核心流程 */
    async _requestJSON(payload, headers) {
      var res = await fetch(this.endpoint + "/v1/enhance", {
        method: "POST",
        headers: headers,
        body: JSON.stringify(payload),
        signal: this._abort.signal
      });
      return readJSONResponse(res);
    }

    async enhance() {
      var self = this;
      var text = this._els.input.value.trim() || (this._targetEl() || {}).value || "";
      text = (text || "").trim();

      if (!text) { this._toast("请先输入需求"); this._els.input.focus(); return; }
      var truncated = text.length > 8000;
      if (truncated) { text = text.slice(0, 8000); }

      this._state.status = "loading";
      this._setDot("busy");
      this._els.run.disabled = true;
      this._els.run.querySelector("span").textContent = "增强中…";
      this._els.chips.innerHTML = "";
      this._renderNav(null);
      this._els.result.classList.add("show");
      this._els.score.classList.remove("show");
      this._els.resultTitle.textContent = "增强中";
      this._els.len.textContent = "";
      this._els.md.innerHTML = '<div class="pg-loading"><i></i><span>解析意图与约束…</span></div>';
      this._els.copy.disabled = true;
      this._els.replace.disabled = true;

      var payload = {
        text: text,
        mode: this._els.mode.value,
        intensity: this._els.intensity.value,
        lang: this.getAttribute("lang") || "auto",
        platform: this._els.platform.value,
        format: "markdown"
      };

      var headers = { "Content-Type": "application/json" };
      var token = this.getAttribute("token");
      if (token) headers["X-PE-Token"] = token;

      var started = performance.now();
      var acc = "";
      if (truncated) this._toast("输入超过 8000 字，已截断");

      if (this._abort) this._abort.abort();
      this._abort = new AbortController();

      try {
        var res = await fetch(this.endpoint + "/v1/enhance/stream", {
          method: "POST",
          headers: headers,
          body: JSON.stringify(payload),
          signal: this._abort.signal
        });
        if (!res.ok) {
          var detail = "";
          try { var err = await res.json(); detail = err.error ? err.error.message : ""; } catch (e2) { /* noop */ }
          throw new Error(detail || ("服务返回 " + res.status));
        }
        if (!supportsStream(res)) {
          // 不支持流式响应体的浏览器：回退到一次性 JSON 接口
          // （不能对 SSE 响应调用 res.json()，那会直接抛出解析错误）
          var full = await this._requestJSON(payload, headers);
          this._applyResult(full, performance.now() - started);
          return;
        }

        var reader = res.body.getReader();
        var decoder = new TextDecoder("utf-8");
        var buffer = "";
        this._paint = null;
        var flush = function () {
          if (self._paint) return;
          self._paint = requestAnimationFrame(function () {
            self._paint = null;
            if (self._state.status !== "loading") return;
            self._els.md.innerHTML = renderMd(acc) + '<span class="pg-caret"></span>';
            self._els.md.scrollTop = self._els.md.scrollHeight;
          });
        };

        while (true) {
          var step = await reader.read();
          if (step.done) break;
          var drained = drainFrames(buffer, decoder.decode(step.value, { stream: true }));
          buffer = drained.rest;
          for (var f = 0; f < drained.events.length; f++) {
            var ev = drained.events[f];
            if (ev.event === "chunk") {
              acc += ev.data.delta || "";
              flush();
            } else if (ev.event === "analysis") {
              this._renderChips(ev.data);
            } else if (ev.event === "plan") {
              this._els.resultTitle.textContent = "增强结果 · " + (ev.data.mode_label || "");
              this._renderNav(ev.data.sections);
            } else if (ev.event === "result") {
              this._applyResult({ ok: true, enhanced: ev.data.enhanced, score: ev.data.score,
                analysis: ev.data.analysis, changes: ev.data.changes,
                advice: ev.data.advice }, performance.now() - started);
            } else if (ev.event === "error") {
              throw new Error(ev.data.message || ev.data.code || "增强失败");
            }
          }
        }
      } catch (err) {
        if (err && err.name === "AbortError") return;
        this._setDot("bad");
        this._els.result.classList.remove("show");
        this._els.health.classList.add("show", "err");
        this._els.health.innerHTML = "调用失败：" + esc(err.message || String(err)) +
          "<br>请确认本地服务已启动 <code>" + esc(this.endpoint) + "</code>";
        this._emit("pe:error", { message: err.message });
      } finally {
        this._state.status = "idle";
        this._els.run.disabled = false;
        this._els.run.querySelector("span").textContent = "增强 (Ctrl+Enter)";
      }
    }

    _applyResult(payload, elapsed) {
      var enhanced = payload.enhanced || "";
      if (this._paint) {               // 取消尚未执行的增量绘制，避免覆盖最终结果
        cancelAnimationFrame(this._paint);
        this._paint = null;
      }
      this._state.result = enhanced;
      if (payload.blocks) this._renderNav(payload.blocks);   // JSON 回退路径没有 plan 事件
      this._els.md.innerHTML = renderMd(enhanced);
      this._els.md.scrollTop = 0;
      this._els.resultTitle.textContent = "增强结果";
      this._els.len.textContent = enhanced.length + " 字";
      this._els.copy.disabled = false;
      this._els.replace.disabled = !this._targetEl();
      this._els.voteUp.hidden = false;
      this._els.voteDown.hidden = false;
      this._state.intent = (payload.analysis || {}).intent || null;
      this._setDot("ok");

      if (payload.analysis) this._renderChips(payload.analysis);
      this._renderChanges(payload.changes, payload.advice);
      if (payload.score) this._renderScore(payload.score);
      this._save(payload);
      this._feedback("enhance", {});
      if (this._health) {
        this._els.health.classList.remove("show", "err");
      }

      this._emit("pe:result", {
        original: this._els.input.value,
        enhanced: enhanced,
        analysis: payload.analysis || null,
        score: payload.score || null,
        changes: payload.changes || null,
        advice: payload.advice || null,
        sections: this._sections || [],
        elapsed_ms: elapsed ? Math.round(elapsed) : null
      });
    }

    /* 章节导航 */
    /* 正文只由 sections 拼成，故按下标定位 */
    _renderNav(src) {
      var list = sectionList(src);
      var nav = this._els.nav;
      var self = this;
      this._sections = list;
      nav.innerHTML = "";
      nav.hidden = !list.length;
      list.forEach(function (s, i) {
        var b = document.createElement("button");
        b.className = "pg-chip";
        b.textContent = s.title;
        b.onclick = function () {
          var h = self._els.md.querySelectorAll("h3,h4,h5")[i];
          if (h) self._els.md.scrollTop += h.getBoundingClientRect().top
            - self._els.md.getBoundingClientRect().top - 6;
        };
        nav.appendChild(b);
      });
    }

    _renderChips(a) {
      if (!a) return;
      var chips = [];
      var chip = '<span class="pg-chip">';
      if (a.intent_label) chips.push(chip + "意图 <b>" + esc(a.intent_label) + "</b></span>");
      if (a.domain_label) chips.push(chip + "领域 <b>" + esc(a.domain_label) + "</b></span>");
      (a.constraints || []).forEach(function (c) {
        chips.push(chip + esc(c.label) + " <b>" + esc(c.value) + "</b></span>");
      });
      // 图像维度直接取引擎 picks，不从正文反解
      var img = a.image;
      if (img) {
        if (img.scene_label) chips.push(chip + "场景 <b>" + esc(img.scene_label) + "</b></span>");
        if (img.ratio) chips.push(chip + "比例 <b>" + esc(img.ratio) + "</b></span>");
        var picks = img.picks || {};
        if (picks.style) chips.push(chip + "风格 <b>" + esc(picks.style) + "</b></span>");
        if (picks.composition) chips.push(chip + "构图 <b>" + esc(picks.composition) + "</b></span>");
        if (picks.lighting) chips.push(chip + "光线 <b>" + esc(picks.lighting) + "</b></span>");
      }
      var dropped = droppedCount(a);
      if (dropped) chips.push('<span class="pg-chip warn">另有 ' + dropped + " 项未展示</span>");
      var riskCount = (a.risks || []).length;
      if (riskCount) chips.push('<span class="pg-chip warn">风险 ' + riskCount + "</span>");
      var missCount = (a.missing || []).length;
      if (missCount) chips.push('<span class="pg-chip warn">待确认 ' + missCount + "</span>");
      this._els.chips.innerHTML = chips.join("");
    }

    /* v1.5 阶段 3：本地沉淀（只存这台机器，最多 20 条，不做任何上报） */
    _saved() {
      try { return JSON.parse(localStorage.getItem("pg:saved") || "[]"); } catch (e) { return []; }
    }

    _save(p) {
      var e = p.enhanced || "";
      if (!e) return;
      var rec = { t: String(this._els.input.value || "").slice(0, 200), e: e.slice(0, 4000) };
      var img = (p.analysis || {}).image;
      if (img) rec.x = img.platform + "/" + img.ratio;      // 图像参数快照，便于回溯
      var list = this._saved();
      list.unshift(rec);
      try { localStorage.setItem("pg:saved", JSON.stringify(list.slice(0, 20))); } catch (err) { return; }
      this._renderSaved();
    }

    _renderSaved() {
      var list = this._saved(), h = "";
      if (list.length) {
        h = "<summary>" + list.length + " 条历史</summary>";
        list.forEach(function (r, i) {
          h += "<p><a href='#' data-i='" + i + "'>" + esc(String(r.t || "").slice(0, 16)) + "</a></p>";
        });
      }
      this._els.saved.innerHTML = h;
    }

    _renderChanges(ch, ad) {
      // v1.5：变化摘要与改进建议合成一块——「补了哪些段 / 待确认几项」后面紧跟「最该补什么」
      // 空内容靠 CSS :not(:empty) 自动隐藏，不维护 show 状态
      var box = this._els.changes, h = "";
      if (!ch && !ad) { box.innerHTML = ""; return; }
      if (ch) {
        var c = ch.confirmed || {};
        var bits = [c.intent_label, c.domain_label, c.channel, c.tone, c.scene_label, c.ratio]
          .filter(Boolean);
        var q = (ch.open_questions || {}).count || 0;
        h += "<p>补 <b>" + (ch.added_sections || []).length + "</b> 段 · " + esc(bits.join(" · ")) +
          (q ? " · 待确认 <b>" + q + "</b> 项" : "") + "</p>";
        if ((ch.cleared_vague || []).length) {
          h += "<p>去除模糊 " + esc(ch.cleared_vague.join("、")) + "</p>";
        }
      }
      var act = ((ad && ad.items) || [])[0];
      if (act) h += "<p>建议 " + esc(act.action) + "</p>";
      else if (ad && ad.fallback) h += "<p>建议 " + esc(ad.fallback) + "</p>";
      box.innerHTML = h;
    }

    _renderScore(score) {
      // 一行总分 + 折叠的维度条（用原生 details/meter，避免行内 style 触发严格 CSP）
      var clamp = function (v) {
        var n = Math.round(Number(v));
        return isNaN(n) ? 0 : Math.max(0, Math.min(100, n));
      };
      var rows = (score.dims || []).map(function (d) {
        var v = clamp(d.after);
        return "<p><span>" + esc(d.label) + "</span><meter min=0 max=100 value=" + v + "></meter><em>" + v + "</em></p>";
      }).join("");
      this._els.score.innerHTML = "完备度 " + clamp(score.before) + "→" + clamp(score.after) +
        (rows ? "<details><summary>详情</summary>" + rows + "</details>" : "");
      this._els.score.classList.add("show");
    }

    /* 复制 / 回填 */
    async _copy() {
      var text = this._state.result || "";
      if (!text) return;
      var ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch (e) {
        // 回退方案必须挂在 document.body：Shadow DOM 内的选区在部分浏览器
        // 无法被 execCommand("copy") 读取
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:12px";
        document.body.appendChild(ta);
        ta.select();
        ta.setSelectionRange(0, text.length);
        try { ok = document.execCommand("copy"); } catch (e2) { ok = false; }
        ta.remove();
      }
      this._toast(ok ? "已复制到剪贴板" : "复制失败，请手动选择");
      this._emit("pe:copy", { text: text });
      if (ok) this._feedback("copy", {});
    }

    /* 反馈（只落本地日志） */
    _vote(useful) {
      this._els.voteUp.hidden = true;
      this._els.voteDown.hidden = true;
      this._toast(useful ? "已记录：有用" : "已记录：没用，进入失败样本池");
      this._feedback("vote", { useful: useful });
      this._emit("pe:vote", { useful: useful });
    }

    /* 服务端写 JSONL、不联网；失败静默，不影响主流程 */
    _feedback(kind, extra) {
      var headers = { "Content-Type": "application/json" };
      var token = this.getAttribute("token");
      if (token) headers["X-PE-Token"] = token;
      var body = {
        kind: kind,
        text: (this._els.input.value || "").slice(0, 1200),
        intent: this._state.intent || null,
        platform: this._els.platform.value,
        chars: (this._state.result || "").length
      };
      for (var key in extra || {}) body[key] = extra[key];
      fetch(this.endpoint + "/v1/feedback", {
        method: "POST", headers: headers, body: JSON.stringify(body), keepalive: true
      }).catch(function () {});
    }

    _replace() {
      var target = this._targetEl();
      if (!target) { this._toast("未绑定目标输入框"); return; }
      var text = this._state.result || "";
      if (!text) return;
      writeTarget(target, text);
      this._toast("已替换原文");
    }

    /* 辅助 */
    _reset() {
      this._els.input.value = "";
      this._els.chips.innerHTML = "";
      this._renderChanges(null, null);
      this._renderNav(null);
      this._els.result.classList.remove("show");
      this._els.score.classList.remove("show");
      this._els.copy.disabled = true;
      this._els.replace.disabled = true;
      this._els.voteUp.hidden = true;
      this._els.voteDown.hidden = true;
      this._state.result = null;
      this._state.intent = null;
      this._persistDraft();
      this._els.input.focus();
    }

    _toast(msg) {
      var el = this._els.toast;
      el.textContent = msg;
      el.classList.add("show");
      clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(function () { el.classList.remove("show"); }, 1600);
    }

    _emit(name, detail) {
      this.dispatchEvent(new CustomEvent(name, { detail: detail, bubbles: true, composed: true }));
    }
  }

  /* 程序化 API */
  function programmaticEnhance(text, options) {
    var opts = options || {};
    var endpoint = (opts.endpoint || "http://127.0.0.1:" + DEFAULT_PORT).replace(/\/$/, "");
    var headers = { "Content-Type": "application/json" };
    if (opts.token) headers["X-PE-Token"] = opts.token;
    return fetch(endpoint + "/v1/enhance", {
      method: "POST",
      headers: headers,
      body: JSON.stringify({
        text: text, mode: opts.mode || "struct", lang: opts.lang || "auto",
        intensity: opts.intensity || "standard", format: opts.format || "markdown",
        platform: opts.platform || "generic"
      })
    }).then(function (r) {
      if (!r.ok) return r.json().then(function (e) { throw new Error((e.error || {}).message || "请求失败"); });
      return r.json();
    });
  }

  customElements.define("prompt-enhancer", PromptEnhancer);

  window.PromptEnhancer = {
    version: VERSION,
    enhance: programmaticEnhance,
    create: function (attrs) {
      var el = document.createElement("prompt-enhancer");
      Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
      document.body.appendChild(el);
      return el;
    },
    render: renderMd,
    // 纯函数出口：给 smoke.mjs 做无浏览器冒烟
    _internals: {
      parseFrame: parseFrame,
      drainFrames: drainFrames,
      writeTarget: writeTarget,
      supportsStream: supportsStream,
      readJSONResponse: readJSONResponse,
      sectionList: sectionList,
      droppedCount: droppedCount
    }
  };
})();
