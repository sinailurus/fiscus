/* Fiscus 前端主逻辑（原生 JS 单文件，与 SubDeck 同架构） */
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtMoney = (n) => (n ?? 0).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
const feeUnit = (t) => ({ count: "笔数", amount: "金额（元）", points: "积分" }[t] || "");

const PALETTE = ["#ef5350", "#ab63f6", "#5c9dff", "#26a69a", "#66bb6a",
  "#ffa726", "#ff7043", "#ec407a", "#8d6e63", "#78909c"];

const state = {
  me: null, settings: null, overview: null,
  tab: "cards", cardView: localStorage.getItem("fiscus-view") || "list",
  walletOpenId: null,
  detailId: null, editId: null, editImageFile: null, editImageCleared: false,
  billMonth: null, billHist: new Set(),
  todoView: localStorage.getItem("fiscus-todo-view") || "datebar",
  mcalMonth: null, mcalPicked: null,
};

/* ---------------------------------------------------------------- API */
async function api(path, opts = {}) {
  const cfg = { headers: {}, ...opts };
  if (cfg.body && !(cfg.body instanceof FormData)) {
    cfg.headers["Content-Type"] = "application/json";
    cfg.body = JSON.stringify(cfg.body);
  }
  const resp = await fetch(path, cfg);
  if (resp.status === 401 && state.me?.auth_required) { showLogin(); throw new Error("未登录"); }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.detail || `请求失败（${resp.status}）`);
  return data;
}

/* ---------------------------------------------------------------- Toast */
let toastTimer = null;
function toast(msg) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2400);
}

/* ---------------------------------------------------------------- 自建下拉（照抄 Specus beta.14 buildSelect，替代原生 select 弹层） */
function buildSelect(container, opts) {
  const value0 = opts.value != null ? opts.value
                 : (opts.options[0] && opts.options[0].val);
  const api = { value: value0 };
  const label = (v) => {
    const o = opts.options.find((x) => x.val === v);
    return o ? o.label : (v || "");
  };
  container.classList.add("select-wrap");
  container.innerHTML = `
    <button type="button" class="select-btn" aria-haspopup="listbox">${esc(label(api.value))}</button>
    <div class="select-pop suggest" role="listbox" hidden>${opts.options.map((o) =>
      `<div class="suggest-item${o.val === value0 ? " active" : ""}" data-val="${esc(o.val)}">${esc(o.label)}</div>`).join("")}</div>`;
  const btn = container.querySelector(".select-btn");
  const pop = container.querySelector(".select-pop");
  const set = (v) => {
    api.value = v;
    btn.textContent = label(v);
    pop.querySelectorAll(".suggest-item").forEach((it) =>
      it.classList.toggle("active", it.dataset.val === String(v)));
    if (opts.onChange) opts.onChange(v);
  };
  btn.addEventListener("click", () => { pop.hidden = !pop.hidden; });
  pop.querySelectorAll(".suggest-item").forEach((it) => it.addEventListener("click", () => {
    set(it.dataset.val);
    pop.hidden = true;
  }));
  api.set = set;
  api.get = () => api.value;
  return api;
}
/* 下拉弹层全局外点关闭（单监听，不随弹窗开启累积） */
document.addEventListener("click", (e) => {
  if (!e.target.closest(".select-wrap")) {
    $$(".select-pop").forEach((el) => { el.hidden = true; });
  }
});

/* 卡组织自建下拉（全局一份，卡片弹窗开合复用） */
const networkSel = buildSelect($("#f-network"), { options: [
  { val: "", label: "不设置" }, { val: "银联", label: "银联" },
  { val: "Visa", label: "Visa" }, { val: "Mastercard", label: "Mastercard" },
  { val: "American Express", label: "American Express" },
  { val: "Discover", label: "Discover" }, { val: "Diners Club", label: "Diners Club" },
  { val: "JCB", label: "JCB" }, { val: "Mir", label: "Mir（俄罗斯）" }] });

/* 撤销条（v1.2.6-beta.1）：删除后 6 秒内可一键恢复；重复删除以最后一条为准 */
function showUndoBar(name, cardId) {
  const bar = $("#undo-bar");
  $("#undo-text").textContent = `已删除「${name}」`;
  $("#btn-undo").textContent = "撤销";
  showUndoBar._id = cardId;
  bar.classList.remove("hidden");
  clearTimeout(showUndoBar._tm);
  showUndoBar._tm = setTimeout(() => bar.classList.add("hidden"), 6000);
}

$("#btn-undo")?.addEventListener("click", async () => {
  const id = showUndoBar._id;
  if (!id) return;
  $("#undo-bar").classList.add("hidden");
  showUndoBar._id = null;
  try {
    await api(`/api/cards/${id}/restore`, { method: "POST" });
    toast("卡片已恢复");
    await refreshOverview();
    renderCards(); renderTodo();
  } catch (ex) { toast("恢复失败：" + ex.message); }
});

/* ---------------------------------------------------------------- 主题与品牌 */
function applyAccent(color) {
  const rootStyle = document.documentElement.style;
  if (!color) { rootStyle.removeProperty("--accent"); return; }
  rootStyle.setProperty("--accent", color);
}
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("fiscus-theme", theme);
  const meta = $('meta[name="theme-color"]');
  meta?.setAttribute("content", theme === "dark" ? "#14161C" : (state.settings?.theme_color || "#4F6EF7"));
}
function applyBrand() {
  const s = state.settings || {};
  document.body.dataset.skin = s.skin || "glass";
  $("#brand-name").textContent = s.app_name || "Fiscus";
  document.title = s.app_name || "Fiscus";
  applyAccent(s.theme_color);
  const mark = $("#brand-mark");
  mark.innerHTML = s.brand_icon ? `<img src="/api/brand/icon?v=${Date.now() % 1e7}">` : "F";
  const bg = $("#app-bg");
  if (s.bg_image) {
    const url = s.bg_image.startsWith("preset:")
      ? `/assets/bg/${s.bg_image.split(":")[1]}.jpg` : `/api/brand/background`;
    bg.style.setProperty("--bg-img", `url("${url}")`);
    bg.classList.add("has-bg-img");
  } else {
    bg.style.removeProperty("--bg-img");
    bg.classList.remove("has-bg-img");
  }
  bg.style.setProperty("--bg-mask-a", (s.bg_mask ?? 35) / 100);
}

/* ---------------------------------------------------------------- 登录 */
function showLogin() {
  $("#view-app").classList.add("hidden");
  $("#view-login").classList.remove("hidden");
  api("/api/brand/login-page").then((b) => {
    $("#login-title").textContent = b.app_name || "Fiscus";
    $("#login-welcome").textContent = b.login_welcome || b.login_title || "你的信用卡卡包工作台";
    if (b.theme_color) applyAccent(b.theme_color);
    const logo = $("#login-logo");
    /* 图标回落链（照抄 SubDeck 优先级）：登录页图标 → 品牌图标 → 标题首字母 */
    if (b.login_icon) logo.innerHTML = `<img src="/api/brand/login-icon?v=${Date.now() % 1e7}" alt="">`;
    else if (b.icon_ver) logo.innerHTML = `<img src="/api/brand/icon?v=${Date.now() % 1e7}" alt="">`;
    else logo.textContent = (b.app_name || "F").charAt(0).toUpperCase();
    if (b.login_bg && b.login_bg !== "none") {
      const wrap = $(".login-wrap");
      const layer = document.createElement("div");
      layer.className = "login-bg";
      const url = b.login_bg.startsWith("preset:") ? `/assets/bg/${b.login_bg.split(":")[1]}.jpg` : "/api/brand/login-background";
      layer.style.backgroundImage = `url("${url}")`;
      layer.style.setProperty("--login-mask", `${(b.login_bg_mask ?? 45) / 100}`);
      wrap.prepend(layer);
    }
  }).catch(() => {});
}
$("#login-form")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#login-error");
  err.classList.add("hidden");
  try {
    await api("/api/login", { method: "POST", body: { password: $("#login-password").value } });
    location.reload();
  } catch (ex) {
    err.textContent = ex.message;
    err.classList.remove("hidden");
  }
});

/* ---------------------------------------------------------------- 数据装载 */
async function loadAll() {
  state.me = await api("/api/me");
  if (state.me.auth_required && !state.me.logged_in) { showLogin(); return false; }
  [state.settings, state.overview] = await Promise.all([api("/api/settings"), api("/api/overview")]);
  return true;
}
async function refreshOverview() {
  state.overview = await api("/api/overview");
  renderSummary(); renderCards(); renderTodo();
}

/* ---------------------------------------------------------------- 概览条 */
function renderSummary() {
  const s = state.overview?.summary;
  if (!s) return;
  $("#sum-total").textContent = s.has_unpaid ? `¥${fmtMoney(s.total_due)}` : "已还清";
  $("#sum-nearest").textContent = s.nearest ? `最近：${s.nearest.text}` : "本期没有待办";
  const n = state.overview.cards.length;
  const totalLimit = state.overview.cards.reduce((a, c) => a + (c.limit_amount || 0), 0);
  $("#sum-cards").textContent = `${n} 张卡` + (totalLimit > 0 ? ` · 总额度 ¥${fmtMoney(totalLimit)}` : "");
}

/* ---------------------------------------------------------------- 徽章工具 */
function dueBadge(days, paid, urgentDays) {
  if (paid) return `<span class="badge badge-ok">已还</span>`;
  if (days < 0) return `<span class="badge badge-danger">已过期 ${-days} 天</span>`;
  if (days === 0) return `<span class="badge badge-danger">今天到期</span>`;
  if (days <= urgentDays) return `<span class="badge badge-warn">${days} 天后</span>`;
  if (days <= 7) return `<span class="badge badge-deep">${days} 天后</span>`;
  return `<span class="badge badge-blue">${days} 天后</span>`;
}
function amountText(c) {
  if (c.card_type === "debit") return "借记卡";
  return c.bill_amount === null ? "¥ --" : `¥${fmtMoney(c.bill_amount)}`;
}
/* 借记卡标签（灰，代替还款倒计时徽章） */
function debitBadge() {
  return `<span class="badge badge-mute">借记卡</span>`;
}

/* ---------------------------------------------------------------- 卡包页 */
function renderCards() {
  /* 临期优先：未还的按天数升序，已还的沉底（列表与卡包一致）；借记卡无倒计时沉底 */
  const days = (c) => c.card_type === "debit" ? Infinity : c.next_due_days;
  const cards = [...(state.overview?.cards || [])].sort((a, b) =>
    ((a.card_type === "debit") - (b.card_type === "debit")) ||
    (a.bill_paid - b.bill_paid) || (days(a) - days(b)));
  const urgent = state.settings?.urgent_days || 3;
  renderCardTable(cards, urgent);
  renderCardList(cards, urgent);
  renderCardWallet(cards, urgent);
}
/* 桌面表格视图（照抄 SubDeck subs-table 结构与交互） */
function renderCardTable(cards, urgent) {
  const tb = $("#cards-tbody");
  if (!tb) return;
  tb.innerHTML = cards.map((c) => `
    <tr data-id="${c.id}">
      <td><div class="sub-name">
        <span class="card-avatar" style="background:${esc(c.color)}">${c.image_url ? `<img src="${esc(c.image_url)}" alt="">` : esc(c.name.charAt(0))}</span>
        <span class="n">${esc(c.name)}${c.bank ? ` · ${esc(bankDisplay(c.bank))}` : ""}</span>
      </div></td>
      <td class="ta-r">${c.card_type === "debit" ? "—" : (c.bill_paid ? "已还清" : amountText(c))}</td>
      <td>${c.card_type === "debit" ? debitBadge() : `每月 ${c.repay_day} 号 · ${dueBadge(c.next_due_days, c.bill_paid, urgent)}`}</td>
      <td>${esc(bankDisplay(c.bank) || "—")}</td>
      <td>${c.card_type === "debit" ? debitBadge() : (c.bill_paid ? `<span class="badge badge-ok">已还</span>` : `<span class="badge badge-blue">未还</span>`)}</td>
      <td class="ta-r"><button class="icon-btn row-edit" data-id="${c.id}" title="编辑"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg></button></td>
    </tr>`).join("");
  $$("#cards-tbody tr").forEach((tr) => {
    tr.addEventListener("click", (e) => {
      if (e.target.closest(".row-edit")) return;
      openDetail(+tr.dataset.id);
    });
  });
  $$("#cards-tbody .row-edit").forEach((el) =>
    el.addEventListener("click", () => openCardModal(+el.dataset.id)));
}
function renderCardList(cards, urgent) {
  const box = $("#card-list");
  if (!cards.length) {
    box.innerHTML = `<div class="empty-tip">还没有卡片。点右上「+ 添加卡片」开始。</div>`;
    return;
  }
  box.innerHTML = cards.map((c) => `
    <div class="card-row" data-id="${c.id}">
      <div class="card-avatar" style="background:${esc(c.color)}">
        ${c.image_url ? `<img src="${esc(c.image_url)}" alt="">` : esc(c.name.charAt(0))}
      </div>
      <div class="card-row-main">
        <div class="card-row-name">${esc(c.name)}${c.bank ? ` · ${esc(bankDisplay(c.bank))}` : ""}</div>
        <div class="card-row-sub">${c.card_type === "debit" ? "借记卡 · 无账单" : `每月 ${c.repay_day} 号 · ${amountText(c)}`}</div>
      </div>
      ${c.card_type === "debit" ? debitBadge() : dueBadge(c.next_due_days, c.bill_paid, urgent)}
    </div>`).join("");
  $$(".card-row", box).forEach((el) =>
    el.addEventListener("click", () => openDetail(+el.dataset.id)));
}
function walletFaceHTML(c, urgent, plain = false) {
  const badge = c.card_type === "debit" ? debitBadge() : dueBadge(c.next_due_days, c.bill_paid, urgent);
  const head = plain
    ? `<div class="wallet-top"><div></div><div class="wallet-badge-row">${badge}</div></div>`
    : `<div class="wallet-top">
        <div>
          <div class="wallet-bank">${esc(bankDisplay(c.bank) || c.name)}</div>
          <div class="wallet-sub">${esc(c.name)}${c.notes ? ` · ${esc(c.notes)}` : ""}</div>
        </div>
        <div class="wallet-badge-row">${badge}</div>
      </div>`;
  /* 借记卡且有卡面图：完整呈现卡面，不叠大字（Visa 数字卡规范同款，类型看胶囊徽章） */
  if (c.card_type === "debit" && c.image_url) return `
    <div class="wallet-face" style="background-color:${esc(c.color)};background-image:url('${esc(c.image_url)}')">
      ${head}
    </div>`;
  const foot = c.card_type === "debit"
    ? `<div class="wallet-top">
        <div>
          <div class="wallet-due">借记卡</div>
          <div class="wallet-sub">无账单无还款${c.limit_amount ? ` · 余额参考 ¥${fmtMoney(c.limit_amount)}` : ""}</div>
        </div>
        ${c.image_url ? "" : '<div class="wallet-chip"></div>'}
      </div>`
    : `<div class="wallet-top">
        <div>
          <div class="wallet-due">${c.bill_paid ? "已还清" : amountText(c)}</div>
          <div class="wallet-sub">每月 ${c.repay_day} 号还款${c.limit_amount ? ` · 额度 ¥${fmtMoney(c.limit_amount)}` : ""}</div>
        </div>
        ${c.image_url ? "" : '<div class="wallet-chip"></div>'}
      </div>`;
  return `
    <div class="wallet-face" style="background-color:${esc(c.color)};${c.image_url ? `background-image:url('${esc(c.image_url)}')` : ""}">
      ${head}
      ${foot}
    </div>`;
}

function renderCardWallet(cards, urgent) {
  const box = $("#card-wallet");
  if (!cards.length) { box.innerHTML = ""; return; }
  const openCard = cards.find((c) => c.id === state.walletOpenId);

  /* 展开态：被点的卡置顶完整展示 + 基本信息块（含编辑入口），其余卡收到底部露边 */
  if (openCard) {
    const rest = cards.filter((c) => c.id !== openCard.id);
    const debit = openCard.card_type === "debit";
    box.innerHTML = `
      <div class="wallet-open" data-id="${openCard.id}">
        ${walletFaceHTML(openCard, urgent, true)}
        <div class="wallet-info-panel">
          ${debit ? "" : `<div class="wip-bill" style="--bill-c:${esc(openCard.color)}">
            <span class="wip-bill-label">本期账单</span>
            <span class="wip-bill-amount ${openCard.bill_amount === null ? "empty" : openCard.bill_paid ? "paid" : ""}">${
              openCard.bill_paid ? "已还清"
              : openCard.bill_amount === null ? "--"
              : `¥${fmtMoney(openCard.bill_amount)}`
            }</span>
          </div>`}
          <div class="wip-title">${esc(openCard.name)}</div>
          <div class="wip-grid">
            <div class="wip-item"><span class="wip-k">银行</span><span class="wip-v">${esc(bankDisplay(openCard.bank) || "—")}</span></div>
            <div class="wip-item"><span class="wip-k">类型</span><span class="wip-v">${debit ? '<span class="wip-tag">借记卡 · 无账单</span>' : '<span class="wip-tag">信用卡</span>'}</span></div>
            ${debit ? "" : `<div class="wip-item"><span class="wip-k">还款日</span><span class="wip-v">每月 ${openCard.repay_day} 号 · ${openCard.bill_paid ? "已还" : `${openCard.next_due_days} 天后`}</span></div>
            <div class="wip-item"><span class="wip-k">账单日</span><span class="wip-v">${openCard.bill_day ? `每月 ${openCard.bill_day} 号` : "未填"}</span></div>`}
            <div class="wip-item"><span class="wip-k">卡组织</span><span class="wip-v">${openCard.network ? `<span class="wip-tag">${esc(openCard.network)}</span>` : "—"}</span></div>
            <div class="wip-item"><span class="wip-k">等级</span><span class="wip-v">${openCard.level ? `<span class="wip-tag">${esc(openCard.level)}</span>` : "—"}</span></div>
            <div class="wip-item"><span class="wip-k">额度</span><span class="wip-v">${openCard.limit_amount ? `¥${fmtMoney(openCard.limit_amount)}` : "—"}</span></div>
            <div class="wip-item"><span class="wip-k">备注</span><span class="wip-v">${esc(openCard.notes || "—")}</span></div>
          </div>
          <div class="wip-actions">
            <button class="btn btn-primary btn-sm" id="btn-wallet-edit">编辑</button>
            <button class="btn btn-sm" id="btn-wallet-collapse">收起</button>
            <button class="btn btn-danger btn-sm" id="btn-wallet-del">删除</button>
          </div>
        </div>
      </div>
      ${rest.map((c) => `
        <div class="wallet-card wallet-card-mini" data-id="${c.id}">
          ${walletFaceHTML(c, urgent, true)}
        </div>`).join("")}
      <div class="wallet-hint">点折叠卡面或空白处恢复完整视图</div>`;
    $("#btn-wallet-edit", box)?.addEventListener("click", () => openCardModal(openCard.id));
    const collapse = () => {
      /* 先播收起过渡再回层叠（时长对齐 CSS .25s ease） */
      const open = $(".wallet-open", box);
      if (open && !open.classList.contains("closing")) {
        open.classList.add("closing");
        setTimeout(() => {
          state.walletOpenId = null;
          renderCardWallet(cards, urgent);
        }, 250);
        box.onclick = null;
      } else {
        state.walletOpenId = null;
        renderCardWallet(cards, urgent);
      }
    };
    $("#btn-wallet-collapse", box)?.addEventListener("click", collapse);
    $("#btn-wallet-del", box)?.addEventListener("click", () =>
      deleteCardFlow(openCard.id, openCard.name, () => {
        state.walletOpenId = null;   /* renderCards 稍后接管重渲染 */
      }));
    /* 点本卡卡面同样收起 */
    $(".wallet-open .wallet-face", box)?.addEventListener("click", collapse);
    /* 点底部折叠卡面或空白处 → 恢复完整层叠视图 */
    $$(".wallet-card-mini", box).forEach((el) => el.addEventListener("click", collapse));
    box.onclick = (e) => {
      if (e.target.closest(".wallet-open") || e.target.closest(".wallet-card-mini")) return;
      collapse();
    };
    syncFaceClasses([openCard]);
    return;
  }

  /* 层叠态 */
  box.onclick = null;              /* 清掉展开态遗留的空白收起监听，防冒泡误触 */
  box.innerHTML = cards.map((c) => `
    <div class="wallet-card" data-id="${c.id}">
      ${walletFaceHTML(c, urgent, true)}
    </div>`).join("") + `<div class="wallet-hint">点卡片展开详情 · 临期的卡完整置顶</div>`;
  $$(".wallet-card", box).forEach((el) =>
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();        /* 阻断冒泡，防同一次点击被容器收起逻辑吃掉 */
      state.walletOpenId = +el.dataset.id;
      renderCardWallet(cards, urgent);
    }));
  syncFaceClasses(cards);
}
$("#card-view-seg")?.addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-btn");
  if (!btn) return;
  state.cardView = btn.dataset.view;
  localStorage.setItem("fiscus-view", state.cardView);
  $$("#card-view-seg .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
  applyCardViewDom();
});

/* 视图切换统一出口：桌面断点下表格由 CSS 强制显示，必须同步控制，否则卡包视图下表格与层叠卡同屏 */
function applyCardViewDom() {
  const listView = state.cardView === "list";
  $("#card-list").classList.toggle("hidden", !listView);
  $("#card-wallet").classList.toggle("hidden", listView);
  const table = $("#cards-table-wrap");
  if (table) table.classList.toggle("hidden", !listView);
}

/* ---------------------------------------------------------------- 聚焦详情 */
async function openDetail(cardId) {
  state.detailId = cardId;
  await renderDetail();
  $("#card-detail").classList.remove("hidden");
  $("#detail-mask").classList.remove("hidden");
}
function closeDetail() {
  state.detailId = null;
  $("#card-detail").classList.add("hidden");
  $("#detail-mask").classList.add("hidden");
}
$("#btn-detail-close")?.addEventListener("click", closeDetail);
$("#detail-mask")?.addEventListener("click", closeDetail);

async function renderDetail() {
  const c = await api(`/api/cards/${state.detailId}`);
  const urgent = state.settings?.urgent_days || 3;
  $("#detail-title").textContent = c.name;
  $("#detail-body").innerHTML = detailHtml(c, urgent);
  bindDetail(c);
  syncFaceClasses([c]);
}

/* ---------------------------------------------------------------- 卡面文字亮度自适应（1.2.1-beta.6）
   用户上传的卡面图亮度不可知：canvas 采样整图平均亮度，亮图 → 文字切深色+白纱遮罩，暗图 → 白字+黑遮罩。
   无图纯色卡按主题色 WCAG 相对亮度判定。采样结果按图文件名缓存。三处卡面共用：详情/层叠/展开置顶。 */
const faceLumaCache = new Map();

function hexLuma(hex6) {
  const v = hex6.replace("#", "").toLowerCase();
  const r = parseInt(v.slice(0, 2), 16) / 255, g = parseInt(v.slice(2, 4), 16) / 255,
        b = parseInt(v.slice(4, 6), 16) / 255;
  const f = (x) => (x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4));
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function faceIsLight(c) {
  if (c.image_url) return faceLumaCache.get(c.image_url) === "light";
  return hexLuma(c.color || "#2d3a5c") > 0.55;
}

function applyFaceText(c) {
  const light = faceIsLight(c);
  document.querySelectorAll(
    `.detail-face[data-card="${c.id}"], .wallet-card[data-id="${c.id}"], .wallet-open[data-id="${c.id}"]`
  ).forEach((el) => el.classList.toggle("face-light", light));
}

function syncFaceClasses(cards) {
  for (const c of cards) {
    applyFaceText(c);
    if (c.image_url && !faceLumaCache.has(c.image_url)) sampleFaceImage(c);
  }
}

function sampleFaceImage(c) {
  const key = c.image_url;
  const img = new Image();
  img.onload = () => {
    try {
      const cv = document.createElement("canvas");
      cv.width = 120; cv.height = 76;
      const ctx = cv.getContext("2d");
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let r = 0, g = 0, b = 0;
      for (let i = 0; i < d.length; i += 4) { r += d[i]; g += d[i + 1]; b += d[i + 2]; }
      const n = d.length / 4;
      const hex = [r, g, b].map((v) => Math.round(v / n).toString(16).padStart(2, "0")).join("");
      faceLumaCache.set(key, hexLuma(hex) > 0.55 ? "light" : "dark");
    } catch (e) { faceLumaCache.set(key, "dark"); }
    applyFaceText(c);
  };
  img.onerror = () => { faceLumaCache.set(key, "dark"); applyFaceText(c); };
  img.src = key;
}

function faceBlock(c) {
  const debit = c.card_type === "debit";
  const badge = debit ? debitBadge() : dueBadge(c.next_due_days, c.bill_paid, state.settings?.urgent_days || 3);
  /* 借记卡且有卡面图：完整呈现卡面图，只保留胶囊徽章标识类型 */
  const foot = debit && c.image_url ? "" : `
      <div class="wallet-top">
        <div>
          <div class="wallet-due">${debit ? "借记卡" : (c.bill_paid ? "已还清" : amountText(c))}</div>
          <div class="wallet-sub">${debit ? "无账单无还款" : `每月 ${c.repay_day} 号还款${c.limit_amount ? ` · 额度 ¥${fmtMoney(c.limit_amount)}` : ""}`}</div>
        </div>
        ${c.image_url ? "" : '<div class="wallet-chip"></div>'}
      </div>`;
  return `
  <div class="detail-face" data-card="${c.id}">
    <div class="detail-face-inner" style="background-color:${esc(c.color)};${c.image_url ? `background-image:url('${esc(c.image_url)}')` : ""}">
      <div class="wallet-top">
        <div>
          <div class="wallet-bank">${esc(c.bank || c.name)}</div>
          <div class="wallet-sub">${esc(c.name)}${c.notes ? ` · ${esc(c.notes)}` : ""}</div>
        </div>
        <div class="wallet-badge-row">${badge}</div>
      </div>
      ${foot}
    </div>
  </div>`;
}

function detailHtml(c, urgent) {
  const f = c.fee;
  const debit = c.card_type === "debit";
  return `
  ${faceBlock(c)}

  <div class="quick-actions">
    ${debit ? "" : `<button class="quick-btn ${c.bill_paid ? "undone" : ""}" id="q-toggle-paid">${c.bill_paid ? "撤销已还" : "标记已还"}</button>
    <button class="quick-btn" id="q-amount">记金额</button>`}
    <button class="quick-btn quick-danger" id="q-detail-del" title="删除卡片">删除</button>
  </div>

  <div class="section-label">${debit ? "卡片信息" : "账单与还款"}</div>
  <div class="info-card">
    ${debit ? `<div class="info-row"><span class="info-label">卡类型</span>
      <span class="info-value">借记卡 · 无账单无还款</span></div>` : `<div class="info-row"><span class="info-label">本期账单（${esc(c.next_period)}）</span>
      <span class="info-value big" id="bill-amount">${c.bill_amount === null ? "未录" : `¥${fmtMoney(c.bill_amount)}`}</span></div>
    <div class="info-row"><span class="info-label">还款日</span>
      <span class="info-value">${esc(c.next_due)} · ${c.next_due_days < 0 ? `已过期 ${-c.next_due_days} 天` : `${c.next_due_days} 天后`}</span></div>
    <div class="info-row"><span class="info-label">账单日</span>
      <span class="info-value">${c.bill_day ? `每月 ${c.bill_day} 号` : "未设置"}</span></div>`}
    <div class="info-row"><span class="info-label">备注</span>
      <span class="info-value">${esc(c.notes || "--")}</span></div>
    ${(c.network || c.level) ? `<div class="info-row"><span class="info-label">卡片</span>
      <span class="info-value">${c.network ? `<span class="badge badge-blue tag">${esc(c.network)}</span>` : ""}${c.level ? ` <span class="badge badge-deep tag">${esc(c.level)}</span>` : ""}</span></div>` : ""}
    ${debit ? "" : `<div class="mini-form" style="margin-top:8px">
      <input type="number" class="input" id="bill-input" min="0" step="0.01" placeholder="录入本期应还金额">
      <button class="btn btn-primary btn-sm" id="bill-save">保存金额</button>
    </div>
    ${c.bills.length ? `<div class="info-row" style="margin-top:8px"><span class="info-label">最近账单</span>
      <span class="info-value">${c.bills.slice(0, 4).map((b) =>
        `${esc(b.period)} ${b.paid ? "已还" : "未还"}`).join(" · ")}</span></div>` : ""}`}
  </div>

  <div class="section-label">年费</div>
  <div class="info-card" id="fee-card">
    ${f && (f.amount > 0 || f.target_value > 0 || f.rule_note) ? `
      <div class="info-row"><span class="info-label">年费</span>
        <span class="info-value">¥${fmtMoney(f.amount)}${f.lifetime ? " · 终生免年费" : f.rigid ? " · 刚性年费" : ""}${f.waived_manual ? " · 本周期已减免" : ""}</span></div>
      ${f.next_date ? `<div class="info-row"><span class="info-label">下次年费日</span>
        <span class="info-value">${esc(f.next_date)}${f.days !== null ? ` · ${f.days} 天后` : ""}</span></div>` : ""}
      ${f.rule_note && !f.rigid && !f.lifetime ? `<div class="info-row"><span class="info-label">减免条件</span><span class="info-value">${esc(f.rule_note)}</span></div>` : ""}
      ${f.waived_possible ? `
      <div class="info-row"><span class="info-label">减免进度</span>
        <span class="info-value">${feeUnit(f.waiver_type)} 已完成 <b>${fmtMoney(f.done_value)}</b> / ${fmtMoney(f.target_value)}${f.waived ? " · 已达标" : ` · 还差 ${fmtMoney(f.remaining)}`}</span></div>` : ""}
      ${!f.lifetime ? `
      <label class="check-row"><input type="checkbox" id="fee-waived-manual" ${f.waived_manual ? "checked" : ""}> 本周期年费已减免（勾选后本周期不计入账单）</label>` : ""}
      <div class="btn-row" style="margin-top:8px">
        ${f.waived_possible && !f.rigid && !f.lifetime ? `
        <button class="btn btn-ghost btn-sm" id="fee-plus">进度 +1</button>
        <button class="btn btn-ghost btn-sm" id="fee-minus">撤销一笔</button>` : ""}
        <button class="btn btn-ghost btn-sm" id="fee-edit">编辑年费</button>
      </div>` : `
      <div class="about-line sub">未配置年费。可记录金额、减免条件和已刷进度。</div>
      <button class="btn btn-ghost btn-sm" id="fee-edit" style="margin-top:8px">配置年费</button>`}
  </div>

  <div class="section-label">权益</div>
  <div id="benefit-list">
    ${c.benefits.length ? c.benefits.map((b) => `
      <div class="info-card" data-bid="${b.id}">
        <div class="info-row"><span class="info-label">${esc(b.name)}</span>
          <span class="info-value">剩 <b>${b.remaining}</b> / ${b.total}${b.days !== null ? ` · ${b.expire_date.slice(5)} ${b.alert ? "将清零" : "失效"}` : ""}</span></div>
        <div class="btn-row">
          <button class="btn btn-ghost btn-sm b-use">用一次</button>
          <button class="btn btn-ghost btn-sm b-restore">退回一次</button>
          <button class="btn btn-ghost btn-sm b-del">删除</button>
        </div>
      </div>`).join("") : `<div class="info-card about-line sub">暂无权益记录。</div>`}
  </div>
  <button class="btn btn-ghost btn-sm" id="benefit-add" style="margin-top:8px">+ 添加权益</button>

  <div class="other-cards">
    <div class="section-label">其他卡片</div>
    ${(state.overview?.cards || []).filter((x) => x.id !== c.id).map((x) => `
      <button class="other-card" data-id="${x.id}">
        <span>${esc(x.name)}</span>
        <span>${x.bill_paid ? "已还" : `${x.next_due_days} 天后`}</span>
      </button>`).join("") || ""}
  </div>`;
}

function bindDetail(c) {
  const urgent = state.settings?.urgent_days || 3;
  const reload = async () => { await refreshOverview(); await renderDetail(); };

  $("#q-toggle-paid")?.addEventListener("click", async () => {
    await api(`/api/cards/${c.id}/bill`, { method: "POST",
      body: { period: c.next_period, paid: !c.bill_paid, due_date: c.next_due,
              ...(c.bill_amount === null && !c.bill_paid ? {} : { amount: c.bill_amount ?? 0 }) } });
    toast(c.bill_paid ? "已撤销还款标记" : "已标记还清，本期停止提醒");
    await reload();
  });
  $("#q-amount")?.addEventListener("click", () => $("#bill-input")?.focus());
  $("#q-detail-del")?.addEventListener("click", () =>
    deleteCardFlow(c.id, c.name, closeDetail));
  $("#bill-save")?.addEventListener("click", async () => {
    const v = $("#bill-input").value;
    if (v === "") { toast("请输入金额"); return; }
    await api(`/api/cards/${c.id}/bill`, { method: "POST",
      body: { period: c.next_period, amount: +v, due_date: c.next_due, paid: c.bill_paid } });
    toast("金额已保存");
    await reload();
  });
  $("#fee-plus")?.addEventListener("click", async () => {
    await api(`/api/cards/${c.id}/fee/bump`, { method: "POST", body: { delta: 1 } });
    await reload();
  });
  $("#fee-minus")?.addEventListener("click", async () => {
    await api(`/api/cards/${c.id}/fee/bump`, { method: "POST", body: { delta: -1 } });
    await reload();
  });
  $("#fee-waived-manual")?.addEventListener("change", async (ev) => {
    try {
      await api(`/api/cards/${c.id}/fee/waive`, { method: "POST", body: { waived: ev.target.checked } });
      toast(ev.target.checked ? "本周期已标记减免，年费日不计入账单" : "已撤销减免标记");
      await reload();
    } catch (ex) { toast(ex.message); ev.target.checked = !ev.target.checked; }
  });
  $("#fee-edit")?.addEventListener("click", () => feeForm(c));
  $("#benefit-add")?.addEventListener("click", () => benefitForm(c));
  $$("#benefit-list .info-card").forEach((el) => {
    const bid = +el.dataset.bid;
    const b = c.benefits.find((x) => x.id === bid);
    $(".b-use", el)?.addEventListener("click", async () => {
      await api(`/api/benefits/${bid}`, { method: "PUT",
        body: { name: b.name, total: b.total, used: Math.min(b.total, b.used + 1),
                expire_type: b.expire_type, expire_date: b.expire_date,
                cycle: b.cycle, next_reset: b.expire_date } });
      await reload();
    });
    $(".b-restore", el)?.addEventListener("click", async () => {
      await api(`/api/benefits/${bid}`, { method: "PUT",
        body: { name: b.name, total: b.total, used: Math.max(0, b.used - 1),
                expire_type: b.expire_type, expire_date: b.expire_date,
                cycle: b.cycle, next_reset: b.expire_date } });
      await reload();
    });
    $(".b-del", el)?.addEventListener("click", () =>
      askConfirm("删除权益", `将删除权益「${b.name}」，操作不可恢复。`, async () => {
        try {
          await api(`/api/benefits/${bid}`, { method: "DELETE" });
          await reload();
        } catch (ex) { toast("删除失败：" + ex.message); }
      }));
  });
  $$(".other-card").forEach((el) =>
    el.addEventListener("click", () => openDetail(+el.dataset.id)));
}

/* ---------------------------------------------------------------- 年费 / 权益内联表单 */
function feeForm(c) {
  if ($("#fee-form")) return;   /* 表单已打开，防重复 */
  const f = c.fee || {};
  const rigid = !!f.rigid, lifetime = !!f.lifetime, wtype = f.waiver_type || "";
  const pill = (v, label) => `
    <label class="radio-pill"><input type="radio" name="fee-wtype" value="${v}" ${wtype === v ? "checked" : ""}>
    <span>${label}</span></label>`;
  const html = `
    <div id="fee-form">
      <div class="mini-form" style="margin-top:8px; flex-wrap:wrap;">
        <input type="number" class="input" id="fee-amount" placeholder="年费金额（元）" value="${f.amount || ""}" style="max-width:130px">
        <input type="date" class="input" id="fee-date" value="${f.next_date || ""}" style="max-width:160px">
      </div>
      <label class="check-row"><input type="checkbox" id="fee-rigid" ${rigid ? "checked" : ""}> 刚性年费（无减免条件，年费日计入账单）</label>
      <label class="check-row"><input type="checkbox" id="fee-lifetime" ${lifetime ? "checked" : ""}> 此卡终生免年费（有效期内不收取、不提醒）</label>
      <div id="fee-waiver-zone">
        <div class="mini-form" style="margin-top:8px">
          <input class="input" id="fee-note" maxlength="100" placeholder="减免条件说明，如：刷 6 次免 / 消费满额免" value="${esc(f.rule_note || "")}">
        </div>
        <div class="mini-form" style="margin-top:8px; gap:6px;">
          ${pill("", "不量化")}${pill("count", "按笔数")}${pill("amount", "按金额")}${pill("points", "按积分")}
        </div>
        <div class="mini-form" style="margin-top:8px">
          <input type="number" class="input" id="fee-target" min="0" placeholder="减免目标" value="${f.target_value || ""}" style="max-width:110px">
          <input type="number" class="input" id="fee-done" min="0" placeholder="已完成" value="${f.done_value || ""}" style="max-width:90px">
        </div>
      </div>
      <div class="mini-form" style="margin-top:8px">
        <button class="btn btn-primary btn-sm" id="fee-save">保存</button>
      </div>
      <div class="about-line sub" style="margin-top:6px">量化条件未达标时，年费将在年费日自动计入账单；「本周期已减免」可在年费卡里手动豁免当期。</div>
    </div>`;
  const card = $("#fee-card");
  card.insertAdjacentHTML("beforeend", html);
  $("#fee-edit")?.classList.add("hidden");

  const syncZone = () => {
    const lt = $("#fee-lifetime").checked;
    if (lt) $("#fee-rigid").checked = false;          /* 终生与刚性互斥，终生优先 */
    $("#fee-rigid").disabled = lt;
    const off = lt || $("#fee-rigid").checked;
    $("#fee-waiver-zone").classList.toggle("fee-disabled", off);
    ["fee-note", "fee-target", "fee-done"].forEach((id) => { $("#" + id).disabled = off; });
    $$("#fee-waiver-zone input[name=fee-wtype]").forEach((el) => { el.disabled = off; });
  };
  $("#fee-rigid").addEventListener("change", syncZone);
  $("#fee-lifetime").addEventListener("change", syncZone);
  syncZone();

  $("#fee-save").addEventListener("click", async () => {
    const off = $("#fee-lifetime").checked || $("#fee-rigid").checked;
    try {
      await api(`/api/cards/${c.id}/fee`, { method: "PUT", body: {
        amount: +($("#fee-amount").value || 0),
        next_date: $("#fee-date").value,
        rule_note: $("#fee-note").value,
        rigid: $("#fee-rigid").checked,
        lifetime: $("#fee-lifetime").checked,
        waiver_type: off ? "" : ($$("#fee-waiver-zone input[name=fee-wtype]").find((el) => el.checked)?.value || ""),
        target_value: +($("#fee-target").value || 0),
        done_value: +($("#fee-done").value || 0),
      } });
      toast("年费配置已保存");
      await refreshOverview(); await renderDetail();
    } catch (ex) { toast(ex.message); }
  }, { once: true });
}

function benefitForm(c) {
  if ($("#benefit-form")) return;   /* 表单已打开，防重复 */
  const html = `
    <div class="info-card" id="benefit-form">
      <div class="mini-form"><input class="input" id="b-name" maxlength="30" placeholder="权益名，如：贵宾厅"></div>
      <div class="mini-form" style="margin-top:8px">
        <input type="number" class="input sm" id="b-total" min="0" placeholder="总量"><span class="unit">次</span>
        <div id="b-type" style="flex:1; min-width:130px; max-width:160px;"></div>
      </div>
      <div class="mini-form" style="margin-top:8px">
        <input type="date" class="input" id="b-date">
        <div id="b-cycle" class="hidden" style="flex:1; min-width:110px; max-width:140px;"></div>
        <button class="btn btn-primary btn-sm" id="b-save">保存</button>
      </div>
    </div>`;
  $("#benefit-list").insertAdjacentHTML("beforeend", html);
  const typeSel = buildSelect($("#b-type"), { options: [
    { val: "date", label: "固定日期失效" }, { val: "cycle", label: "周期刷新" }],
    onChange: (v) => {
      $("#b-date").classList.toggle("hidden", v === "cycle");
      $("#b-cycle").classList.toggle("hidden", v !== "cycle");
    } });
  const cycSel = buildSelect($("#b-cycle"), { options: [
    { val: "daily", label: "每天" }, { val: "weekly", label: "每周" },
    { val: "monthly", label: "每月" }, { val: "quarterly", label: "每季" },
    { val: "yearly", label: "每年" }] });
  $("#b-save").addEventListener("click", async () => {
    const type = typeSel.get();
    const cyc = cycSel.get();
    const d = $("#b-date").value;
    if (type === "date" && !d) { toast("请选择失效日期"); return; }
    if (type === "cycle") {
      if (!d) { toast("周期型首次也需选一个刷新日"); return; }
    }
    try {
      await api(`/api/cards/${c.id}/benefits`, { method: "POST", body: {
        name: $("#b-name").value, total: +($("#b-total").value || 0), used: 0,
        expire_type: type, expire_date: type === "date" ? d : "",
        cycle: cyc, next_reset: type === "cycle" ? d : "",
      } });
      toast("权益已添加");
      await refreshOverview(); await renderDetail();
    } catch (ex) { toast(ex.message); }
  });
}

/* ---------------------------------------------------------------- 待办页 */
function todoItemHTML(c, urgent, extraBadge) {
  return `
    <div class="swipe-wrap">
      <div class="todo-actions">
        <button class="ta-btn ta-paid" data-id="${c.id}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>${c.bill_paid ? "撤销" : "已还"}</button>
        <button class="ta-btn ta-amount" data-id="${c.id}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>金额</button>
        <button class="ta-btn ta-edit" data-id="${c.id}"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>编辑</button>
      </div>
      <div class="todo-item ${c.bill_paid ? "done" : ""}" data-id="${c.id}">
        <button class="todo-check" title="${c.bill_paid ? "撤销已还" : "标记已还"}">✓</button>
        <div class="todo-main">
          <div class="todo-name">${esc(c.name)}</div>
          <div class="todo-sub">${esc(c.next_due)} · ${amountText(c)}</div>
        </div>
        ${extraBadge || dueBadge(c.next_due_days, c.bill_paid, urgent)}
        <div class="todo-hover-actions">
          <button class="th-btn th-amount" data-id="${c.id}" title="记金额">¥</button>
          <button class="th-btn th-edit" data-id="${c.id}" title="编辑账单">✎</button>
        </div>
      </div>
    </div>`;
}
function renderTodo() {
  const o = state.overview;
  if (!o) return;
  const urgent = state.settings?.urgent_days || 3;

  /* 待办角标 */
  const repayPending = o.cards.filter((c) => !c.bill_paid && c.next_due_days <= 7).length;
  const feePending = o.cards.filter((c) => c.fee?.alert).length;
  const benPending = o.cards.reduce((a, c) => a + c.benefits.filter((b) => b.alert).length, 0);
  const total = repayPending + feePending + benPending;
  const badge = $("#todo-badge");
  const showBadge = state.settings?.show_todo_badge !== false;
  badge.classList.toggle("hidden", !total || !showBadge);
  badge.textContent = total;

  /* 横向日期条：未来 14 天 */
  const strip = $("#date-strip");
  const byDate = {};
  o.events.forEach((e) => {
    if (e.days < -3 || e.days > 14) return;
    (byDate[e.date] ||= []).push(e);
  });
  const cells = [];
  const base = new Date(o.today + "T00:00:00");
  for (let i = -1; i <= 14; i++) {
    const d = new Date(base.getTime() + i * 864e5);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const evs = byDate[iso] || [];
    const urgentToday = evs.some((e) => e.days <= urgent);
    cells.push(`<div class="date-cell${evs.length ? " has-event" : ""}${urgentToday ? " is-urgent" : ""}">
      <span class="d1">${i === 0 ? "今天" : `${d.getMonth() + 1}/${d.getDate()}`}</span>
      <span class="d2">${evs.length || "·"}</span></div>`);
  }
  strip.innerHTML = cells.join("");

  /* 三区块：还款置顶 */
  const sections = [];
  const repay = o.cards.filter((c) => c.card_type !== "debit" && (!c.bill_paid || c.next_due_days <= 7))
    .sort((a, b) => a.next_due_days - b.next_due_days);
  const repayDone = o.cards.filter((c) => c.bill_paid && c.next_due_days <= 7).length;
  sections.push(`
    <div class="todo-section">
      <div class="todo-title"><span>还款（7 天内）</span>
        <span class="todo-count">待完成 ${repay.filter((c) => !c.bill_paid).length} · 已完成 <b class="ok">${repayDone}</b></span></div>
      ${repay.length ? repay.map((c) => todoItemHTML(c, urgent)).join("") : `<div class="empty-tip">7 天内没有需要还款的卡。</div>`}
    </div>`);

  /* 本期已还：可撤销（勾选后本周期静默，撤销后恢复提醒） */
  const doneCards = o.cards.filter((c) => c.card_type !== "debit" && c.bill_paid);
  sections.push(`
    <div class="todo-section">
      <div class="todo-title"><span>本期已还</span>
        <span class="todo-count">${doneCards.length} 张 · 右滑可撤销</span></div>
      ${doneCards.length ? doneCards.map((c) => todoItemHTML(c, urgent, '<span class="badge badge-ok">已还</span>')).join("") : `<div class="empty-tip">本期暂无已还的卡。</div>`}
    </div>`);

  const fees = o.cards.filter((c) => c.fee?.alert);
  sections.push(`
    <div class="todo-section">
      <div class="todo-title"><span>年费达标（30 天内）</span>
        <span class="todo-count">${fees.length} 项</span></div>
      ${fees.length ? fees.map((c) => `
        <div class="todo-item" data-id="${c.id}">
          <div class="todo-main">
            <div class="todo-name">${esc(c.name)}</div>
            <div class="todo-sub">年费 ¥${fmtMoney(c.fee.amount)} · ${esc(c.fee.rule_note || "收取中")}${c.fee.waived_possible ? ` · 还差 ${fmtMoney(c.fee.remaining)}` : ""}${c.fee.waived_manual ? " · 已手动减免" : ""}</div>
          </div>
          <span class="badge ${c.fee.days < 0 ? "badge-danger" : c.fee.days <= urgent ? "badge-warn" : "badge-blue"}">${c.fee.days < 0 ? `已过期 ${-c.fee.days} 天` : `${c.fee.days} 天后`}</span>
        </div>`).join("") : `<div class="empty-tip">30 天内没有年费事项。</div>`}
    </div>`);

  const bens = [];
  o.cards.forEach((c) => c.benefits.forEach((b) => { if (b.alert) bens.push({ c, b }); }));
  sections.push(`
    <div class="todo-section">
      <div class="todo-title"><span>权益临期（30 天内）</span>
        <span class="todo-count">${bens.length} 项</span></div>
      ${bens.length ? bens.map(({ c, b }) => `
        <div class="todo-item" data-id="${c.id}">
          <div class="todo-main">
            <div class="todo-name">${esc(c.name)} · ${esc(b.name)}</div>
            <div class="todo-sub">剩 ${b.remaining} 次 · ${esc(b.expire_date)} 清零</div>
          </div>
          <span class="badge ${b.days <= urgent ? "badge-warn" : "badge-blue"}">${b.days} 天后</span>
        </div>`).join("") : `<div class="empty-tip">30 天内没有权益清零。</div>`}
    </div>`);

  $("#todo-sections").innerHTML = sections.join("");

  const togglePaid = async (id) => {
    const c = o.cards.find((x) => x.id === id);
    if (!c) return;
    await api(`/api/cards/${id}/bill`, { method: "POST",
      body: { period: c.next_period, paid: !c.bill_paid, due_date: c.next_due,
              ...(c.bill_amount !== null ? { amount: c.bill_amount } : {}) } });
    toast(c.bill_paid ? `${c.name} 已撤销，提醒恢复` : `${c.name} 已标记还清`);
    await refreshOverview();
  };
  const openAmountEditor = async (id) => {
    await openDetail(id);
    $("#bill-input")?.focus();
  };
  /* 勾选打卡 = 标记已还 / 撤销已还 */
  $$("#todo-sections .todo-check").forEach((el) =>
    el.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      await togglePaid(+el.closest(".todo-item").dataset.id);
    }));
  /* 滑动操作层与桌面悬浮按钮（委托到区块容器，重渲染后自动生效） */
  $("#todo-sections").addEventListener("click", async (e) => {
    const btn = e.target.closest(".ta-paid, .th-amount, .ta-amount, .th-edit, .ta-edit");
    if (!btn) return;
    e.stopPropagation();
    const id = +btn.dataset.id;
    const wrap = btn.closest(".swipe-wrap");
    wrap?.classList.remove("open");
    if (btn.classList.contains("ta-paid")) await togglePaid(id);
    else if (btn.classList.contains("ta-amount") || btn.classList.contains("th-amount")) await openAmountEditor(id);
    else openDetail(id);
  });
  /* 点条目开详情（已展开滑层的条目先收起） */
  $$("#todo-sections .todo-item").forEach((el) =>
    el.addEventListener("click", (e) => {
      if (e.target.closest(".todo-check") || e.target.closest(".todo-hover-actions")) return;
      if (el.closest(".swipe-wrap")?.classList.contains("open")) {
        el.closest(".swipe-wrap").classList.remove("open");
        return;
      }
      openDetail(+el.dataset.id);
    }));
  initTodoSwipe();
}

/* 待办条目左滑操作（与 SubDeck 同方向）：方向锁防误滚、半程吸附、单条互斥、点空白收回 */
const TODO_SWIPE_W = 216;
function closeTodoSwipe(except) {
  $$("#todo-sections .swipe-wrap.open").forEach((w) => {
    if (w !== except) w.classList.remove("open");
  });
}
function initTodoSwipe() {
  let sx = 0, sy = 0, dx = 0, wrapEl = null, cardEl = null, horizontal = null, startOpen = false, active = false;
  const sections = $("#todo-sections");
  if (!sections || sections.dataset.swipeInit) return;
  sections.dataset.swipeInit = "1";
  sections.addEventListener("touchstart", (e) => {
    const w = e.target.closest(".swipe-wrap");
    if (!w) return;
    wrapEl = w; cardEl = w.querySelector(".todo-item");
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
    dx = 0; horizontal = null; active = true;
    startOpen = w.classList.contains("open");
    cardEl.style.transition = "none";
  }, { passive: true });
  sections.addEventListener("touchmove", (e) => {
    if (!active || !wrapEl) return;
    dx = e.touches[0].clientX - sx;
    const dy = e.touches[0].clientY - sy;
    if (horizontal === null) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;   // 起步阈值，等方向明确
      horizontal = Math.abs(dx) > Math.abs(dy);
      if (horizontal) { closeTodoSwipe(wrapEl); wrapEl.classList.add("dragging"); }
    }
    if (!horizontal) return;                              // 纵向手势交还浏览器滚动
    if (e.cancelable) e.preventDefault();
    const base = startOpen ? -TODO_SWIPE_W : 0;
    const x = Math.min(0, Math.max(-TODO_SWIPE_W, base + dx));
    cardEl.style.transform = `translateX(${x}px)`;
  }, { passive: false });
  sections.addEventListener("touchend", () => {
    if (!active || !wrapEl) return;
    active = false;
    cardEl.style.transition = "";
    wrapEl.classList.remove("dragging");
    if (horizontal === null) return;                      // 纯点击，无位移
    const base = startOpen ? -TODO_SWIPE_W : 0;
    wrapEl.classList.toggle("open", base + dx < -TODO_SWIPE_W / 2);
    cardEl.style.transform = "";
    horizontal = null;
  });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".swipe-wrap")) closeTodoSwipe();
  }, true);
}

/* ---------------------------------------------------------------- 通用二次确认（危险操作复用） */
let confirmCb = null;
function askConfirm(title, text, onOk) {
  $("#confirm-title").textContent = title;
  $("#confirm-text").textContent = text;
  confirmCb = onOk;
  $("#confirm-mask").classList.remove("hidden");
}
$("#btn-confirm-cancel")?.addEventListener("click", () => {
  confirmCb = null;
  $("#confirm-mask").classList.add("hidden");
});
$("#btn-confirm-go")?.addEventListener("click", async () => {
  const cb = confirmCb;
  confirmCb = null;
  $("#confirm-mask").classList.add("hidden");
  cb && await cb();
});

/* 删除卡片（详情页 / 编辑弹窗 / 卡包展开面板共用）：删除立即生效 → 撤销条 6 秒可恢复 */
async function deleteCardFlow(id, name, afterClose) {
  try {
    await api(`/api/cards/${id}`, { method: "DELETE" });
    showUndoBar(name, id);
    afterClose && afterClose();
    await refreshOverview();
    renderCards(); renderTodo();
  } catch (ex) { toast("删除失败：" + ex.message); }
}

/* ---------------------------------------------------------------- 账单页（1.2.0：跨卡月度总账 + 单卡历史 + 补录） */
const nowYM = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const shiftMonth = (ym, delta) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const monthLabel = (ym) => {
  const [y, m] = ym.split("-").map(Number);
  return `${y}年${m}月`;
};
const daysBetween = (iso) => {
  if (!iso) return 0;
  const d = new Date(iso + "T00:00:00"), n = new Date();
  n.setHours(0, 0, 0, 0);
  return Math.round((d - n) / 864e5);
};

function billBadge(r, urgent) {
  if (!r.has_bill) return `<span class="badge badge-deep">未录</span>`;
  if (r.paid) return `<span class="badge badge-ok">已还</span>`;
  if (r.overdue) return `<span class="badge badge-danger">逾期</span>`;
  if (daysBetween(r.due_date) <= urgent) return `<span class="badge badge-warn">临期</span>`;
  return `<span class="badge badge-blue">未还</span>`;
}

async function renderBills() {
  if (!state.billMonth) state.billMonth = nowYM();
  $("#bill-month-label").textContent = monthLabel(state.billMonth);
  const urgent = state.settings?.urgent_days || 3;
  const data = await api(`/api/bills?month=${state.billMonth}`);
  const s = data.summary;
  $("#bill-sum").innerHTML = `
    <div class="cell"><div class="k">本期应还</div><div class="v">¥${fmtMoney(s.total)}</div></div>
    <div class="cell"><div class="k">已还</div><div class="v ok">¥${fmtMoney(s.paid)}</div></div>
    <div class="cell"><div class="k">未还</div><div class="v bad">¥${fmtMoney(s.unpaid)}</div></div>`;
  const list = $("#bills-list");
  list.innerHTML = data.cards.map((r) => {
    const face = r.image_url
      ? `<img class="face" src="${r.image_url}" alt="">`
      : `<div class="face" style="background:${esc(r.color || "#2d3a5c")}"></div>`;
    return `
      <div class="bill-row" data-id="${r.card_id}">
        ${face}
        <div class="mid">
          <div class="bn">${esc(r.name)}</div>
          <div class="bs">${r.has_bill && r.due_date ? `还款日 ${r.due_date.slice(5)} · ${state.billMonth} 期` : `${esc(r.bank || "")} · 本期未录入`}</div>
        </div>
        ${r.has_bill ? `<div class="amt">¥${fmtMoney(r.amount)}</div>` : ""}
        ${billBadge(r, urgent)}
      </div>
      <div class="bill-hist hidden" data-hist="${r.card_id}"></div>`;
  }).join("");
  /* 展开状态记忆：重渲染后恢复已展开的单卡历史 */
  for (const id of state.billHist) await fillBillHist(id);
}

async function fillBillHist(cardId) {
  const box = $(`.bill-hist[data-hist="${cardId}"]`);
  if (!box) return;
  const rows = await api(`/api/cards/${cardId}/bills`);
  const cur = state.billMonth;
  const past = rows.filter((b) => b.period !== cur);
  const pastSum = past.reduce((a, b) => a + (b.paid ? b.amount : b.amount), 0);
  const item = (b) => `
    <div class="h-row">
      <span>${b.period} 期${b.period === cur ? ' <span class="badge badge-deep">本期</span>' : ""}</span>
      <span>${b.due_date || "--"} · ¥${fmtMoney(b.amount)}
        <button class="h-toggle ${b.paid ? "ok" : ""}" data-id="${cardId}" data-period="${b.period}"
          data-paid="${b.paid ? 1 : 0}" data-due="${b.due_date || ""}" data-amount="${b.amount}"
          title="${b.paid ? "撤销已还" : "标记已还"}">${b.paid ? "已还" : "未还"}</button></span>
    </div>`;
  const FOLD = 5;
  const head = `
    <div class="h-row h-head">
      <span>该卡共 ${rows.length} 期账单${past.length ? ` · 往期合计 ¥${fmtMoney(pastSum)}` : ""}</span>
      <button class="h-close" data-id="${cardId}" title="收起">×</button>
    </div>`;
  let body = "";
  if (rows.length <= FOLD) {
    body = rows.map(item).join("");
  } else {
    body = rows.slice(0, FOLD).map(item).join("") + `
      <details class="h-fold"><summary>共 ${rows.length} 期 · 展开剩余 ${rows.length - FOLD} 期</summary>
        ${rows.slice(FOLD).map(item).join("")}</details>`;
  }
  box.innerHTML = head + `<div class="h-rows">${body}</div>`;
  box.classList.remove("hidden");
}

/* 行点击展开/收起单卡历史（点按钮类元素不触发） */
$("#bills-list")?.addEventListener("click", async (e) => {
  const tg = e.target;
  const hTg = tg.closest(".h-toggle");
  if (hTg) {                            /* 历史期次直接打卡 */
    const paid = hTg.dataset.paid === "1";
    await api(`/api/cards/${hTg.dataset.id}/bill`, { method: "POST",
      body: { period: hTg.dataset.period, paid: !paid,
              due_date: hTg.dataset.due, amount: Number(hTg.dataset.amount || 0) } });
    toast(!paid ? "已标记还清" : "已撤销，恢复未还");
    await renderBills(); await refreshOverview();
    return;
  }
  if (tg.closest(".h-close")) {
    const id = Number(tg.closest(".h-close").dataset.id);
    state.billHist.delete(id);
    $(`.bill-hist[data-hist="${id}"]`)?.classList.add("hidden");
    return;
  }
  const row = tg.closest(".bill-row");
  if (!row) return;
  const id = Number(row.dataset.id);
  const box = $(`.bill-hist[data-hist="${id}"]`);
  if (!box) return;
  if (box.classList.contains("hidden")) {
    state.billHist.add(id);
    await fillBillHist(id);
  } else {
    state.billHist.delete(id);
    box.classList.add("hidden");
  }
});

$("#bill-prev")?.addEventListener("click", async () => {
  state.billMonth = shiftMonth(state.billMonth, -1); await renderBills();
});
$("#bill-next")?.addEventListener("click", async () => {
  state.billMonth = shiftMonth(state.billMonth, 1); await renderBills();
});

/* 补录往期弹窗 */
let baCardSel = null;
$("#btn-bill-add")?.addEventListener("click", () => {
  const cards = state.overview?.cards || [];
  baCardSel = buildSelect($("#ba-card"), { options: cards.map((c) => ({ val: String(c.id), label: c.name })),
    onChange: () => {
      const c = (state.overview?.cards || []).find((x) => x.id === Number(baCardSel.get()));
      if (c && $("#ba-period").value === (state.billMonth || nowYM())) $("#ba-due").value = c.next_due || "";
    } });
  $("#ba-period").value = state.billMonth || nowYM();
  const first = cards[0];
  $("#ba-due").value = first?.next_due || "";
  $("#ba-amount").value = "";
  $("#ba-paid").checked = false;
  $("#billadd-mask").classList.remove("hidden");
});
$("#btn-ba-cancel")?.addEventListener("click", () => $("#billadd-mask").classList.add("hidden"));
$("#btn-ba-go")?.addEventListener("click", async () => {
  const id = Number(baCardSel?.get());
  const period = $("#ba-period").value;
  const due = $("#ba-due").value;
  if (!/^\d{4}-\d{2}$/.test(period)) return toast("账单期格式应为 YYYY-MM");
  if (!due) return toast("还款截止日必填");
  const amount = Number($("#ba-amount").value || 0);
  await api(`/api/cards/${id}/bill`, { method: "POST",
    body: { period, due_date: due, amount, paid: $("#ba-paid").checked } });
  $("#billadd-mask").classList.add("hidden");
  toast("账单已保存");
  await renderBills(); await refreshOverview();
});

/* ---------------------------------------------------------------- 待办月历（1.2.0：日期条 ↔ 月历双视图） */
function applyTodoView() {
  const mcal = state.todoView === "mcal";
  $("#todo-datebar-wrap")?.classList.toggle("hidden", mcal);
  $("#todo-mcal-wrap")?.classList.toggle("hidden", !mcal);
  $$("#todo-seg .seg-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.tview === state.todoView));
  if (mcal) renderMcal();
}
$$("#todo-seg button").forEach((b) =>
  b.addEventListener("click", () => {
    state.todoView = b.dataset.tview;
    localStorage.setItem("fiscus-todo-view", state.todoView);
    applyTodoView();
  }));

async function renderMcal() {
  if (!state.mcalMonth) state.mcalMonth = nowYM();
  $("#mcal-title").textContent = monthLabel(state.mcalMonth);
  const cal = await api(`/api/bills/calendar?month=${state.mcalMonth}`);
  const [y, m] = state.mcalMonth.split("-").map(Number);
  const firstDow = (new Date(y, m - 1, 1).getDay() + 6) % 7;   // 周一开头
  const last = new Date(y, m, 0).getDate();
  const cells = [];
  for (let i = 0; i < firstDow; i++) cells.push(`<div class="cell blank"></div>`);
  for (let d = 1; d <= last; d++) {
    const iso = `${state.mcalMonth}-${String(d).padStart(2, "0")}`;
    const evs = cal.days[iso] || [];
    const repays = evs.filter((e) => e.kind === "repay");
    const hasBill = evs.some((e) => e.kind === "bill");
    const marks = repays.map((e) =>
      `<span class="mk mk-${e.state === "paid" ? "ok" : e.state}"></span>`).join("");
    const billDot = hasBill ? `<span class="mk mk-bill"></span>` : "";
    cells.push(`<div class="cell${iso === cal.today ? " today" : ""}${iso === state.mcalPicked ? " picked" : ""}"
      data-date="${iso}"><span class="d">${d}</span>
      ${(marks || billDot) ? `<span class="marks">${marks}${billDot}</span>` : ""}</div>`);
  }
  $("#mcal-grid").innerHTML = cells.join("");
  if (state.mcalPicked) await renderMcalDay(state.mcalPicked);
}

async function renderMcalDay(iso) {
  const box = $("#mcal-day");
  const cal = await api(`/api/bills/calendar?month=${iso.slice(0, 7)}`);
  const evs = (cal.days[iso] || []);
  const repays = evs.filter((e) => e.kind === "repay");
  const bills = evs.filter((e) => e.kind === "bill");
  let html = `<div class="mday-title">${monthLabel(iso.slice(0, 7))} ${Number(iso.slice(8))} 日</div>`;
  html += repays.map((e) => `
    <div class="day-item">
      <div class="face" style="background:${esc(e.color || "#2d3a5c")}"></div>
      <div class="mid"><div class="bn">${esc(e.name)}</div>
        <div class="bs">¥${fmtMoney(e.amount)} · ${e.due_date}</div></div>
      <button class="mday-check ${e.paid ? "done" : ""}" data-id="${e.card_id}"
        data-period="${e.period}" data-due="${e.due_date}" data-amount="${e.amount}"
        title="${e.paid ? "撤销已还" : "标记已还"}">✓</button>
    </div>`).join("");
  if (bills.length) {
    html += `<div class="day-item info"><div class="face ghost"></div>
      <div class="mid"><div class="bn">账单日出账</div>
      <div class="bs">${bills.map((b) => esc(b.name)).join("、")}</div></div></div>`;
  }
  if (!repays.length && !bills.length) {
    html += `<div class="empty-tip">这一天没有安排。</div>`;
  }
  box.innerHTML = html;
}

$("#mcal-grid")?.addEventListener("click", async (e) => {
  const cell = e.target.closest(".cell[data-date]");
  if (!cell) return;
  state.mcalPicked = cell.dataset.date;
  $$("#mcal-grid .cell").forEach((c) =>
    c.classList.toggle("picked", c.dataset.date === state.mcalPicked));
  await renderMcalDay(state.mcalPicked);
});
$("#mcal-day")?.addEventListener("click", async (e) => {
  const btn = e.target.closest(".mday-check");
  if (!btn) return;
  const paid = btn.classList.contains("done");
  await api(`/api/cards/${btn.dataset.id}/bill`, { method: "POST",
    body: { period: btn.dataset.period, paid: !paid,
            due_date: btn.dataset.due, amount: Number(btn.dataset.amount || 0) } });
  toast(!paid ? "已标记还清" : "已撤销，提醒恢复");
  await refreshOverview();
  await renderMcal();
});
$("#mcal-prev")?.addEventListener("click", async () => {
  state.mcalMonth = shiftMonth(state.mcalMonth, -1); state.mcalPicked = null;
  $("#mcal-day").innerHTML = ""; await renderMcal();
});
$("#mcal-next")?.addEventListener("click", async () => {
  state.mcalMonth = shiftMonth(state.mcalMonth, 1); state.mcalPicked = null;
  $("#mcal-day").innerHTML = ""; await renderMcal();
});
$("#mcal-today")?.addEventListener("click", async () => {
  state.mcalMonth = nowYM(); state.mcalPicked = null;
  $("#mcal-day").innerHTML = ""; await renderMcal();
});

/* ---------------------------------------------------------------- 卡片编辑弹窗 */
function openCardModal(id = null) {
  state.editId = id;
  state.editImageFile = null;
  state.editImageCleared = false;
  state.editBankLogoFile = null;
  state.editBankLogoCleared = false;
  const c = id ? state.overview.cards.find((x) => x.id === id) : null;
  $("#card-modal-title").textContent = id ? "编辑卡片" : "添加卡片";
  $("#f-name").value = c?.name || "";
  $("#f-bank").value = c?.bank || "";
  $("#f-debit").checked = c?.card_type === "debit";
  syncDebitRows();
  $("#f-repay").value = c?.repay_day || 5;
  $("#f-bill").value = c?.bill_day || 0;
  $("#f-limit").value = c?.limit_amount || "";
  networkSel.set(c?.network || "");
  $("#f-level").value = c?.level || "";
  $("#f-notes").value = c?.notes || "";
  $("#f-color-hex").value = (c?.color || PALETTE[2]).toUpperCase();
  renderPalette($("#f-palette"), $("#f-color-hex").value);
  bindColorHex($("#f-color-hex"), $("#f-palette"));
  const pv = $("#f-image-preview");
  pv.innerHTML = c?.image_url ? `<img src="${esc(c.image_url)}">` : "";
  $("#btn-f-image-clear").classList.toggle("hidden", !c?.image_url);
  const bpv = $("#f-bank-logo-preview");
  bpv.innerHTML = c?.bank_logo_url ? `<img src="${esc(c.bank_logo_url)}">` : "";
  $("#btn-f-bank-logo-clear").classList.toggle("hidden", !c?.bank_logo_url);
  $("#btn-card-delete").classList.toggle("hidden", !id);
  $("#modal-mask").classList.remove("hidden");
}
function closeCardModal() {
  $("#modal-mask").classList.add("hidden");
}
/* 借记卡勾选联动：隐藏还款日/账单日（借记卡无账单） */
function syncDebitRows() {
  const debit = $("#f-debit").checked;
  $("#row-repay").classList.toggle("hidden", debit);
  $("#row-bill").classList.toggle("hidden", debit);
}
$("#f-debit")?.addEventListener("change", syncDebitRows);
$("#btn-card-modal-close")?.addEventListener("click", closeCardModal);
$("#modal-mask")?.addEventListener("click", (e) => {
  if (e.target === e.currentTarget) closeCardModal();   /* 照 SubDeck：仅点遮罩空白处关闭 */
});
$("#btn-add-card")?.addEventListener("click", () => openCardModal());
$("#btn-detail-edit")?.addEventListener("click", () => {
  const id = state.detailId;      /* closeDetail 会清空 detailId，先取值 */
  closeDetail();
  openCardModal(id);
});
$("#btn-card-delete")?.addEventListener("click", () => {
  if (!state.editId) return;
  deleteCardFlow(state.editId, $("#f-name").value || "该卡", closeCardModal);
});
$("#f-image")?.addEventListener("change", () => {
  const file = $("#f-image").files[0];
  if (!file) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) { toast("仅支持 PNG / JPG / WebP"); return; }
  if (file.size > 4 * 1024 * 1024) { toast("图片不能超过 4MB"); return; }
  state.editImageFile = file;
  state.editImageCleared = false;
  $("#f-image-name").textContent = file.name;
  const reader = new FileReader();
  reader.onload = () => { $("#f-image-preview").innerHTML = `<img src="${reader.result}">`; };
  reader.readAsDataURL(file);
});
$("#btn-f-image-clear")?.addEventListener("click", () => {
  state.editImageFile = null;
  state.editImageCleared = true;
  $("#f-image-preview").innerHTML = "";
  $("#f-image-name").textContent = "未选择";
  $("#btn-f-image-clear").classList.add("hidden");
});
$("#f-bank-logo")?.addEventListener("change", () => {
  const file = $("#f-bank-logo").files[0];
  if (!file) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) { toast("仅支持 PNG / JPG / WebP"); return; }
  if (file.size > 2 * 1024 * 1024) { toast("图片不能超过 2MB"); return; }
  state.editBankLogoFile = file;
  state.editBankLogoCleared = false;
  $("#f-bank-logo-name").textContent = file.name;
  const reader = new FileReader();
  reader.onload = () => { $("#f-bank-logo-preview").innerHTML = `<img src="${reader.result}">`; };
  reader.readAsDataURL(file);
});
$("#btn-f-bank-logo-clear")?.addEventListener("click", () => {
  state.editBankLogoFile = null;
  state.editBankLogoCleared = true;
  $("#f-bank-logo-preview").innerHTML = "";
  $("#f-bank-logo-name").textContent = "未选择";
  $("#btn-f-bank-logo-clear").classList.add("hidden");
});
$("#btn-card-save")?.addEventListener("click", async () => {
  const name = $("#f-name").value.trim();
  if (!name) { toast("请填写卡名"); return; }
  const body = {
    name, bank: $("#f-bank").value.trim(),
    card_type: $("#f-debit").checked ? "debit" : "credit",
    repay_day: +($("#f-repay").value || 5), bill_day: +($("#f-bill").value || 0),
    limit: +($("#f-limit").value || 0), notes: $("#f-notes").value.trim(),
    network: String(networkSel.get() || "").trim(), level: $("#f-level").value.trim(),
    color: readHex($("#f-color-hex"), PALETTE[2]),
  };
  let cardId = state.editId;
  try {
    if (cardId) {
      await api(`/api/cards/${cardId}`, { method: "PUT", body });
    } else {
      const created = await api("/api/cards", { method: "POST", body });
      cardId = created.id;
    }
    if (state.editImageFile) {
      const fd = new FormData();
      fd.append("file", state.editImageFile);
      await api(`/api/cards/${cardId}/image`, { method: "POST", body: fd });
    } else if (state.editImageCleared) {
      await api(`/api/cards/${cardId}/image`, { method: "DELETE" });
    }
    if (state.editBankLogoFile) {
      const fd = new FormData();
      fd.append("file", state.editBankLogoFile);
      await api(`/api/cards/${cardId}/bank-logo`, { method: "POST", body: fd });
    } else if (state.editBankLogoCleared) {
      await api(`/api/cards/${cardId}/bank-logo`, { method: "DELETE" });
    }
    toast("已保存");
    closeCardModal();
    await refreshOverview();
  } catch (ex) { toast(ex.message); }
});
/* 色块双色预览（照抄 SubDeck v1.6.15）：左上=浅色模式色，右下=深色模式提亮色（L+8/上限 78，与主题注入规则一致） */
function hexToHsl(hex) {
  const m = hex.replace("#", "");
  const r = parseInt(m.slice(0, 2), 16) / 255, g = parseInt(m.slice(2, 4), 16) / 255, b = parseInt(m.slice(4, 6), 16) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > .5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  return [h, s * 100, l * 100];
}
function accentGrad(c) {
  const [h, s, l] = hexToHsl(c);
  return `linear-gradient(135deg, ${c} 50%, hsl(${h | 0} ${s | 0}% ${Math.min(l + 8, 78).toFixed(1)}%) 50%)`;
}
function renderPalette(box, active) {
  box.innerHTML =
    `<button class="theme-swatch default ${!active ? "on" : ""}" data-c="" title="默认蓝"></button>` +
    PALETTE.map((c) =>
      `<button class="theme-swatch ${c === active ? "on" : ""}" data-c="${c}" style="background:${accentGrad(c)}" title="${c}"></button>`).join("");
}
/* 色号输入框为唯一真值源（SubDeck 同款）：色块点击回填输入框，输入合法时刷新高亮 */
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
function bindColorHex(hexEl, paletteBox) {
  if (!hexEl || !paletteBox) return;
  hexEl.addEventListener("input", () => {
    const v = hexEl.value.trim().toUpperCase();
    if (HEX_RE.test(v)) renderPalette(paletteBox, v);
  });
  $$(".theme-swatch", paletteBox).forEach((el) => el.addEventListener("click", () => {
    hexEl.value = el.dataset.c.toUpperCase();
    renderPalette(paletteBox, el.dataset.c);
  }));
}
function readHex(hexEl, fallback = "") {
  const v = (hexEl?.value || "").trim().toUpperCase();
  return HEX_RE.test(v) ? v : fallback;
}
/* 恢复默认主题色（照 SubDeck btn-theme-reset：直接保存空值回默认色） */
$("#btn-set-color-reset")?.addEventListener("click", async () => {
  try {
    await api("/api/settings", { method: "PUT", body: { theme_color: "" } });
    state.settings = await api("/api/settings");
    applyBrand(); fillSettings();
    toast("已恢复默认主题色");
  } catch (ex) { toast(ex.message); }
});

/* ---------------------------------------------------------------- 银行显示名 */
function bankNameMap() {
  try { return JSON.parse(state.settings?.bank_names || "{}") || {}; }
  catch { return {}; }
}
function bankDisplay(bank) {
  if (!bank) return bank;
  return bankNameMap()[bank.trim()] || bank;
}

/* 银行显示名折叠（照 SubDeck 回收记录手风琴骨架）：超过阈值折叠为汇总条，展开状态跨重渲染记忆 */
const BANK_FOLD_MAX = 5;
let bankFoldOpen = false;
const bankRowHTML = (from = "", to = "") => `
    <div class="bank-name-row">
      <input class="input bn-from" placeholder="完整银行名" maxlength="30" value="${esc(from)}">
      <span class="bn-arrow">→</span>
      <input class="input bn-to" placeholder="显示名" maxlength="30" value="${esc(to)}">
      <button class="icon-btn danger bn-del" title="删除">×</button>
    </div>`;

function renderBankNameRows(map) {
  const box = $("#bank-name-rows");
  if (!box) return;
  const entries = Object.entries(map || {});
  const rows = entries.map(([from, to]) => bankRowHTML(from, to)).join("");
  box.innerHTML = entries.length > BANK_FOLD_MAX
    ? `<details class="bank-fold"${bankFoldOpen ? " open" : ""}>
        <summary>银行显示名 ${entries.length} 条 · 点开编辑<span class="fold-arrow" aria-hidden="true"></span></summary>
        ${rows}
      </details>`
    : rows;
  $$(".bank-name-row .bn-del", box).forEach((el) =>
    el.addEventListener("click", () => el.closest(".bank-name-row").remove()));
}
/* toggle 不冒泡，用捕获监听把展开状态带到下一次重渲染 */
$("#bank-name-rows")?.addEventListener("toggle", (e) => {
  const fold = e.target.closest?.(".bank-fold");
  if (fold) bankFoldOpen = fold.open;
}, true);
function collectBankNameRows() {
  const map = {};
  $$("#bank-name-rows .bank-name-row").forEach((row) => {
    const from = $(".bn-from", row).value.trim();
    const to = $(".bn-to", row).value.trim();
    if (from) map[from] = to;
  });
  return map;
}
$("#btn-bank-name-add")?.addEventListener("click", () => {
  const box = $("#bank-name-rows");
  const fold = box.querySelector(".bank-fold");
  if (fold) {                        // 折叠态加行：先展开容器，行插到 details 内
    bankFoldOpen = true;
    fold.open = true;
    fold.insertAdjacentHTML("beforeend", bankRowHTML());
    $(".bn-del", fold.lastElementChild).addEventListener("click", () => fold.lastElementChild.remove());
    return;
  }
  const div = document.createElement("div");
  div.className = "bank-name-row";
  div.innerHTML = bankRowHTML();
  box.appendChild(div);
  $(".bn-del", div).addEventListener("click", () => div.remove());
});
$("#btn-bank-name-save")?.addEventListener("click", async () => {
  try {
    await api("/api/settings", { method: "PUT", body: { bank_names: collectBankNameRows() } });
    await loadSettings();
    toast("银行显示名已保存");
  } catch (ex) { toast(ex.message); }
});

/* ---------------------------------------------------------------- 设置页 */
/* 外观即改即存（照抄 SubDeck saveAppearance）：改一项立刻持久化并应用，多端下次打开自动一致 */
async function saveAppearance(patch, msg) {
  try {
    state.settings = await api("/api/settings", { method: "PUT", body: patch });
    applyBrand();
    fillSettings();
    if (msg) toast(msg);
  } catch (ex) { if (ex.message !== "unauthorized") toast("保存失败：" + ex.message); }
}
function bgPreviewUrl(val) {
  if (!val) return "";
  return val.startsWith("preset:") ? `/assets/bg/${val.slice(7)}.jpg` : `/api/brand/background?v=${Date.now() % 1e7}`;
}
function syncBgEditor(val) {
  document.querySelectorAll("#bg-presets .preset-swatch").forEach((b) =>
    b.classList.toggle("on", b.dataset.preset === val));
  const prev = $("#bg-preview");
  const url = bgPreviewUrl(val);
  prev.style.backgroundImage = url ? `url("${url}")` : "";
  prev.textContent = url ? "" : "未设置背景图";
}
function fillSettings() {
  const s = state.settings || {};
  $("#set-app-name").value = s.app_name || "";
  $("#set-color-hex").value = (s.theme_color || "").toUpperCase();
  renderPalette($("#set-palette"), s.theme_color || "");
  $("#icon-preview").innerHTML = s.brand_icon ? `<img src="/api/brand/icon?v=${Date.now() % 1e7}">` : "F";
  syncBgEditor(s.bg_image || "");
  $("#set-bg-mask").value = s.bg_mask ?? 35;
  $("#set-bg-mask-value").textContent = `${s.bg_mask ?? 35}%`;
  $("#set-login-title").value = s.login_title || "";
  $("#set-login-welcome").value = s.login_welcome || "";
  renderLoginControls(s);
  document.querySelectorAll('input[name="set-skin"]').forEach((r) => r.checked = r.value === (s.skin || "glass"));
  /* 实色风格下背景图编辑区禁用 + 提示（照抄 SubDeck 1.7.0） */
  const solidSkin = (s.skin || "glass") === "solid";
  const bgRow = $("#bg-image-row");
  if (bgRow) {
    bgRow.classList.toggle("bg-disabled", solidSkin);
    const solidNote = $("#bg-solid-note");
    if (solidNote) solidNote.hidden = !solidSkin;
  }
  if (state.me?.logged_in) updateBackupRollback();
  renderBankNameRows(bankNameMap());
  $("#set-todo-badge").checked = s.show_todo_badge !== false;
  $("#set-notify-on").checked = !!s.notify_enabled;
  $("#set-notify-emails").value = s.notify_emails || "";
  $("#set-lead").value = s.notify_lead_days ?? 3;
  $("#set-hour").value = s.notify_hour ?? 8;
  $("#set-smtp-host").value = s.smtp_host || "";
  $("#set-smtp-port").value = s.smtp_port ?? 465;
  $("#set-smtp-ssl").checked = !!s.smtp_ssl;
  $("#set-smtp-user").value = s.smtp_user || "";
  $("#set-smtp-pass").value = s.smtp_pass || "";
  $("#about-version").textContent = `v${state.me?.version || ""}`;

/* 关于页背景图自检：显示设置值与实际加载结果，便于远程排查 */
(function bgSelfCheck() {
  const el = document.getElementById("about-bg-status");
  if (!el) return;
  const s = state.settings || {};
  if (!s.bg_image) { el.textContent = "背景图：未设置（界面风格差异需要背景图作为载体）"; return; }
  const url = s.bg_image.startsWith("preset:") ? `/assets/bg/${s.bg_image.slice(7)}.jpg` : "/api/brand/background";
  const probe = new Image();
  probe.onload = () => { el.textContent = `背景图：${s.bg_image}（加载正常）`; };
  probe.onerror = () => { el.textContent = `背景图：${s.bg_image}（加载失败，请截图告知开发者）`; };
  probe.src = url;
})();
}
/* 外观面板即改即存事件（背景预设/关闭/遮罩/主题色/应用名/界面风格/登录页文案） */
$("#bg-presets")?.addEventListener("click", (e) => {
  const b = e.target.closest(".preset-swatch");
  if (!b) return;
  saveAppearance({ bg_image: b.dataset.preset }, "背景图已更新");
});
$("#btn-bg-clear")?.addEventListener("click", () => saveAppearance({ bg_image: "" }, "背景图已关闭"));
$("#set-bg-mask")?.addEventListener("input", () => {
  /* 拖动过程只做本地预览，松手（change）才落库 */
  const v = +$("#set-bg-mask").value;
  $("#set-bg-mask-value").textContent = `${v}%`;
  $("#app-bg")?.style.setProperty("--bg-mask-a", v / 100);
});
$("#set-todo-badge")?.addEventListener("change", async () => {
  await saveAppearance({ show_todo_badge: $("#set-todo-badge").checked },
    $("#set-todo-badge").checked ? "待办角标已开启" : "待办角标已关闭");
  renderTodo();
});
$("#set-bg-mask")?.addEventListener("change", () => saveAppearance({ bg_mask: +$("#set-bg-mask").value }, "遮罩浓度已保存"));
$("#set-bg-file")?.addEventListener("change", async () => {
  const f = $("#set-bg-file").files[0];
  if (!f) return;
  try {
    const fd = new FormData();
    fd.append("file", f);
    await api("/api/brand/background", { method: "POST", body: fd });
    state.settings = await api("/api/settings");
    fillSettings();
    applyBrand();
    toast("自定义背景已上传并生效");
  } catch (ex) { toast(ex.message); }
});
$("#set-palette")?.addEventListener("click", (e) => {
  const sw = e.target.closest(".theme-swatch");
  if (!sw) return;
  const v = sw.dataset.c.toUpperCase();
  $("#set-color-hex").value = v;
  renderPalette($("#set-palette"), v);
  saveAppearance({ theme_color: v }, "主题色已更新");
});
$("#set-color-hex")?.addEventListener("change", () => {
  const v = $("#set-color-hex").value.trim().toUpperCase();
  if (!HEX_RE.test(v)) { toast("色号格式应为 #RRGGBB"); renderPalette($("#set-palette"), state.settings?.theme_color || ""); $("#set-color-hex").value = (state.settings?.theme_color || "").toUpperCase(); return; }
  saveAppearance({ theme_color: v }, "主题色已更新");
});
$("#btn-set-color-reset")?.addEventListener("click", () => saveAppearance({ theme_color: "" }, "已恢复默认主题色"));
$("#set-app-name")?.addEventListener("change", () => {
  const v = $("#set-app-name").value.trim();
  if (v.length > 12) { toast("应用名称不超过 12 字"); fillSettings(); return; }
  saveAppearance({ app_name: v }, "应用名称已保存");
});
document.querySelectorAll('input[name="set-skin"]').forEach((r) => r.addEventListener("change", () => {
  saveAppearance({ skin: r.value }, "界面风格已保存");
}));
$("#set-login-title")?.addEventListener("change", () => saveAppearance({ login_title: $("#set-login-title").value.trim() }, "登录页标题已保存"));
$("#btn-login-title-reset")?.addEventListener("click", () => saveAppearance({ login_title: "" }, "已恢复默认"));
$("#set-login-welcome")?.addEventListener("change", () => saveAppearance({ login_welcome: $("#set-login-welcome").value.trim() }, "登录页欢迎语已保存"));
/* ---------------------------------------------------------------- 登录页设置控件（照抄 SubDeck renderLoginControls：
   背景六宫格选中态 + 上传行 + 遮罩滑杆 + 登录页图标预览，即改即存风格） */
function renderLoginControls(s) {
  const bg = s.login_bg || "";
  const isUpload = bg && !bg.startsWith("preset:") && bg !== "none";
  document.querySelectorAll("#login-bg-picker .bg-card").forEach((b) => {
    if (b.classList.contains("bg-upload")) return;
    b.classList.toggle("on", !isUpload && (b.dataset.bg || "") === bg);   /* 自定义上传后由 upload-line 呈现选中态 */
  });
  $("#login-bg-upload-line").classList.toggle("hidden", !isUpload);
  if (isUpload) $("#login-bg-upload-name").textContent = `已上传：${bg}`;
  $("#set-loginbg-mask").value = s.login_bg_mask ?? 45;
  $("#set-loginbg-mask-value").textContent = `${s.login_bg_mask ?? 45}%`;
  const pv = $("#login-icon-preview");
  if (s.login_icon) pv.innerHTML = `<img src="/api/brand/login-icon?v=${Date.now() % 1e7}" alt="">`;
  else pv.textContent = "F";
}
$("#login-bg-picker")?.addEventListener("click", (e) => {
  const b = e.target.closest(".bg-card[data-bg]");
  if (!b) return;   /* 点「自定义」走文件选择，不落 data-bg */
  saveAppearance({ login_bg: b.dataset.bg || "" }, "登录页背景已更新，退出登录即可查看");
});
$("#set-loginbg-mask")?.addEventListener("input", () => {
  $("#set-loginbg-mask-value").textContent = `${$("#set-loginbg-mask").value}%`;
});
$("#set-loginbg-mask")?.addEventListener("change", () => saveAppearance({ login_bg_mask: +$("#set-loginbg-mask").value }, "遮罩已保存"));
/* 自定义登录页背景上传 / 删除 */
$("#set-loginbg-file")?.addEventListener("change", async () => {
  const f = $("#set-loginbg-file").files[0];
  if (!f) return;
  try {
    const fd = new FormData();
    fd.append("file", f);
    await api("/api/brand/login-background", { method: "POST", body: fd });
    state.settings = await api("/api/settings");   /* 上传接口已写入设置，前端只同步状态 */
    fillSettings();
    toast("登录页背景已更新，退出登录即可查看");
  } catch (ex) { toast("上传失败：" + ex.message); }
  $("#set-loginbg-file").value = "";
});
$("#btn-login-bg-clear")?.addEventListener("click", async () => {
  try {
    await api("/api/brand/login-background", { method: "DELETE" });
    state.settings.login_bg = "";
    fillSettings();
    toast("已删除自定义背景，恢复主题渐变");
  } catch (ex) { toast("删除失败：" + ex.message); }
});
/* 登录页图标上传 / 删除（回落：品牌图标 → 标题首字母） */
$("#set-loginicon-file")?.addEventListener("change", async () => {
  const f = $("#set-loginicon-file").files[0];
  if (!f) return;
  try {
    const fd = new FormData();
    fd.append("file", f);
    await api("/api/brand/login-icon", { method: "POST", body: fd });
    state.settings = await api("/api/settings");
    fillSettings();
    toast("登录页图标已更新，退出登录即可查看");
  } catch (ex) { toast("上传失败：" + ex.message); }
  $("#set-loginicon-file").value = "";
});
$("#btn-loginicon-clear")?.addEventListener("click", async () => {
  try {
    await api("/api/brand/login-icon", { method: "DELETE" });
    state.settings = await api("/api/settings");
    fillSettings();
    toast("已删除登录页图标，恢复跟随品牌图标 / 首字母");
  } catch (ex) { toast("删除失败：" + ex.message); }
});
$("#set-icon")?.addEventListener("change", async () => {
  const f = $("#set-icon").files[0];
  if (!f) return;
  try {
    const fd = new FormData();
    fd.append("file", f);
    await api("/api/brand/icon", { method: "POST", body: fd });
    state.settings = await api("/api/settings");
    fillSettings();
    applyBrand();
    toast("图标已上传并生效");
  } catch (ex) { toast(ex.message); }
});
$("#btn-clear-icon")?.addEventListener("click", async () => {
  await api("/api/brand/icon", { method: "DELETE" });
  state.settings = await api("/api/settings");
  applyBrand(); fillSettings();
  toast("已恢复默认图标");
});
$("#btn-save-notify")?.addEventListener("click", async () => {
  try {
    await api("/api/settings", { method: "PUT", body: {
      notify_enabled: $("#set-notify-on").checked,
      notify_emails: $("#set-notify-emails").value,
      notify_lead_days: +$("#set-lead").value,
      notify_hour: +$("#set-hour").value,
      smtp_host: $("#set-smtp-host").value.trim(),
      smtp_port: +$("#set-smtp-port").value,
      smtp_ssl: $("#set-smtp-ssl").checked,
      smtp_user: $("#set-smtp-user").value.trim(),
      smtp_pass: $("#set-smtp-pass").value,
    } });
    state.settings = await api("/api/settings");
    fillSettings();
    toast("邮箱提醒已保存");
  } catch (ex) { toast(ex.message); }
});
$("#btn-test-notify")?.addEventListener("click", async () => {
  try {
    const r = await api("/api/notify/test", { method: "POST", body: {
      notify_emails: $("#set-notify-emails").value,
      notify_lead_days: +$("#set-lead").value,
      smtp_host: $("#set-smtp-host").value.trim(),
      smtp_port: +$("#set-smtp-port").value,
      smtp_ssl: $("#set-smtp-ssl").checked,
      smtp_user: $("#set-smtp-user").value.trim(),
      smtp_pass: $("#set-smtp-pass").value,
    } });
    toast(r.info || "已发送");
  } catch (ex) { toast(ex.message); }
});
$("#btn-theme")?.addEventListener("click", () =>
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
$("#btn-logout")?.addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" });
  location.reload();
});

/* ---------------------------------------------------------------- Tab 切换（底部栏 + 顶栏 topnav 共用，照 SubDeck data-nav 模式） */
$$(".tab-item, .topnav .nav-btn").forEach((el) =>
  el.addEventListener("click", () => switchTab(el.dataset.tab)));

/* 统一视图切换出口（唯一）：底栏/顶栏/帮助页跳转共用 */
async function switchTab(tab) {
  state.tab = tab;
  state.walletOpenId = null;      // 离开卡包即收起展开态
  $$(".tab-item, .topnav .nav-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === tab || (tab === "smtp-help" && b.dataset.tab === "settings")));
  ["cards", "todo", "bills", "settings", "smtp-help"].forEach((t) =>
    $(`#tab-${t}`).classList.toggle("hidden", t !== tab));
  if (tab === "smtp-help") loadSmtpGuide();   /* 教程内容按需拉取，本次会话只拉一次（照抄 SubDeck） */
  if (tab === "todo") { await refreshOverview(); applyTodoView(); }
  if (tab === "bills") await renderBills();
}

/* SMTP 授权码教程帮助页（照抄 SubDeck loadSmtpGuide） */
let smtpGuideLoaded = false;
async function loadSmtpGuide() {
  const box = $("#smtp-help-content");
  if (smtpGuideLoaded) return;
  box.textContent = "加载中…";
  try {
    const res = await fetch("/help/smtp", { cache: "no-cache" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    box.innerHTML = await res.text();
    smtpGuideLoaded = true;
  } catch (ex) {
    box.innerHTML = '<p class="muted">教程加载失败，请检查服务是否正常后重试：' + esc(ex.message) + "</p>";
  }
}
$("#link-smtp-guide")?.addEventListener("click", () => switchTab("smtp-help"));
$("#btn-smtp-back")?.addEventListener("click", () => switchTab("settings"));

/* ---------------------------------------------------------------- 启动 */
(async function init() {
  applyTheme(localStorage.getItem("fiscus-theme") ||
    (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  $$("#card-view-seg .seg-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.view === state.cardView));
  applyCardViewDom();
  try {
    if (!(await loadAll())) return;
  } catch (ex) { console.error(ex); return; }
  $("#view-login").classList.add("hidden");
  $("#view-app").classList.remove("hidden");
  $("#btn-logout").classList.toggle("hidden", !state.me.auth_required);
  applyBrand();
  fillSettings();
  renderSummary();
  renderCards();
  renderTodo();
})();

/* ---------------------------------------------------------------- 数据备份：导出 / 导入 / 回滚（照抄 SubDeck v1.6.11 逻辑） */
function updateBackupRollback() {
  api("/api/import-status").then((r) => {
    $("#btn-rollback")?.classList.toggle("hidden", !r.has_rollback);
  }).catch(() => {});
}
(function () {
  const mask = $("#export-mask");
  const btnExport = $("#btn-export");
  if (!btnExport || !mask) return;
  const btnRollback = $("#btn-rollback");
  const note = $("#backup-note");

  /* 导出：弹选项 → 下载 → 按是否含敏感给出对应提醒 */
  btnExport.addEventListener("click", () => mask.classList.remove("hidden"));
  const closeMask = () => mask.classList.add("hidden");
  $("#btn-export-cancel")?.addEventListener("click", closeMask);
  $("#btn-export-cancel2")?.addEventListener("click", closeMask);
  mask.addEventListener("click", (e) => { if (e.target === mask) closeMask(); });
  $("#btn-export-go").addEventListener("click", async () => {
    const sensitive = $("#export-sensitive").checked ? 1 : 0;
    closeMask();
    try {
      const resp = await fetch(`/api/export?sensitive=${sensitive}`, { credentials: "same-origin" });
      if (!resp.ok) throw new Error("HTTP " + resp.status);
      const blob = await resp.blob();
      const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = `fiscus-backup-${stamp}.zip`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      toast(sensitive
        ? "导出成功：文件含授权码等隐私敏感信息，请妥善保管"
        : "导出成功：已剔除敏感信息");
    } catch { toast("导出失败，请重试"); }
  });

  /* 导入：选文件 → 确认覆盖 → 上传 → 全量刷新 */
  const fileInput = $("#import-file");
  $("#btn-import")?.addEventListener("click", () => fileInput.click());
  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    askConfirm("确认导入", "导入将覆盖当前全部卡片、账单与设置（图片以备份包为准）。导入前会自动留档，可一键回滚到导入前。确定导入 " + file.name + " ？",
      async () => {
        const fd = new FormData();
        fd.append("file", file);
        try {
          const r = await fetch("/api/import", { method: "POST", body: fd, credentials: "same-origin" });
          const j = await r.json();
          if (!r.ok) throw new Error(j.detail || "HTTP " + r.status);
          toast(j.sensitive
            ? "导入成功（备份包含敏感信息）"
            : "导入成功（备份包不含敏感信息，相关设置保留本地现状）");
          state.settings = await api("/api/settings");
          await refreshOverview();
          applyBrand(); fillSettings();
          btnRollback.classList.remove("hidden");
          note.textContent = "上次导入：" + (j.exported_at || "").slice(0, 10) + " 的备份包 · 卡片 " + (j.cards || 0) + " 张 · 图片 " + j.assets + " 张";
        } catch (e) { toast("导入失败：" + e.message); }
      });
  });

  /* 回滚：恢复到最近一次导入前 */
  btnRollback?.addEventListener("click", () => {
    askConfirm("确认回滚", "回滚将恢复到最近一次导入前的状态（回滚后存档作废）。确定？", async () => {
      try {
        const r = await fetch("/api/import/rollback", { method: "POST", credentials: "same-origin" });
        const j = await r.json();
        if (!r.ok) throw new Error(j.detail || "HTTP " + r.status);
        toast("已回滚到导入前");
        state.settings = await api("/api/settings");
        await refreshOverview();
        applyBrand(); fillSettings();
        btnRollback.classList.add("hidden");
        note.textContent = "";
      } catch (e) { toast("回滚失败：" + e.message); }
    });
  });
})();

/* ---------------------------------------------------------------- 设置页左导航：点击平滑滚动 + 滚动高亮联动（照抄 SubDeck v1.6.9，仅 ≥820 显示） */
(function () {
  const nav = $("#settings-nav");
  if (!nav) return;
  nav.addEventListener("click", (e) => {
    const a = e.target.closest("a");
    if (!a) return;
    e.preventDefault();
    history.replaceState(null, "", a.getAttribute("href"));
    const target = document.querySelector(a.getAttribute("href"));
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  });
  const links = [...nav.querySelectorAll("a")];
  const groups = links.map((a) => document.querySelector(a.getAttribute("href"))).filter(Boolean);
  let ticking = false;
  function highlight() {
    ticking = false;
    let cur = -1;
    const ref = 96;   /* sticky 顶栏高度余量 */
    groups.forEach((g, i) => { if (g.getBoundingClientRect().top <= ref + 8) cur = i; });
    links.forEach((a, i) => a.classList.toggle("on", i === cur));
  }
  document.addEventListener("scroll", () => {
    if (!ticking) { ticking = true; requestAnimationFrame(highlight); }
  }, { passive: true });
  highlight();
})();
