// ============================================================
// 多式联运指挥中心（大屏）逻辑
// 数据源：common/hz-db.js 的 bootstrap 缓存（与后台各页同源，真实业务数据）
// 布局基准 1920×1080，等比缩放铺满当前窗口
// ============================================================
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  var MODE_META = {
    rail: { text: '铁路直运', color: '#4C8DFF' },
    inter: { text: '公铁联运', color: '#9B7BFF' },
    road: { text: '公路短驳', color: '#2BD98A' },
    ocean: { text: '水路运输', color: '#35E0F0' }
  };

  var REFRESH_MS = 60000; // 自动刷新间隔

  var STATUS_META = [
    { key: '待确认', color: '#FFB53D' },
    { key: '执行中', color: '#4C8DFF' },
    { key: '已发运', color: '#35E0F0' },
    { key: '已完成', color: '#2BD98A' },
    { key: '已终止', color: '#7C8FA6' }
  ];

  /* ---------- 通用工具 ---------- */
  function num(v) { return v == null || isNaN(v) ? 0 : Number(v); }
  function fmt(v) { return num(v).toLocaleString('zh-CN'); }
  function wan(v) { return (num(v) / 10000).toFixed(1); }
  function p2(v) { return v < 10 ? '0' + v : '' + v; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function sumBy(list, fn) {
    return (list || []).reduce(function (s, x) { return s + num(fn(x)); }, 0);
  }

  /* ---------- 视口缩放 ---------- */
  function fit() {
    var s = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    var el = $('screen');
    el.style.transform = 'translate(' + ((window.innerWidth - 1920 * s) / 2) + 'px,' +
      ((window.innerHeight - 1080 * s) / 2) + 'px) scale(' + s + ')';
  }

  /* ---------- 时钟 ---------- */
  function clock() {
    var d = new Date();
    $('clock').innerHTML = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' +
      p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()) +
      '<small>星期' + '日一二三四五六'.charAt(d.getDay()) + '</small>';
  }

  /* ---------- 指标计算 ---------- */
  function computeStats(d) {
    // cycles：正常由 hz-db 归一为数组；此处兼容 {seq, trips} 原始形状
    var trips = Array.isArray(d.trips) ? d.trips : (d.trips && Array.isArray(d.trips.trips) ? d.trips.trips : []);
    var ledger = d.ledger || [];

    var tonByMode = {}, cntByMode = {};
    trips.forEach(function (t) {
      var m = MODE_META[t.mode] ? t.mode : 'road';
      tonByMode[m] = (tonByMode[m] || 0) + num(t.tons);
      cntByMode[m] = (cntByMode[m] || 0) + 1;
    });

    var statusCount = {};
    ledger.forEach(function (o) { statusCount[o.status] = (statusCount[o.status] || 0) + 1; });

    var nodes = {
      mines: (d.mines || []).length,
      rails: (d.rails || []).length,
      ports: (d.ports || []).length,
      stations: (d.stations || []).length,
      warehouses: (d.warehouses || []).length,
      fleets: (d.fleets || []).length,
      steels: (d.steels || []).length
    };

    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var overdue = ledger.filter(function (o) {
      if (!o.plan_end_date) return false;
      if (o.status === '已完成' || o.status === '已终止') return false;
      return new Date(o.plan_end_date) < today;
    });
    var deviation = trips.filter(function (t) {
      if (t.actualTons == null || !num(t.tons)) return false;
      return Math.abs(num(t.actualTons) - num(t.tons)) / num(t.tons) > 0.05;
    });
    var pending = ledger.filter(function (o) { return o.status === '待确认'; });

    return {
      trips: trips,
      ledger: ledger,
      tonByMode: tonByMode,
      cntByMode: cntByMode,
      statusCount: statusCount,
      nodes: nodes,
      overdue: overdue,
      deviation: deviation,
      pending: pending,
      totalTons: sumBy(trips, function (t) { return t.tons; }),
      totalActual: sumBy(trips, function (t) { return t.actualTons; }),
      orderTons: sumBy(ledger, function (o) { return o.cargo_qty; }),
      orderAmount: sumBy(ledger, function (o) { return o.amount; }),
      voyageTons: sumBy(d.voyages || [], function (v) { return v.quantity; })
    };
  }

  /* ---------- KPI ---------- */
  function renderKpi(s) {
    var running = (s.statusCount['执行中'] || 0) + (s.statusCount['已发运'] || 0);
    var nodeTotal = s.nodes.mines + s.nodes.rails + s.nodes.ports + s.nodes.stations +
      s.nodes.warehouses + s.nodes.fleets + s.nodes.steels;
    var alertTotal = s.overdue.length + s.deviation.length + s.pending.length;

    var cards = [
      {
        label: '在途车次', color: '#4C8DFF',
        value: fmt(s.trips.length), unit: '车',
        sub: '铁路 <b>' + (s.cntByMode.rail || 0) + '</b> · 公路 <b>' + (s.cntByMode.road || 0) +
          '</b> · 联运 <b>' + (s.cntByMode.inter || 0) + '</b>'
      },
      {
        label: '累计发运量', color: '#35E0F0',
        value: wan(s.totalTons), unit: '万吨',
        sub: '实发 <b>' + fmt(s.totalActual) + '</b> 吨'
      },
      {
        label: '订单总数', color: '#9B7BFF',
        value: fmt(s.ledger.length), unit: '单',
        sub: '执行中 <b>' + (s.statusCount['执行中'] || 0) + '</b> · 已完成 <b>' +
          (s.statusCount['已完成'] || 0) + '</b>'
      },
      {
        label: '合同货值', color: '#FFB53D',
        value: (num(s.orderAmount) / 100000000).toFixed(2), unit: '亿元',
        sub: '货量 <b>' + wan(s.orderTons) + '</b> 万吨'
      },
      {
        label: '网络节点', color: '#2BD98A',
        value: fmt(nodeTotal), unit: '个',
        sub: '港口 <b>' + s.nodes.ports + '</b> · 铁路 <b>' + s.nodes.rails +
          '</b> · 仓储 <b>' + s.nodes.warehouses + '</b>'
      },
      {
        label: '风险预警', color: alertTotal ? '#FF5D73' : '#2BD98A',
        value: fmt(alertTotal), unit: '项',
        sub: '超期 <b>' + s.overdue.length + '</b> · 吨差 <b>' + s.deviation.length +
          '</b> · 待确认 <b>' + s.pending.length + '</b>'
      }
    ];

    $('kpiRow').innerHTML = cards.map(function (c) {
      return '<div class="kpi" style="--c:' + c.color + '">' +
        '<div class="kpi-label">' + c.label + '</div>' +
        '<div class="kpi-value">' + c.value + '<small>' + c.unit + '</small></div>' +
        '<div class="kpi-sub">' + c.sub + '</div>' +
        '</div>';
    }).join('');
  }

  /* ---------- 运输方式环形图 ---------- */
  function renderDonut(s) {
    var modes = ['rail', 'inter', 'road', 'ocean'];
    var total = sumBy(modes, function (m) { return s.tonByMode[m] || 0; });
    if (!total) total = 1;

    var R = 66, C = 2 * Math.PI * R, offset = 0;
    var arcs = modes.map(function (m) {
      var v = s.tonByMode[m] || 0;
      var pct = v / total;
      var len = pct * C;
      var stroke = '<circle cx="86" cy="86" r="' + R + '" stroke="' + MODE_META[m].color + '" stroke-width="16" ' +
        'stroke-dasharray="' + len.toFixed(2) + ' ' + (C - len).toFixed(2) + '" ' +
        'stroke-dashoffset="' + (-offset).toFixed(2) + '" opacity="' + (v ? 0.95 : 0.12) + '"></circle>';
      offset += len;
      return stroke;
    }).join('');

    var legend = modes.map(function (m) {
      var v = s.tonByMode[m] || 0;
      var c = s.cntByMode[m] || 0;
      return '<div class="legend-row" style="--c:' + MODE_META[m].color + '">' +
        '<i></i><div>' + MODE_META[m].text + '<small>' + c + ' 车次</small></div>' +
        '<b>' + (v / total * 100).toFixed(1) + '%</b></div>';
    }).join('');

    $('modeDonut').innerHTML =
      '<div class="donut"><svg viewBox="0 0 172 172">' +
      '<circle cx="86" cy="86" r="' + R + '" stroke="rgba(70,130,200,.14)" stroke-width="16"></circle>' +
      arcs + '</svg><div class="donut-center"><b>' + wan(s.totalTons) + '</b><span>万吨 · 在途</span></div></div>' +
      '<div class="legend">' + legend + '</div>';
  }

  /* ---------- 订单状态分布 ---------- */
  function renderStatus(s) {
    var max = 1;
    STATUS_META.forEach(function (m) { max = Math.max(max, s.statusCount[m.key] || 0); });

    $('statusBars').innerHTML = STATUS_META.map(function (m) {
      var v = s.statusCount[m.key] || 0;
      var pct = (v / max) * 100;
      return '<div class="bar-row" style="--c:' + m.color + '">' +
        '<span class="bar-name">' + m.key + '</span>' +
        '<div class="bar-track"><div class="bar-fill" style="width:' + pct.toFixed(1) + '%"></div></div>' +
        '<span class="bar-val">' + v + '<small>单</small></span>' +
        '</div>';
    }).join('');
  }

  /* ---------- 网络资源 ---------- */
  function renderResources(s) {
    var items = [
      { v: s.nodes.mines, t: '矿山' },
      { v: s.nodes.rails, t: '铁路供应商' },
      { v: s.nodes.ports, t: '港口' },
      { v: s.nodes.stations, t: '中转站点' },
      { v: s.nodes.warehouses, t: '仓储' },
      { v: s.nodes.fleets, t: '汽运车队' },
      { v: s.nodes.steels, t: '钢厂' }
    ];
    $('resourceGrid').innerHTML = items.map(function (i) {
      return '<div class="res-item"><b>' + i.v + '</b><span>' + i.t + '</span></div>';
    }).join('');
  }

  /* ---------- 联运地图：黄骅港 → 曹庄镇站 → 武安保税区 ---------- */
  var MAP_W = 1140, MAP_H = 620;

  // 经纬度 → 画布坐标（聚焦华北：东经113.2~120.6 / 北纬35.0~39.4）
  function mapPt(lon, lat) {
    return [30 + (lon - 113.2) / 7.4 * 1080, 30 + (39.4 - lat) / 4.4 * 560];
  }

  function mapPath(pts, close) {
    return pts.map(function (p, i) {
      var q = mapPt(p[0], p[1]);
      return (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1);
    }).join(' ') + (close ? ' Z' : '');
  }

  function renderMap(s, d) {
    var ports = d.ports || [];
    var hh = null;
    ports.forEach(function (p) { if (!hh && String(p.name || '').indexOf('黄骅') >= 0) hh = p; });

    // 陆地轮廓（华北平原 + 山东半岛，示意性海岸线）
    var land = mapPath([
      [111.6, 40.6], [117.4, 40.6], [118.55, 39.95], [117.90, 39.15], [117.86, 38.35],
      [118.95, 37.85], [120.15, 37.90], [121.45, 37.55], [122.30, 37.45], [120.40, 36.05],
      [119.55, 35.35], [119.00, 34.60], [119.80, 33.80], [111.60, 33.80]
    ], true);

    // 邯黄铁路：黄骅港 → 沧州 → 衡水 → 邢台 → 曹庄镇站（铁运 370 公里）
    var rail = mapPath([
      [117.86, 38.35], [116.84, 38.30], [115.67, 37.73],
      [114.50, 37.07], [114.87, 36.94]
    ]);

    // 汽运短驳：曹庄镇站 → 武安保税区（60 公里）
    var road = mapPath([
      [114.87, 36.94], [114.55, 36.78], [114.20, 36.70]
    ]);

    // 海运进港段：自东侧海域弯入黄骅港
    var seaA = mapPt(120.35, 39.55), seaB = mapPt(117.86, 38.35);
    var seaC = mapPt(119.70, 39.05);
    var sea = 'M' + seaA[0].toFixed(1) + ' ' + seaA[1].toFixed(1) +
      ' Q' + seaC[0].toFixed(1) + ' ' + seaC[1].toFixed(1) +
      ' ' + seaB[0].toFixed(1) + ' ' + seaB[1].toFixed(1);

    var defs = '<defs>' +
      '<linearGradient id="landGrad" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="#1A4B78" stop-opacity=".92"/>' +
      '<stop offset="100%" stop-color="#0B2A4C" stop-opacity=".95"/></linearGradient>' +
      '<linearGradient id="railGrad" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="#8FE3FF"/><stop offset="100%" stop-color="#3E7BFF"/></linearGradient>' +
      '<filter id="glow"><feGaussianBlur stdDeviation="3.6" result="b"/>' +
      '<feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>' +
      '<pattern id="gridPat" width="48" height="48" patternUnits="userSpaceOnUse">' +
      '<path d="M48 0H0V48" fill="none" stroke="rgba(70,150,255,.09)" stroke-width="1"/></pattern>' +
      '<path id="railPath" d="' + rail + '" fill="none"/>' +
      '<path id="roadPath" d="' + road + '" fill="none"/>' +
      '<path id="seaPath" d="' + sea + '" fill="none"/>' +
      '</defs>';

    var body = '';
    body += '<rect width="' + MAP_W + '" height="' + MAP_H + '" fill="url(#gridPat)" opacity=".7"/>';
    body += '<path d="' + land + '" fill="url(#landGrad)" stroke="rgba(120,200,255,.6)" stroke-width="1.6" filter="url(#glow)"/>';

    // 海域文字
    var seaTxt1 = mapPt(119.55, 39.05), seaTxt2 = mapPt(119.35, 36.55);
    body += '<text class="map-sea-label" x="' + seaTxt1[0] + '" y="' + seaTxt1[1] + '" text-anchor="middle">渤海</text>';
    body += '<text class="map-sea-label" x="' + seaTxt2[0] + '" y="' + seaTxt2[1] + '" text-anchor="middle">黄海</text>';

    // 海运进港段
    body += '<path d="' + sea + '" fill="none" stroke="rgba(53,224,240,.4)" stroke-width="1.6" stroke-dasharray="4 8"/>';
    var shipTag = mapPt(119.55, 39.42);
    body += '<text class="map-route-label" x="' + shipTag[0] + '" y="' + shipTag[1] + '" text-anchor="middle" opacity=".85">海外矿港 → 黄骅港</text>';

    // 汽运通道
    body += '<path d="' + road + '" fill="none" stroke="rgba(43,217,138,.55)" stroke-width="2" stroke-dasharray="6 7"/>';

    // 铁路主线（底 + 流动）
    body += '<path d="' + rail + '" fill="none" stroke="url(#railGrad)" stroke-width="4" stroke-linejoin="round" opacity=".55"/>';
    body += '<path class="flow-line" d="' + rail + '" fill="none" stroke="#8FE3FF" stroke-width="2" stroke-linejoin="round"/>';

    // 铁路里程标注
    var midTag = mapPt(116.30, 38.10);
    body += '<text class="map-route-label" x="' + midTag[0] + '" y="' + (midTag[1] - 14) +
      '" text-anchor="middle">邯黄铁路 · 铁运 370 公里</text>';

    // 汽运短驳标注
    var roadTag = mapPt(114.58, 36.60);
    body += '<text class="map-route-label" x="' + roadTag[0] + '" y="' + roadTag[1] +
      '" text-anchor="middle" style="fill:#2BD98A">汽运 60 公里</text>';

    // 沿线节点（黄骅港、武安保税区单独绘制）
    var stops = [
      { lon: 116.84, lat: 38.30, name: '沧州', dy: -12 },
      { lon: 115.67, lat: 37.73, name: '衡水', dy: 20 },
      { lon: 114.50, lat: 37.07, name: '邢台', dx: -10, dy: -6, anchor: 'end' }
    ];
    stops.forEach(function (n) {
      var p = mapPt(n.lon, n.lat);
      body += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="5" fill="#0B2545" stroke="#8FE3FF" stroke-width="2"/>';
      body += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="2" fill="#8FE3FF"/>';
      body += '<text class="map-label" x="' + (p[0] + (n.dx || 0)) + '" y="' + (p[1] + n.dy) +
        '" text-anchor="' + (n.anchor || 'middle') + '">' + n.name + '</text>';
    });

    // 换装节点：曹庄镇站（铁运到站，转汽运）
    var cp = mapPt(114.87, 36.94);
    body += '<circle cx="' + cp[0] + '" cy="' + cp[1] + '" r="9" fill="rgba(155,123,255,.18)" stroke="#9B7BFF" stroke-width="1.6"/>' +
      '<circle cx="' + cp[0] + '" cy="' + cp[1] + '" r="3.6" fill="#C7B6FF"/>' +
      '<text class="map-label" x="' + (cp[0] + 16) + '" y="' + (cp[1] + 2) + '" font-weight="600" fill="#D8CCFF">曹庄镇站</text>' +
      '<text class="map-label sub" x="' + (cp[0] + 16) + '" y="' + (cp[1] + 17) + '">铁运到站 · 换装汽运</text>';

    // 起点光环
    var sp = mapPt(117.86, 38.35);
    body += '<circle class="map-node-start" cx="' + sp[0] + '" cy="' + sp[1] + '" r="7" opacity=".9"/>' +
      '<circle class="map-node-start" cx="' + sp[0] + '" cy="' + sp[1] + '" r="8" opacity=".7">' +
      '<animate attributeName="r" values="8;26" dur="2.4s" repeatCount="indefinite"/>' +
      '<animate attributeName="opacity" values=".65;0" dur="2.4s" repeatCount="indefinite"/>' +
      '</circle>';

    // 终点（武安保税区）
    var ep = mapPt(114.20, 36.70);
    body += '<circle class="map-node-end" cx="' + ep[0] + '" cy="' + ep[1] + '" r="8"/>' +
      '<circle class="map-node-end" cx="' + ep[0] + '" cy="' + ep[1] + '" r="9" opacity=".8">' +
      '<animate attributeName="r" values="9;28" dur="2.2s" repeatCount="indefinite"/>' +
      '<animate attributeName="opacity" values=".7;0" dur="2.2s" repeatCount="indefinite"/>' +
      '</circle>' +
      '<text class="map-label" x="' + (ep[0] - 14) + '" y="' + (ep[1] - 6) + '" text-anchor="end" font-weight="600" fill="#FFD8DE">武安保税区</text>' +
      '<text class="map-label sub" x="' + (ep[0] - 14) + '" y="' + (ep[1] + 10) + '" text-anchor="end">终点 · 保税堆场</text>';

    // 起点文字
    body += '<text class="map-label" x="' + (sp[0] + 14) + '" y="' + (sp[1] - 6) + '" font-weight="600" fill="#FFE3A3">黄骅港</text>' +
      '<text class="map-label sub" x="' + (sp[0] + 14) + '" y="' + (sp[1] + 10) + '">起运港</text>';

    // 参考城市
    [{ lon: 114.51, lat: 38.04, name: '石家庄', dy: -12 },
      { lon: 117.00, lat: 36.65, name: '济南', dy: 20 },
      { lon: 117.20, lat: 39.05, name: '天津', dy: -12 }].forEach(function (c) {
      var p = mapPt(c.lon, c.lat);
      body += '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="2.5" fill="rgba(160,190,220,.55)"/>' +
        '<text class="map-label sub" x="' + p[0] + '" y="' + (p[1] + c.dy) + '" text-anchor="middle" opacity=".8">' + c.name + '</text>';
    });

    // 在途运具：铁路货运班列（沿邯黄铁路循环运行）
    body += '<g filter="url(#glow)">' +
      '<animateMotion dur="17s" repeatCount="indefinite" rotate="auto">' +
      '<mpath href="#railPath"/></animateMotion>' +
      '<rect x="-11" y="-4.5" width="22" height="9" rx="2" fill="#BFEFFF"/>' +
      '<rect x="-11" y="-4.5" width="7" height="9" rx="2" fill="#4C8DFF"/>' +
      '<circle cx="-6" cy="5" r="1.6" fill="#7FE3FF"/><circle cx="4" cy="5" r="1.6" fill="#7FE3FF"/>' +
      '</g>';

    // 汽运卡车（曹庄镇站 → 武安保税区，60 公里短驳）
    body += '<g opacity=".95">' +
      '<animateMotion dur="7s" repeatCount="indefinite" rotate="auto">' +
      '<mpath href="#roadPath"/></animateMotion>' +
      '<rect x="-8" y="-3.6" width="16" height="7.2" rx="1.6" fill="#2BD98A" opacity=".95"/>' +
      '<rect x="5" y="-2.4" width="4" height="4.8" rx="1" fill="#BFFFE0"/>' +
      '</g>';

    // 海运船舶（进港段）
    body += '<g opacity=".9">' +
      '<animateMotion dur="11s" repeatCount="indefinite" rotate="auto">' +
      '<mpath href="#seaPath"/></animateMotion>' +
      '<path d="M-8 0 L-4 -3 L6 -3 L9 0 L6 3 L-5 3 Z" fill="#35E0F0" opacity=".9"/>' +
      '</g>';

    $('map').innerHTML = '<svg viewBox="0 0 ' + MAP_W + ' ' + MAP_H + '" preserveAspectRatio="xMidYMid slice">' +
      defs + body + '</svg>';

    /* ---- 地图上的 HUD 卡片 ---- */
    var chans = [];
    ((hh && hh.channels) || []).forEach(function (c) {
      var name = String(c.channel || '').replace(/[:：].*$/, '');
      if (name && chans.indexOf(name) === -1) chans.push(name);
    });
    $('hudChannels').innerHTML = chans.length
      ? chans.map(function (n) { return '<span class="hud-chip">' + esc(n) + '</span>'; }).join('')
      : '<span class="hud-chip">暂无通道数据</span>';

    var metrics = (hh && Array.isArray(hh.metrics)) ? hh.metrics : [];
    function pick(label) {
      var m = null;
      metrics.forEach(function (x) { if (!m && x && x.label === label) m = x; });
      return m ? m.value + (m.unit || '') : '—';
    }
    $('hudPort').innerHTML =
      '<div class="hud-kv"><span>年吞吐量</span><b>' + esc(pick('年吞吐量').split('/')[0]) + '</b></div>' +
      '<div class="hud-kv"><span>泊位数量</span><b>' + esc(pick('泊位数量')) + '</b></div>';

    $('hudDest').innerHTML =
      '<div class="row" style="justify-content:flex-start">' +
      '<div><span>钢厂客户</span><b class="cyan">' + s.nodes.steels + '</b></div>' +
      '<div><span>在途车次</span><b class="cyan">' + s.trips.length + '</b></div>' +
      '<div><span>累计发运</span><b class="cyan">' + wan(s.totalTons) + '</b> 万吨</div>' +
      '</div>';
  }

  /* ---------- 在途车次表 ---------- */
  function renderTrips(s) {
    var list = s.trips.slice().sort(function (a, b) { return num(b.time) - num(a.time); }).slice(0, 6);
    if (!list.length) {
      $('tripBody').innerHTML = '<div class="empty">暂无在途车次</div>';
      return;
    }
    $('tripBody').innerHTML = list.map(function (t) {
      var meta = MODE_META[t.mode] || { text: t.mode || '未标注', color: '#7C8FA6' };
      var cls = MODE_META[t.mode] ? t.mode : 'road';
      return '<div class="tt-row">' +
        '<span class="code">' + esc(t.id) + '</span>' +
        '<span class="route" title="' + esc((t.from || '') + ' → ' + (t.to || '')) + '">' +
        esc(t.from || '—') + ' → ' + esc(t.to || '—') + '</span>' +
        '<span>' + esc(t.cargo || '—') + '</span>' +
        '<span><i class="tag ' + cls + '">' + meta.text + '</i></span>' +
        '<span class="num">' + fmt(t.tons) + '</span>' +
        '<span class="num">' + (t.actualTons == null ? '—' : fmt(t.actualTons)) + '</span>' +
        '</div>';
    }).join('');
  }

  /* ---------- 港口 ---------- */
  function renderPorts(d) {
    var ports = d.ports || [];
    if (!ports.length) {
      $('portList').innerHTML = '<div class="empty" style="height:80px">暂无港口数据</div>';
      return;
    }
    $('portList').innerHTML = ports.slice(0, 3).map(function (p) {
      var metrics = Array.isArray(p.metrics) ? p.metrics : [];
      function pick(label) {
        var m = metrics.find(function (x) { return x && x.label === label; });
        return m ? m.value + (m.unit || '') : '—';
      }
      return '<div class="port-card">' +
        '<div class="port-top"><span class="port-name">' + esc(p.name || '未命名港口') + '</span>' +
        '<span class="port-tag">' + ((p.zones || []).length) + ' 个作业区 · ' +
        ((p.channels || []).length) + ' 条通道</span></div>' +
        '<div class="port-metrics">' +
        '<div class="port-metric"><span>年吞吐量</span><b>' + esc(pick('年吞吐量')) + '</b></div>' +
        '<div class="port-metric"><span>泊位数量</span><b>' + esc(pick('泊位数量')) + '</b></div>' +
        '<div class="port-metric"><span>最大吨级</span><b>' + esc(pick('最大泊位吨级')) + '</b></div>' +
        '</div></div>';
    }).join('');
  }

  /* ---------- 运力与合作方 ---------- */
  function renderCapacity(d) {
    var groups = [
      { name: '铁路', list: (d.rails || []).map(function (x) { return x.shortName || x.name; }) },
      { name: '中转站', list: (d.stations || []).map(function (x) { return x.name; }) },
      { name: '仓储', list: (d.warehouses || []).map(function (x) { return x.name; }) },
      { name: '车队', list: (d.fleets || []).map(function (x) { return x.name; }) }
    ];

    $('capacityList').innerHTML = groups.map(function (g) {
      var chips = g.list.filter(Boolean).slice(0, 3).map(function (n) {
        return '<span class="chip">' + esc(n) + '</span>';
      }).join('');
      if (!chips) chips = '<span class="chip" style="opacity:.5">暂无</span>';
      var more = g.list.length > 3 ? '<span class="chip" style="opacity:.6">+' + (g.list.length - 3) + '</span>' : '';
      return '<div class="cap-group"><span class="cap-name">' + g.name + '</span>' +
        '<div class="cap-list">' + chips + more + '</div></div>';
    }).join('');
  }

  /* ---------- 风险预警 ---------- */
  function renderAlerts(s) {
    var items = [];
    s.overdue.forEach(function (o) {
      items.push({
        color: '#FF5D73',
        text: '订单 ' + (o.order_code || '-') + ' 计划 ' + o.plan_end_date + ' 完成，当前仍为「' + (o.status || '-') + '」',
        time: '超期'
      });
    });
    s.deviation.forEach(function (t) {
      var rate = (Math.abs(num(t.actualTons) - num(t.tons)) / num(t.tons) * 100).toFixed(1);
      items.push({
        color: '#FFB53D',
        text: '车次 ' + t.id + ' 实发 ' + fmt(t.actualTons) + ' 吨，与计划偏差 ' + rate + '%',
        time: '吨差'
      });
    });
    if (s.pending.length) {
      items.push({
        color: '#4C8DFF',
        text: s.pending.length + ' 个订单待确认：' + s.pending.slice(0, 2).map(function (o) {
          return o.order_code || o.customer || '-';
        }).join('、'),
        time: '待确认'
      });
    }

    if (!items.length) {
      $('alertList').innerHTML = '<div class="empty">当前无风险预警</div>';
      return;
    }

    $('alertList').innerHTML = items.slice(0, 6).map(function (a) {
      return '<div class="alert-item" style="--c:' + a.color + '">' +
        '<i></i><span class="alert-text" title="' + esc(a.text) + '">' + esc(a.text) + '</span>' +
        '<span class="alert-time">' + a.time + '</span></div>';
    }).join('');
  }

  /* ---------- 底部播报 ---------- */
  function renderTicker(s) {
    var items = [];
    s.ledger.slice()
      .sort(function (a, b) { return num(b.created_at) - num(a.created_at); })
      .slice(0, 6)
      .forEach(function (o) {
        items.push('<span><b>订单</b>' + esc(o.order_code) + ' · ' + esc(o.customer || '-') + ' · ' +
          esc(o.cargo_name || '-') + ' ' + fmt(o.cargo_qty) + ' 吨 · ' + esc(o.status || '-') + '</span>');
      });
    s.trips.slice()
      .sort(function (a, b) { return num(b.time) - num(a.time); })
      .slice(0, 6)
      .forEach(function (t) {
        var m = MODE_META[t.mode] ? MODE_META[t.mode].text : (t.mode || '运输');
        items.push('<span><b>车次</b>' + esc(t.id) + ' · ' + esc(t.from) + ' → ' + esc(t.to) + ' · ' +
          m + ' · ' + fmt(t.tons) + ' 吨</span>');
      });

    var html = items.length ? items.join('') : '<span>暂无业务动态</span>';
    // 复制一份实现无缝滚动（动画位移 -50%）
    $('ticker').innerHTML = html + html;
  }

  /* ---------- 渲染入口 ---------- */
  function render(data) {
    var s = computeStats(data);
    renderKpi(s);
    renderDonut(s);
    renderStatus(s);
    renderResources(s);
    renderMap(s, data);
    renderTrips(s);
    renderPorts(data);
    renderCapacity(data);
    renderAlerts(s);
    renderTicker(s);
  }

  // 顶部「最后更新」时间
  function stampUpdate() {
    var d = new Date();
    var el = $('updated');
    if (el) el.textContent = p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds());
  }

  // 静默刷新：失败时保留上一帧，不弹遮罩、不清空页面
  function refresh() {
    if (document.hidden) return;
    window.HZApi.get('/api/bootstrap').then(function (d) {
      render(d);
      stampUpdate();
    }).catch(function () { /* 网络或会话异常时保持现场，等待下一轮 */ });
  }

  /* ---------- 启动 ---------- */
  fit();
  window.addEventListener('resize', fit);
  clock();
  setInterval(clock, 1000);

  $('fsBtn').addEventListener('click', function () {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(function () {});
  });

  window.HZDB.ready().then(function (data) {
    render(data);
    stampUpdate();
    setInterval(refresh, REFRESH_MS);
  }).catch(function (err) {
    $('kpiRow').innerHTML = '<div class="empty" style="grid-column:1/-1">数据加载失败：' +
      esc(err && err.message) + '</div>';
  });
})();
