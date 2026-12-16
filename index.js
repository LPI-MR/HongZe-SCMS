// ===== 首页逻辑：真实数据聚合 + 模块入口 + 趋势图 + 最新动态 =====
// 数据层：HZDB 数据基座（bootstrap 全量缓存）只读聚合，本页不写入
(function () {
  'use strict';

  // XSS 防护：动态文案统一转义
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 时间戳 → YYYY-MM-DD（矿山动态用）
  function fmtDate(ts) {
    if (!ts) return '';
    const d = new Date(Number(ts));
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  // ===== 问候条 =====
  function renderGreet() {
    const h = new Date().getHours();
    const title =
      h < 6 ? '凌晨好' :
      h < 9 ? '早上好' :
      h < 12 ? '上午好' :
      h < 14 ? '中午好' :
      h < 18 ? '下午好' : '晚上好';
    document.getElementById('greetTitle').textContent = title + '，欢迎回来';

    const now = new Date();
    const weeks = ['日', '一', '二', '三', '四', '五', '六'];
    document.getElementById('greetDate').textContent =
      now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日' +
      ' 星期' + weeks[now.getDay()];
  }

  // ===== 数字滚动动画（沿用全站规范：800ms 三次方缓出 + 千分位）=====
  function animateValue(el, target, format) {
    const duration = 800;
    const start = performance.now();
    function frame(now) {
      const p = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = format(Math.round(target * eased));
      if (p < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  const wan = v => v.toLocaleString('zh-CN');   // 千分位整数

  // ===== KPI 聚合（口径与各模块台账统计卡保持一致）=====
  function renderKpis(contracts, mines, voyages) {
    // 合同总金额：全部合同金额合计（与合同台账合计口径一致）
    const totalAmount = contracts.reduce((s, c) => s + (Number(c.amount) || 0), 0);
    const executing = contracts.filter(c => c.status === '履行中').length;

    // 矿山：在用 / 总数
    const minesActive = mines.filter(m => m.status === 'active').length;

    // 航次：在途（装船中 + 在途）/ 总数
    const sailing = voyages.filter(v => v.status === 'loading' || v.status === 'sailing').length;

    const cards = [
      {
        id: 'kpiAmount',
        target: Math.round(totalAmount / 10000),
        format: v => '¥' + wan(v),
        unit: '万',
        note: '履行中 ' + executing + ' 份 / 共 ' + contracts.length + ' 份'
      },
      {
        id: 'kpiContracts',
        target: contracts.length,
        format: wan,
        unit: '份',
        note: '已完成 ' + contracts.filter(c => c.status === '已完成').length + ' 份'
      },
      {
        id: 'kpiMines',
        target: minesActive,
        format: wan,
        unit: '座',
        note: '共 ' + mines.length + ' 座矿山'
      },
      {
        id: 'kpiVoyages',
        target: sailing,
        format: wan,
        unit: '个',
        note: '共 ' + voyages.length + ' 个航次'
      }
    ];

    cards.forEach(c => renderKpiCard(c));
  }

  // 单卡渲染：数值滚动 + 单位 + 说明
  function renderKpiCard(c) {
    const el = document.getElementById(c.id);
    if (!el) return;
    const note = document.getElementById(c.id + 'Note');
    if (note) note.textContent = c.note;
    if (c.target > 0) {
      animateValue(el, c.target, c.format);
    } else {
      el.textContent = c.format(0);
    }
    const unit = document.getElementById(c.id + 'Unit');
    if (unit) unit.textContent = c.unit;
  }

  // ===== 业务模块入口（已上线模块直达功能页，其余进入门户页）=====
  const MODULES = [
    { name: '矿山管理', desc: '五大矿山档案与产能台账', href: '/mine/mine.html', live: true, tone: 'blue',
      path: 'M3 20L10 6l4 7 3-4 4 11z' },
    { name: '海运管理', desc: '航次台账与在途跟踪', href: '/ocean/ocean.html', live: true, tone: 'green',
      path: 'M4 13h16l-2 5H6z M8 13V8h8v5 M12 8V4 M2 21c1.5-1.2 3-1.2 4.5 0s3 1.2 4.5 0 3-1.2 4.5 0 3 1.2 4.5 0' },
    { name: '港口管理', desc: '装卸港口档案与现货参考', href: '/ports/ports.html', live: true, tone: 'orange',
      path: 'M5 21V5h11 M5 9h8 M16 5l5 4v3 M19 12v4 M19 16a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z' },
    { name: '铁路供应商管理', desc: '铁路运力与供应商档案', href: '/railway/railway.html', live: false, tone: 'purple',
      path: 'M5 3h14v11H5z M5 9h14 M9 14l-3 6 M15 14l3 6 M9 11.5h.01 M15 11.5h.01' },
    { name: '中转站点管理', desc: '中转站点与库存衔接', href: '/transfer/transfer.html', live: false, tone: 'blue',
      path: 'M6 6a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M18 6a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M12 20.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z M8.2 7.4l2.8 8.2 M15.8 7.4L13 15.6 M8.5 6h7' },
    { name: '仓储管理', desc: '仓库库存与出入库台账', href: '/warehouse/warehouse.html', live: true, tone: 'green',
      path: 'M3 21V9l9-6 9 6v12 M7 21v-6h10v6 M7 18h10 M3 21h18' },
    { name: '汽运车队', desc: '车队运力与调度台账', href: '/fleet/fleet.html', live: true, tone: 'orange',
      path: 'M2 6h12v11H2z M14 10h4l3 3.5V17h-7 M6.5 18.5a1.8 1.8 0 1 0 0-.01 M17 18.5a1.8 1.8 0 1 0 0-.01' },
    { name: '钢厂管理', desc: '钢厂客户与采购计划', href: '/steel/steel.html', live: true, tone: 'purple',
      path: 'M3 21V10l6 4v-4l6 4V6h6v15z M7 21v-3 M12 21v-3 M17 21v-3' }
  ];

  function renderModules() {
    const grid = document.getElementById('moduleGrid');
    if (!grid) return;
    grid.innerHTML = MODULES.map(m =>
      '<a class="module-card" href="' + esc(m.href) + '" title="' + esc(m.name) + '">' +
        '<span class="module-icon ' + m.tone + '">' +
          '<svg viewBox="0 0 24 24"><path d="' + m.path + '"/></svg>' +
        '</span>' +
        '<span class="module-info">' +
          '<span class="module-name">' + esc(m.name) + '</span>' +
          '<span class="module-desc">' + esc(m.desc) + '</span>' +
        '</span>' +
        '<span class="module-flag ' + (m.live ? 'live">已上线' : 'build">建设中') + '</span>' +
      '</a>'
    ).join('');
  }

  // ===== 合同金额趋势（近 6 个月，按 signDate 月份聚合，零依赖 SVG）=====
  function renderTrend(contracts) {
    const wrap = document.getElementById('trendChart');
    if (!wrap) return;

    // 近 6 个月键（YYYY-MM）
    const now = new Date();
    const months = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      months.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'));
    }
    const sums = months.map(m => ({ m, total: 0 }));
    contracts.forEach(c => {
      const k = String(c.signDate || '').slice(0, 7);
      const hit = sums.find(s => s.m === k);
      if (hit) hit.total += Number(c.amount) || 0;
    });

    const max = Math.max.apply(null, sums.map(s => s.total));
    if (max <= 0) {
      wrap.innerHTML = '<div class="trend-empty">近 6 个月暂无新签合同数据</div>';
      return;
    }

    // 画布：720 × 240，底部留月份标签区
    const W = 720, H = 240, base = 196, top = 24;
    const innerL = 16, innerR = 16;
    const slot = (W - innerL - innerR) / sums.length;
    const barW = 40;

    let svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="近 6 个月合同金额趋势">';
    // 横向网格线（3 条）
    [0.25, 0.5, 0.75].forEach(r => {
      const y = base - (base - top) * r;
      svg += '<line x1="' + innerL + '" y1="' + y + '" x2="' + (W - innerR) + '" y2="' + y +
        '" stroke="#F2F3F5" stroke-width="1"/>';
    });
    // 基线
    svg += '<line x1="' + innerL + '" y1="' + base + '" x2="' + (W - innerR) + '" y2="' + base +
      '" stroke="#E5E6EB" stroke-width="1"/>';

    sums.forEach((s, i) => {
      const cx = innerL + slot * i + slot / 2;
      const h = Math.max((s.total / max) * (base - top), 4);   // 有数据的最小可见高度
      const y = base - h;
      const valWan = (s.total / 10000).toFixed(1).replace(/\.0$/, '');
      svg += '<rect class="trend-bar" x="' + (cx - barW / 2) + '" y="' + y +
        '" width="' + barW + '" height="' + h + '" rx="4"><title>' +
        esc(s.m + '：¥' + valWan + ' 万') + '</title></rect>';
      // 数值标签
      svg += '<text x="' + cx + '" y="' + (y - 8) + '" text-anchor="middle" font-size="12" fill="#4E5969">' +
        esc(valWan) + '</text>';
      // 月份标签
      svg += '<text x="' + cx + '" y="' + (base + 22) + '" text-anchor="middle" font-size="12" fill="#86909C">' +
        esc(Number(s.m.slice(5)) + '月') + '</text>';
    });
    svg += '</svg>';
    wrap.innerHTML = svg;
  }

  // ===== 最新动态（合同 / 矿山 / 航次 最近记录合并倒序，不追踪删除事件）=====
  function renderActivity(contracts, mines, voyages) {
    const list = document.getElementById('activityList');
    if (!list) return;

    const items = [];
    contracts.forEach(c => {
      if (!c.signDate) return;
      items.push({ time: c.signDate, tone: 'blue', text: '签订合同「' + (c.name || c.code) + '」' });
    });
    mines.forEach(m => {
      const t = fmtDate(m.created_at);
      if (!t) return;
      items.push({ time: t, tone: 'green', text: '录入矿山「' + (m.short_name || m.mine_name) + '」' });
    });
    voyages.forEach(v => {
      if (!v.sail_date) return;
      items.push({
        time: v.sail_date, tone: 'orange',
        text: '「' + v.vessel_name + '」离港 ' + v.load_port + ' → ' + v.discharge_port
      });
    });

    // 时间均为 YYYY-MM-DD，字符串倒序即可
    items.sort((a, b) => b.time.localeCompare(a.time));

    if (!items.length) {
      list.innerHTML = '<li class="activity-empty">暂无动态数据</li>';
      return;
    }

    list.innerHTML = items.slice(0, 8).map(it =>
      '<li class="activity-item">' +
        '<span class="activity-dot ' + it.tone + '"></span>' +
        '<span class="activity-text">' + esc(it.text) + '</span>' +
        '<span class="activity-time">' + esc(it.time.slice(5)) + '</span>' +
      '</li>'
    ).join('');
  }

  // ===== KPI 卡点击进入对应模块 =====
  function bindKpiNav(clientView) {
    const ordersPage = '/business/orders.html';
    const map = clientView
      ? { kpiAmount: ordersPage, kpiContracts: ordersPage, kpiMines: ordersPage, kpiVoyages: ordersPage }
      : { kpiAmount: '/contracts/contracts.html', kpiContracts: '/contracts/contracts.html',
          kpiMines: '/mine/mine.html', kpiVoyages: '/ocean/ocean.html' };
    Object.keys(map).forEach(id => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('click', () => { location.href = map[id]; });
    });
  }

  // ===== 客户端视角：订单 KPI / 我的订单列表 / 最新车次动态 =====
  const MODE_LABEL = { road: '汽运直达', rail: '铁路直达', inter: '公铁联运', custom: '自定义通道' };

  function isClientView() {
    const u = window.HZAuth && window.HZAuth.user;
    return !!(u && u.role !== 'ops');
  }

  // 千分位整数
  function fmtN(v) {
    return (Number(v) || 0).toLocaleString('zh-CN');
  }

  // 拉取最新车次（失败按空处理，保证首页可渲染）
  async function fetchTrips() {
    try {
      const data = await HZAPI.get('/api/trips');
      return data && Array.isArray(data.trips) ? data.trips : [];
    } catch (e) {
      console.warn('车次数据拉取失败：', e);
      return [];
    }
  }

  // 客户端 KPI 卡图标（与口径对应：总订单=清单 / 总吨数=磅秤 / 在途订单=卡车 / 在途吨数=货船）
  const CLIENT_KPI_ICONS = {
    kpiAmount: '<svg viewBox="0 0 24 24"><path d="M8 3h9a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5"/><path d="M9 8h6"/><path d="M9 12h6"/><path d="M9 16h4"/></svg>',
    kpiContracts: '<svg viewBox="0 0 24 24"><path d="M12 3v4"/><path d="M4 7h16"/><path d="M9 7l-2 7a3 3 0 0 0 10 0l-2-7"/></svg>',
    kpiMines: '<svg viewBox="0 0 24 24"><path d="M3 16V8l7-2 5 3h4.5a1.5 1.5 0 0 1 1.5 1.5V16"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/><path d="M9.3 17.5h5.4"/></svg>',
    kpiVoyages: '<svg viewBox="0 0 24 24"><path d="M4 13h16l-2 5H6z"/><path d="M8 13V8h8v5"/><path d="M12 8V4"/><path d="M2 21c1.5-1.2 3-1.2 4.5 0s3 1.2 4.5 0 3-1.2 4.5 0 3 1.2 4.5 0"/></svg>',
  };

  // 客户端 KPI：总订单 / 总吨数 / 在途订单 / 在途吨数（订单含已终止不计入）
  function renderClientKpis(orders) {
    const list = orders.filter(o => o.status !== 'terminated');
    const tons = list.reduce((s, o) => s + (Number(o.cargoTotal) || 0), 0);
    const transit = list.filter(o => o.status === 'shipping' || o.status === 'shipped');
    const transitTons = transit.reduce((s, o) => s + (Number(o.cargoTotal) || 0), 0);

    // 卡片标题与图标按客户端口径改写
    const labels = { kpiAmount: '总订单', kpiContracts: '总吨数', kpiMines: '在途订单', kpiVoyages: '在途吨数' };
    Object.keys(labels).forEach(id => {
      const el = document.getElementById(id);
      const card = el && el.closest('.kpi-card');
      const lab = card && card.querySelector('.kpi-label');
      if (lab) lab.textContent = labels[id];
      const ico = card && card.querySelector('.kpi-icon');
      if (ico && CLIENT_KPI_ICONS[id]) ico.innerHTML = CLIENT_KPI_ICONS[id];
    });

    [
      { id: 'kpiAmount', target: list.length, format: wan, unit: '单', note: '全部有效订单' },
      { id: 'kpiContracts', target: tons, format: wan, unit: '吨', note: '订单总吨数合计' },
      { id: 'kpiMines', target: transit.length, format: wan, unit: '单', note: '执行中 / 已发运' },
      { id: 'kpiVoyages', target: transitTons, format: wan, unit: '吨', note: '在途订单吨数合计' },
    ].forEach(c => renderKpiCard(c));
  }

  // 「业务模块」面板 → 「我的订单」表格：一行一单，列为 订单号 / 品类 / 总吨数 / 状态，
  // 客户端订单状态三态：待运输 / 运输中 / 运输完成；点击行进入物流跟踪
  function renderClientOrders(orders) {
    const grid = document.getElementById('moduleGrid');
    if (!grid) return;
    const panel = grid.closest('.home-panel');
    if (panel) {
      const t = panel.querySelector('.panel-title');
      if (t) t.textContent = '我的订单';
      const s = panel.querySelector('.panel-sub');
      if (s) s.textContent = '订单号 · 品类 · 总吨数 · 状态';
    }

    const list = orders.filter(o => o.status !== 'terminated');
    if (!list.length) {
      grid.innerHTML = '<div class="trend-empty">暂无订单</div>';
      return;
    }
    // 状态三态映射：创建/业务阶段 → 待运输；发运中/发运完成 → 运输中；已完成 → 运输完成
    const state3 = o =>
      (o.status === 'completed' || o.status === 'done') ? ['运输完成', 'done']
      : (o.status === 'shipping' || o.status === 'shipped') ? ['运输中', 'transit']
      : ['待运输', 'build'];

    const rows = list.map(o => {
      const st = state3(o);
      return '<tr data-href="/transport/transport.html?order=' + encodeURIComponent(o.id || '') + '" title="查看该订单运输进度">' +
        '<td>' + esc(o.id) + '</td>' +
        '<td>' + esc(o.cargoName || '—') + '</td>' +
        '<td class="num">' + fmtN(o.cargoTotal) + '</td>' +
        '<td><span class="module-flag ' + st[1] + '">' + st[0] + '</span></td>' +
      '</tr>';
    }).join('');

    grid.innerHTML =
      '<table class="order-table">' +
        '<thead><tr><th>订单号</th><th>品类</th><th class="num">总吨数（吨）</th><th>状态</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>';

    grid.querySelectorAll('tr[data-href]').forEach(tr => {
      tr.addEventListener('click', () => { location.href = tr.getAttribute('data-href'); });
    });
  }

  // 「最新动态」→ 最新车次运输动态（按更新时间倒序取 8 条）
  function renderClientTrips(trips) {
    const list = document.getElementById('activityList');
    if (!list) return;
    const panel = list.closest('.home-panel');
    if (panel) {
      const s = panel.querySelector('.panel-sub');   // 「合同 / 矿山 / 航次」副标题删除
      if (s) s.remove();
    }

    if (!trips.length) {
      list.innerHTML = '<li class="activity-empty">暂无车次动态</li>';
      return;
    }
    const sorted = trips.slice().sort((a, b) => (b.time || 0) - (a.time || 0)).slice(0, 8);
    list.innerHTML = sorted.map(t => {
      const d = new Date(Number(t.time));
      const time = isNaN(d.getTime()) ? '' :
        String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0') +
        ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      const text = '「' + (t.id || '—') + '」' + (MODE_LABEL[t.mode] || t.mode || '—') +
        ' · ' + (t.cargo || '—') + ' ' + fmtN(t.tons) + '吨 · ' + (t.from || '—') + ' → ' + (t.to || '—');
      return '<li class="activity-item">' +
        '<span class="activity-dot ' + (isDoneTrip(t) ? 'green' : 'orange') + '"></span>' +
        '<span class="activity-text">' + esc(text) + '</span>' +
        '<span class="activity-time">' + esc(time) + '</span>' +
      '</li>';
    }).join('');
  }

  // 车次是否已完成（有实际到库重量视为完成；无 trips-store 时的轻量判断）
  function isDoneTrip(t) {
    return t && t.actualTons != null && t.actualTons !== '' && Number(t.actualTons) > 0;
  }

  // 等待登录角色就绪（auth-guard 异步拉取会话；超时兜底按运营端渲染）
  function waitAuthReady() {
    return new Promise(resolve => {
      if (window.HZAuth && window.HZAuth.user) return resolve();
      document.addEventListener('hz:auth-ready', () => resolve(), { once: true });
      setTimeout(resolve, 2000);
    });
  }

  // ===== 异步启动：待数据基座就绪后装载共享数据并渲染 =====
  async function boot() {
    await HZDB.ready();
    await waitAuthReady();
    renderGreet();

    // 数据层只读聚合；异常时按空数据处理，保证首页可渲染
    const arr = x => Array.isArray(x) ? x : [];
    const contracts = arr(HZDB.get('contracts'));
    const mines = arr(HZDB.get('mines'));
    const voyages = arr(HZDB.get('voyages'));

    // 客户端视角：订单 KPI + 我的订单列表 + 最新车次动态
    // （合同金额趋势面板由页面内脚本按角色隐藏，此处跳过其数据渲染）
    if (isClientView()) {
      const orders = arr(HZDB.get('flowOrders'));
      const trips = await fetchTrips();
      renderClientKpis(orders);
      renderClientOrders(orders);
      renderClientTrips(trips);
      bindKpiNav(true);
      return;
    }

    renderKpis(contracts, mines, voyages);
    renderModules();
    renderTrend(contracts);
    renderActivity(contracts, mines, voyages);
    bindKpiNav(false);
  }
  boot().catch(err => console.error('首页初始化失败：', err));
})();
