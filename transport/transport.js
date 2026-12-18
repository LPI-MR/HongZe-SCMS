// ===== transport 模块脚本（调度看板）=====
// 公共导航栏由 /common/fetch.js 加载；车次数据由 trips-store.js 共享
// （PostgreSQL 持久化），信息录入页（transport-entry.html）提交后本页
// 每 5 秒直接拉取 /api/trips 最新数据自动同步显示
(function () {
  'use strict';

  // 本页对应的导航路径（与 navbar.html 中 data-path 一致）
  // 调度看板与车次实时进度独立页（progress.html）共享本脚本，由页面提前声明
  const NAV_PATH = window.HZ_NAV_PATH || '运输调度管理 / 调度看板';

  // 设置导航栏选中态：子项高亮 + 展开父级菜单
  function setActiveNav() {
    const navbar = document.getElementById('navbar');
    if (!navbar) return;

    navbar.querySelectorAll('.active').forEach(el => el.classList.remove('active'));

    const item = navbar.querySelector(`[data-path="${NAV_PATH}"]`);
    if (item) {
      item.classList.add('active');
      const group = item.closest('.nav-group');
      if (group) group.classList.add('open');
    }
  }

  // 导航栏为异步加载：已加载则直接设置，否则等待 navbar:loaded 事件
  const navbar = document.getElementById('navbar');
  if (navbar && navbar.children.length) {
    setActiveNav();
  } else {
    document.addEventListener('navbar:loaded', setActiveNav, { once: true });
  }

  /* ==================== 调度看板 ==================== */

  const store = window.TripsStore;
  const MODES = store.MODES;
  const MODE_KEYS = store.MODE_KEYS;
  const isDone = store.isDone;
  const esc = store.esc;

  // KPI 卡片图标
  const ICONS = {
    total: '<svg viewBox="0 0 24 24"><path d="M12 3 3 8l9 5 9-5-9-5z"/><path d="m3 12.5 9 5 9-5"/></svg>',
    rail:  '<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="13" rx="2.5"/><path d="M5 9.5h14"/><path d="M9 13h.01M15 13h.01"/><path d="M8.5 16 6.5 20M15.5 16l2 4"/><path d="M7 21h10"/></svg>',
    inter: '<svg viewBox="0 0 24 24"><path d="M3.5 7.5h13l-3.2-3.2M20.5 16.5h-13l3.2 3.2"/></svg>',
    road:  '<svg viewBox="0 0 24 24"><path d="M3 16V8l7-2 5 3h4.5a1.5 1.5 0 0 1 1.5 1.5V16"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/><path d="M9.3 17.5h5.4"/></svg>',
    plan:  '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg>',
    arrive:'<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-5.6-6.5-10a6.5 6.5 0 0 1 13 0c0 4.4-6.5 10-6.5 10z"/><circle cx="12" cy="10.5" r="2.2"/></svg>',
  };

  // ===== 工具 =====

  // 共享车次数据（boot 时经 HZDB 缓存基座从数据库装载；定时刷新直拉 /api/trips）
  let state = { seq: 0, trips: [] };

  // 页面状态
  let filterMode = 'all';
  let orderQuery = '';   // 当前查询的订单号（空为不查询）
  let statQuery = '';    // 订单车次统计查询（空为全局视图；输入订单号后 KPI/通道卡仅统计该订单）

  // 亏吨预警阈值（%）：亏吨率超过该值标红
  const LOSS_THRESHOLD = 0.5;

  // 重量显示：保留 1 位小数并去掉尾零
  const fmtTons = v => Number(Number(v).toFixed(1));

  // 亏吨率展示片段：负值为溢吨；超过阈值标红
  function lossPartHTML(t) {
    const rate = store.lossRate(t);
    if (rate == null) return '';
    const text = rate < 0 ? `溢吨 ${Math.abs(rate).toFixed(2)}%` : `亏吨率 ${rate.toFixed(2)}%`;
    const cls = rate > LOSS_THRESHOLD ? 'bad' : 'ok';
    return ` <span class="loss-rate ${cls}">到库 ${fmtTons(t.actualTons)}吨 · ${text}</span>`;
  }

  // ===== 工具 =====
  const pad = n => String(n).padStart(2, '0');
  const hhmm = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const hhmmss = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

  const els = {
    kpi: document.getElementById('kpi-grid'),
    list: document.getElementById('trip-list'),
    lastUpdate: document.getElementById('last-update'),
    orderInput: document.getElementById('order-input'),
    orderBtn: document.getElementById('order-btn'),
    orderSuggestions: document.getElementById('order-suggestions'),
    orderBar: document.getElementById('order-bar'),
  };

  // 统计视图数据：有订单查询时仅统计该订单名下车次，否则为全部车次
  function visibleTrips() {
    const q = statQuery.trim().toUpperCase();
    if (!q) return state.trips;
    return state.trips.filter(t => (t.orderId || '').toUpperCase() === q);
  }

  // ===== 渲染：KPI 总览（仅调度看板，独立进度页无此区块）=====
  function renderKpi() {
    if (!els.kpi) return;
    const trips = visibleTrips();
    const stat = key => {
      const list = trips.filter(t => t.mode === key);
      const running = list.filter(t => !isDone(t)).length;
      return { total: list.length, running, done: list.length - running };
    };
    const rail = stat('rail'), inter = stat('inter'), road = stat('road');
    const totalRunning = trips.filter(t => !isDone(t)).length;

    // 重量统计：委托量为全部车次计划吨之和，到达量为已到货车次到货吨之和
    const planTons = trips.reduce((s, t) => s + (Number(t.tons) || 0), 0);
    const arrived = trips.filter(t => t.actualTons != null);
    const actualTons = arrived.reduce((s, t) => s + (Number(t.actualTons) || 0), 0);

    const cards = [
      { cls: '',       mode: 'all',   icon: ICONS.total,  label: '总车次',   value: trips.length,       unit: '车次', trend: `在途 ${totalRunning} · 完毕 ${trips.length - totalRunning}` },
      { cls: 'blue',   mode: 'rail',  icon: ICONS.rail,   label: '铁路直达', value: rail.total,         unit: '车次', trend: `在途 ${rail.running} · 完毕 ${rail.done}` },
      { cls: 'purple', mode: 'inter', icon: ICONS.inter,  label: '公铁联运', value: inter.total,        unit: '车次', trend: `在途 ${inter.running} · 完毕 ${inter.done}` },
      { cls: 'orange', mode: 'road',  icon: ICONS.road,   label: '汽运直达', value: road.total,         unit: '车次', trend: `在途 ${road.running} · 完毕 ${road.done}` },
      { cls: 'green',                 icon: ICONS.plan,   label: '委托量',   value: fmtTons(planTons),  unit: '吨',   trend: `${trips.length} 车次计划合计` },
      { cls: 'cyan',                  icon: ICONS.arrive, label: '到达量',   value: fmtTons(actualTons), unit: '吨',  trend: `已到 ${arrived.length}/${trips.length} 车` },
    ];

    els.kpi.innerHTML = cards.map(c => `
      <div class="kpi-card ${c.cls}" ${c.mode ? `data-mode="${c.mode}" title="点击查看${c.label}的详细车次"` : ''}>
        <div class="kpi-icon ${c.cls}">${c.icon}</div>
        <div class="kpi-info">
          <div class="kpi-label">${c.label}</div>
          <div class="kpi-value">${c.value}<span class="kpi-unit">${c.unit}</span></div>
          <div class="kpi-trend">${c.trend}</div>
        </div>
      </div>`).join('');
  }

  // 点击 KPI 卡片：跳转车次实时进度页（按该运输方式筛选；若已查询订单则同时带上订单号）
  if (els.kpi) els.kpi.addEventListener('click', e => {
    const card = e.target.closest('.kpi-card[data-mode]');
    if (!card) return;
    const params = new URLSearchParams();
    if (card.dataset.mode && card.dataset.mode !== 'all') params.set('mode', card.dataset.mode);
    const q = statQuery.trim();
    if (q) params.set('order', q);
    location.href = '/transport/progress.html' + (params.toString() ? '?' + params.toString() : '');
  });

  // ===== 订单车次统计：按订单号筛选 KPI 与通道卡（仅调度看板，不弹结果面板）=====
  const osInput = document.getElementById('os-input');
  const osBtn = document.getElementById('os-btn');
  const osClear = document.getElementById('os-clear');
  const osList = document.getElementById('os-suggestions');

  // 应用订单查询：KPI 与通道卡仅统计该订单名下车次；无匹配时保持全局视图
  function applyOrderStat() {
    const q = (osInput?.value || '').trim().toUpperCase();
    const exists = q && state.trips.some(t => (t.orderId || '').toUpperCase() === q);
    statQuery = exists ? q : '';
    renderKpi();
    renderChannels();
  }

  // 订单号输入建议（与全局车次订单号同步）
  function renderOrderStatSuggestions() {
    if (!osList) return;
    osList.innerHTML = [...new Set(state.trips.map(t => (t.orderId || '').trim()).filter(Boolean))]
      .map(id => `<option value="${esc(id)}"></option>`).join('');
  }

  if (osBtn) osBtn.addEventListener('click', applyOrderStat);
  if (osClear) osClear.addEventListener('click', () => {
    osInput.value = '';
    applyOrderStat();
  });
  if (osInput) osInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyOrderStat();
    }
  });

  // ===== 渲染：通道模式节点分布（各节点当前车次数，直观展示"到达哪一步"；仅调度看板）=====
  // 调度看板已移除通道卡区块：els.channel 为空时本函数不渲染（保留供 KPI 联动调用）
  function renderChannels() {
    if (!els.channel) return;
    const trips = visibleTrips();
    // 预设三种模式；存在自定义车次时追加自定义通道卡
    const keys = MODE_KEYS.slice();
    if (trips.some(t => t.mode === 'custom')) keys.push('custom');

    els.channel.innerHTML = keys.map(key => {
      const m = MODES[key];
      const list = trips.filter(t => t.mode === key);

      // 自定义通道：各车次节点链不同，按车次列出当前节点
      if (key === 'custom') {
        return `
          <div class="channel-card">
            <div class="channel-head">
              <span class="mode-badge custom">${m.name}</span>
              <span class="channel-count">${list.length} 车次</span>
            </div>
            <div class="custom-trip-list">
              ${list.map(t => `
                <div class="custom-trip">
                  <span>${esc(t.id)}</span>
                  <span class="cur">${esc(store.getNodes(t)[t.nodeIndex] || '-')}</span>
                </div>`).join('')}
            </div>
          </div>`;
      }

      // 按节点下标计数（公铁联运存在两个"到达"节点，须按下标而非名称统计）
      const counts = m.nodes.map((_, i) => list.filter(t => t.nodeIndex === i).length);
      // 汽运节点吨数：运输中=该车已拉合计；运输完毕=到库合计（人工填报）
      const nodeTonsHTML = i => {
        if (key !== 'road') return '';
        const sub = list.filter(t => t.nodeIndex === i);
        if (!sub.length) return '';
        if (i === 1) {
          const loaded = sub.reduce((s, t) => s + (Number(t.loadedTons) || 0), 0);
          return loaded ? `<span class="node-tons">已拉 ${fmtTons(loaded)}吨</span>` : '';
        }
        if (i === m.nodes.length - 1) {
          const actual = sub.reduce((s, t) => s + (Number(t.actualTons) || 0), 0);
          return actual ? `<span class="node-tons">到库 ${fmtTons(actual)}吨</span>` : '';
        }
        return '';
      };
      return `
        <div class="channel-card">
          <div class="channel-head">
            <span class="mode-badge ${key}">${m.name}</span>
            <span class="channel-count">${list.length} 车次</span>
          </div>
          <div class="channel-nodes">
            ${m.nodes.map((n, i) => `
              <div class="node-chip ${counts[i] ? 'active' : ''}">
                <span class="node-name">${n}</span>
                <span class="node-count">${counts[i]}</span>
                ${nodeTonsHTML(i)}
              </div>`).join('')}
          </div>
        </div>`;
    }).join('');
  }

  // ===== 渲染：车次进度列表（人工维护）=====
  function tripItemHTML(t) {
    const done = isDone(t);
    // 订单号：已关联则显示可点击链接（点击即查询该订单），否则显示未关联
    const orderPart = t.orderId
      ? `<a class="order-link" data-order="${esc(t.orderId)}" title="点击查询该订单名下车次">订单 ${esc(t.orderId)}</a> · `
      : '<span class="order-none">未关联订单</span> · ';
    // 已拉吨数（运输中人工填报）；到库吨数与亏吨率由 lossPartHTML 展示
    const tonHTML = t.loadedTons != null ? ` <span class="trip-tons">已拉 ${fmtTons(t.loadedTons)}吨</span>` : '';
    return `
      <div class="trip-item">
        <div class="trip-info">
          <div class="trip-id-row">
            <span class="trip-id">${esc(t.id)}</span>
            <span class="mode-badge ${t.mode}">${store.modeName(t)}</span>
            <span class="trip-status ${done ? 'done' : 'running'}">${done ? '已完成' : '进行中'}</span>
          </div>
          <div class="trip-meta">${orderPart}${esc(t.from)} → ${esc(t.to)} · ${esc(t.cargo)} ${t.tons}吨${tonHTML}${lossPartHTML(t)}</div>
        </div>
        <div class="trip-stepper">${store.stepperHTML(t)}</div>
        <div class="trip-time">${hhmm(t.time)}</div>
      </div>`;
  }

  function renderList() {
    if (!els.list) return;   // 调度看板已移除进度面板，仅独立进度页渲染列表
    // 订单号查询优先：查询状态下显示该订单名下全部车次（忽略方式筛选）
    const q = orderQuery.trim().toUpperCase();
    const list = state.trips
      .filter(t => q ? (t.orderId || '').toUpperCase() === q : (filterMode === 'all' || t.mode === filterMode))
      .slice()
      // 进行中在前，节点越靠前越上，其余按更新时间倒序
      .sort((a, b) => (isDone(a) - isDone(b)) || (a.nodeIndex - b.nodeIndex) || (b.time - a.time));

    renderOrderBar(q, list);
    els.list.innerHTML = list.length
      ? list.map(tripItemHTML).join('')
      : '<div class="trip-empty">暂无车次</div>';
  }

  // 查询结果条：订单名下车次统计（含计划/到货总重量与亏吨率）+ 清除查询
  function renderOrderBar(q, list) {
    if (!q) {
      els.orderBar.hidden = true;
      els.orderBar.innerHTML = '';
      return;
    }
    const running = list.filter(t => !isDone(t)).length;

    // 重量统计：计划总重按全部车次；亏吨率按已到货车次计算
    const arrived = list.filter(t => t.actualTons != null);
    const plan = list.reduce((s, t) => s + (Number(t.tons) || 0), 0);
    const actual = arrived.reduce((s, t) => s + (Number(t.actualTons) || 0), 0);
    const arrivedPlan = arrived.reduce((s, t) => s + (Number(t.tons) || 0), 0);
    const rate = arrived.length ? (arrivedPlan - actual) / arrivedPlan * 100 : null;
    const rateText = rate == null ? '—'
      : rate < 0 ? `溢吨 ${Math.abs(rate).toFixed(2)}%` : `亏吨率 ${rate.toFixed(2)}%`;
    const rateCls = rate == null ? '' : rate > LOSS_THRESHOLD ? 'bad' : 'ok';

    els.orderBar.hidden = false;
    els.orderBar.innerHTML = `
      <span class="order-bar-label">订单 <b>${esc(q)}</b> 名下车次</span>
      <span class="order-bar-stat">共 ${list.length} 车次 · 在途 ${running} · 完毕 ${list.length - running}</span>
      <span class="order-bar-stat">计划总重 ${fmtTons(plan)}吨 · 到货 ${fmtTons(actual)}吨（${arrived.length}/${list.length} 车）· <span class="loss-rate ${rateCls}">${rateText}</span></span>
      <button type="button" class="order-bar-clear">清除查询</button>`;
  }

  // 订单号输入建议：直读业务订单台账全部订单（含尚未发运车次的订单）
  // 台账不可用时降级为「现有车次的关联订单」
  function renderOrderSuggestions() {
    if (!els.orderSuggestions) return;
    let ids = [];
    try {
      ids = (store.ledgerOrderOptions() || []).map(o => o.code).filter(Boolean);
    } catch (e) { /* 降级 */ }
    if (!ids.length) {
      ids = [...new Set(state.trips.map(t => (t.orderId || '').trim()).filter(Boolean))];
    }
    els.orderSuggestions.innerHTML = ids.map(id => `<option value="${esc(id)}"></option>`).join('');
  }

  function renderAll() {
    renderKpi();
    renderOrderSuggestions();
    renderOrderStatSuggestions();
    renderList();
    if (els.lastUpdate) els.lastUpdate.textContent = hhmmss(Date.now());
  }

  // 设置筛选方式：同步筛选栏选中态并重渲染列表（KPI 跳转与手动点击共用）
  function setFilterMode(mode) {
    filterMode = mode;
    if (filterTabs) filterTabs.querySelectorAll('.tab')
      .forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    renderList();
  }

  // ===== 方式筛选（两个页面均有筛选栏）=====
  const filterTabs = document.getElementById('filter-tabs');
  if (filterTabs) filterTabs.addEventListener('click', e => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    setFilterMode(btn.dataset.mode);
  });

  // ===== 订单号查询 =====
  function doOrderSearch() {
    orderQuery = els.orderInput.value.trim();
    renderList();
  }

  if (els.orderBtn) els.orderBtn.addEventListener('click', doOrderSearch);

  if (els.orderInput) els.orderInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doOrderSearch();
    }
  });

  // 清除查询
  if (els.orderBar) els.orderBar.addEventListener('click', e => {
    if (!e.target.closest('.order-bar-clear')) return;
    orderQuery = '';
    els.orderInput.value = '';
    renderList();
  });

  // 点击车次行内的订单号链接，直接查询该订单（仅独立进度页有列表）
  if (els.list) els.list.addEventListener('click', e => {
    const link = e.target.closest('.order-link');
    if (!link) return;
    orderQuery = link.dataset.order;
    els.orderInput.value = orderQuery;
    renderList();
  });

  // ===== 数据同步（人工维护模式）：每 5 秒直拉最新车次数据，不做任何自动推进 =====
  // 拉取失败保持当前画面（HZAPI 已 toast 提示），下一轮继续重试
  async function refreshData() {
    try {
      const data = await HZAPI.get('/api/trips');  // {seq, trips}
      if (data && Array.isArray(data.trips)) {
        state = { seq: data.seq || 0, trips: data.trips };
        renderAll();
      }
    } catch (e) { /* 保持当前画面 */ }
  }

  // 启动：等 HZDB 缓存基座就绪后装载车次数据，再初始化定时同步与渲染
  async function boot() {
    await HZDB.ready();
    state = store.load();
    // 从调度看板 KPI 卡跳转而来：按 URL mode 参数预筛选（如 progress.html?mode=rail）
    const urlMode = new URLSearchParams(location.search).get('mode');
    if (urlMode && ['all'].concat(MODE_KEYS, ['custom']).indexOf(urlMode) !== -1) {
      setFilterMode(urlMode);
    }
    // 从订单车次统计「查看详细进度」跳转而来：预填订单号查询（如 progress.html?order=SO1013-001）
    const urlOrder = new URLSearchParams(location.search).get('order');
    if (urlOrder && els.orderInput) {
      orderQuery = urlOrder.trim();
      els.orderInput.value = orderQuery;
    }
    renderAll();
    setInterval(refreshData, 5000);
  }
  boot();
})();
