/* ============================================================
   订单管理模块 · 智能方案通道组合优化器
   ------------------------------------------------------------
   职责（F4 扩展）：
   - 基于订单核心信息（港口/目的地/吨数/货类），从系统既有模块
     的价格数据资产中动态拼装全部可行的运输通道组合：
       · ports      → 港口通道综合报价（channels[].cost，含税，字符串内嵌数值）
       · rails      → 铁路供应商费用（fees.jsonb：包干价 / 综合服务费 / 装卸费）
       · stations   → 中转站点节点（转运枚举）
       · warehouses → 仓储节点匹配（堆场归属，费率未建模仅作节点提示）
       · fleets     → 汽运承运商候选（运价未建模，不作计价）
       · truckPrices→ 汽运线路价（元/吨，不含税 ×1.09 出含税）
       · railPrices → 火运线路价（元/吨，含税市场价）
   - 计价优先级（避免重复计费）：
       铁路段运费 = 供应商包干价 ?? 火运线路价（最新日期）
       铁路服务费 = 供应商综合服务费/装卸费逐项累加
       公路段运费 = 汽运线路价（最新日期）× 1.09
       组合总价   = 各段累加；任一段缺失且无港口通道综合报价 → 总价置空并标注缺项
   - 智能排序：全链路总成本（元/吨，含税口径）升序，无价组合排尾。
   设计约束：无框架 / 无构建，UMD 挂载 window.HZChannelOptimizer，
   与 order-new-data.js 同构可被 node --test 单测（tests/channel-optimizer.test.js）。
   ============================================================ */

'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    // Node：显式依赖模型底座，保证常量单一来源
    module.exports = factory(require('./channel-model.js'));
  } else {
    root.HZChannelOptimizer = factory(root.HZChannelModel);
  }
})(typeof self !== 'undefined' ? self : this, function (M) {

  /* ==================== 常量与配置（源自通道模型底座） ==================== */

  if (!M) throw new Error('channel-optimizer 依赖 channel-model.js（请先加载）');

  // 汽运价格指数为不含税口径，含税换算系数
  var TAX_RATE = M.PRICING.taxRate;

  // 公路段目的地城市映射：运价指数按城市（区县）收录线路，
  // 订单目的地为铁路站名，需映射后匹配（数据来源：DEST_SEED 三站均服务武安方向）
  var STATION_CITY_ALIAS = {
    '武安站': '武安',
    '康城站': '武安',
    '曹庄镇站': '武安',
  };

  // 公铁联运转运节点默认枚举（调用方可传 transferStations 覆盖，避免与 flow-data 重复定义）
  var TRANSFER_STATIONS = M.TRANSFER_NODES.slice();

  // 运输方式标签
  var MODE_LABEL = {
    road_direct: M.CHANNELS.road_direct.label,
    rail_transit: M.CHANNELS.rail_transit.label,
    rail_direct: M.CHANNELS.rail_direct.label,
  };

  // 通道类型（flow-data CHANNEL_META 口径）：优化器直出，下游无需再映射
  var MODE_CHANNEL_TYPE = {
    road_direct: M.CHANNELS.road_direct.channelType,
    rail_transit: M.CHANNELS.rail_transit.channelType,
    rail_direct: M.CHANNELS.rail_direct.channelType,
  };

  // 运量派生基准（源自模型底座，单一来源）
  var ROAD_TONS_PER_DAY = M.CAPABILITY.roadTonsPerDay;
  var RAIL_TONS_PER_TRAIN = M.CAPABILITY.railTonsPerTrain;
  var ROAD_TONS_PER_TRUCK = M.CAPABILITY.roadTonsPerTruck;

  // 港口通道综合报价的匹配关键字（channels[].name）
  var PORT_CHANNEL_KEYWORDS = {
    road_direct: '汽运',
    rail_transit: '公铁联运',
    rail_direct: '铁路直达',
  };

  /* ==================== 基础解析 ==================== */

  /** 去除「站」后缀并去空格：武安站→武安、黄骅港站→黄骅港 */
  function norm(name) {
    return String(name || '').trim().replace(/站$/, '');
  }

  /** 从内嵌数值的中文价格文本提取数字："91.6 元/吨" → 91.6；无数字返回 null */
  function parseCost(text) {
    var m = String(text == null ? '' : text).replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
    return m ? Number(m[1]) : null;
  }

  /**
   * 解析铁路供应商费用结构 fees = { items:[文本条款], tables:[{headers,rows}] }
   * 返回 { pack:{price,note}|null, services:[{name,price}] }
   * - 包干价：铁路运输包干（与运价指数同口径，二选一，优先包干价）
   * - 服务费：综合服务费 / 装卸费条款逐项累加
   * 取价口径：
   *   items 条款文本可能带序号前缀「（1）…13 元/吨」，必须按「元」锚定取数，
   *   避免把条款序号（1/2）误当价格；tables 为结构化表格，headers 定位「单价」列后取纯数值。
   */
  function parseRailFees(fees) {
    var out = { pack: null, services: [] };
    fees = fees || {};

    // 从文本提取「元」锚定单价（"…13 元/吨…" → 13；"（1）…13 元/吨" 不会误取序号 1）
    function priceOf(text) {
      var m = String(text == null ? '' : text).replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*元/);
      return m ? Number(m[1]) : null;
    }
    function addItem(name, text, price) {
      if (price == null || !(isFinite(price) && price >= 0)) return;
      if (/包干价/.test(name)) {
        if (!out.pack) out.pack = { price: price, note: text || name };
      } else if (/综合服务费|装卸/.test(name)) {
        out.services.push({ name: name, price: price });
      }
    }

    // 1) 条款数组（items）：语义分散在文本里，按「元」锚定取价
    var items = Array.isArray(fees.items) ? fees.items : [];
    for (var i = 0; i < items.length; i++) {
      var text = String(items[i] || '');
      if (!text) continue;
      addItem(text, text, priceOf(text));
    }

    // 2) 结构化表格（tables）：headers 定位「单价/价格」列，rows 取该列数值
    var tables = Array.isArray(fees.tables) ? fees.tables : [];
    for (var t = 0; t < tables.length; t++) {
      var tb = tables[t] || {};
      var headers = Array.isArray(tb.headers) ? tb.headers : [];
      var rows = Array.isArray(tb.rows) ? tb.rows : [];
      var priceCol = 1; // 兜底默认第二列
      for (var h = 0; h < headers.length; h++) {
        if (/单价|价格|元\/吨|元\/箱|费率/.test(String(headers[h] || ''))) { priceCol = h; break; }
      }
      for (var r = 0; r < rows.length; r++) {
        var row = rows[r] || [];
        var name = String(row[0] || '');
        var cell = String(row[priceCol] == null ? '' : row[priceCol]);
        // 列值可能是纯数字 "44" 或带单位 "44 元/吨"，两者均可解析
        var price = priceOf(cell);
        if (price == null) {
          var m2 = cell.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
          price = m2 ? Number(m2[1]) : null;
        }
        addItem(name, name, price);
      }
    }

    return out;
  }

  /**
   * 线路价格检索（最新日期优先）：
   * rows 为汽运/火运价格指数记录（from/to/goods/price/dataDate|data_date）
   * toNames 为候选终点（按序尝试，首个命中优先）；
   * 货类三级匹配：精确 > 包含 > 任意货类；同优先级取数据日期最新一条。
   */
  function latestLane(rows, fromName, toNames, goodsName) {
    var list = Array.isArray(rows) ? rows : [];
    var from = norm(fromName);
    if (!from) return null;
    var tos = (Array.isArray(toNames) ? toNames : [toNames]).map(norm).filter(Boolean);
    var goods = norm(goodsName);

    var pool = list.filter(function (r) {
      if (norm(r.from) !== from) return false;
      var rTo = norm(r.to);
      return tos.indexOf(rTo) >= 0;
    });
    if (!pool.length) return null;

    var tier = function (r) {
      var rGoods = norm(r.goods);
      if (goods && rGoods === goods) return 0;
      if (goods && (rGoods.indexOf(goods) >= 0 || goods.indexOf(rGoods) >= 0)) return 1;
      return 2;
    };
    var dateOf = function (r) { return String(r.dataDate || r.data_date || ''); };
    var best = null;
    for (var i = 0; i < pool.length; i++) {
      var r = pool[i];
      var price = Number(r.price);
      if (!(isFinite(price) && price > 0)) continue;
      if (!best
        || tier(r) < tier(best)
        || (tier(r) === tier(best) && dateOf(r) > dateOf(best))) {
        best = r;
      }
    }
    if (!best) return null;
    // 命中候选终点里排序最靠前的那个（保证路径展示与命中的线路一致）
    var hitTo = norm(best.to);
    var toShow = '';
    for (var j = 0; j < tos.length; j++) {
      if (tos[j] === hitTo) { toShow = tos[j]; break; }
    }
    return {
      price: Number(best.price),
      date: dateOf(best),
      to: toShow,
      goods: best.goods || '',
      source: '运价指数',
    };
  }

  /** 港口通道综合报价（含税）：按方式关键字匹配 channels[].name，解析内嵌数值 */
  function portChannelCost(port, modeKey) {
    var channels = (port && Array.isArray(port.channels)) ? port.channels : [];
    var kw = PORT_CHANNEL_KEYWORDS[modeKey];
    if (!kw) return null;
    for (var i = 0; i < channels.length; i++) {
      var c = channels[i] || {};
      var name = String(c.name || c.channel || '');
      if (name.indexOf(kw) >= 0) {
        var v = parseCost(c.cost);
        if (v != null) return { cost: v, channel: name };
      }
    }
    return null;
  }

  /** 线路 → 铁路供应商匹配：供应商名称或费用文本包含线路关键字（去「线」后缀） */
  function supplierForLine(rails, lineName) {
    var list = Array.isArray(rails) ? rails : [];
    var key = norm(lineName).replace(/线$/, '');
    if (!key) return null;
    for (var i = 0; i < list.length; i++) {
      var r = list[i] || {};
      var name = String(r.name || '');
      var blob = '';
      try { blob = JSON.stringify(r.fees || {}); } catch (e) { blob = ''; }
      if (name.indexOf(key) >= 0 || blob.indexOf(key) >= 0) return r;
    }
    return null;
  }

  /** 仓库节点匹配：堆场/钢厂名与仓储供应商名互含即视为归属节点 */
  function matchWarehouse(warehouses, yard, steel) {
    var list = Array.isArray(warehouses) ? warehouses : [];
    var targets = [yard, steel].map(norm).filter(Boolean);
    for (var i = 0; i < list.length; i++) {
      var wName = norm(list[i] && list[i].name);
      if (!wName) continue;
      for (var j = 0; j < targets.length; j++) {
        if (wName.indexOf(targets[j]) >= 0 || targets[j].indexOf(wName) >= 0) {
          return { id: list[i].id, name: list[i].name };
        }
      }
    }
    return null;
  }

  /** 目的地终点展示节点：优先钢厂，其次堆场，兜底城市 */
  function endNode(dest) {
    return String((dest && (dest.steel || dest.yard)) || '').trim();
  }

  /* ==================== 运量派生（委托模型底座） ==================== */

  /** 运量派生：road→天 / rail→列 / transit 另计短驳车（规则见 channel-model CAPABILITY） */
  function deriveQty(mode, tonnage) {
    return M.deriveQty(mode, tonnage);
  }

  /** 运量基准说明文案（规则见 channel-model basisText） */
  function qtyBasis(mode) {
    return M.basisText(mode);
  }

  /* ==================== 组合拼装 ==================== */

  function leg(name, from, to, price, note) {
    return { name: name, from: from, to: to, price: price, note: note || '' };
  }

  /**
   * 拼装铁路段（运费 + 服务费腿）
   * toCandidates 为线路匹配候选终点（直达：站点+城市别名；转运：仅转运站），
   * displayTo 仅用于路径展示。
   * 返回 { legs:[], freight, missing:[], supplier, line }
   */
  function buildRailLegs(portName, displayTo, toCandidates, station, rails, railPrices, goodsName) {
    var line = norm(station) === '曹庄镇' ? '曹庄镇线' : '沧港线';
    var supplier = supplierForLine(rails, line);
    var fees = supplier ? parseRailFees(supplier.fees) : { pack: null, services: [] };
    var lane = latestLane(railPrices, portName, toCandidates, goodsName);

    var freight = fees.pack ? fees.pack.price : (lane ? lane.price : null);
    var freightSource = fees.pack
      ? '供应商包干价'
      : (lane ? '火运运价指数·' + (lane.date || '最新') : '');
    if (fees.pack && lane) {
      freightSource += '（指数参考 ' + lane.price + ' 元/吨）';
    }

    var legs = [];
    var missing = [];
    if (freight != null) {
      legs.push(leg('铁路干线运费', portName, displayTo, freight, freightSource));
    } else {
      // 干线运价缺失：空价占位（保证组合不可被服务费部分计价）
      legs.push(leg('铁路干线运费', portName, displayTo, null, '待人工补充运价'));
      missing.push('铁路运价（无包干价且运价指数未收录该线路）');
    }
    for (var i = 0; i < fees.services.length; i++) {
      legs.push(leg('铁路服务费', '', '', fees.services[i].price, fees.services[i].name));
    }

    return {
      legs: legs,
      freight: freight,
      missing: missing,
      supplier: supplier,
      line: line,
    };
  }

  /**
   * 智能通道组合主入口
   * @param input   { port, destination:{station,yard,steel}, tonnage, goods, category }
   * @param datasets{ ports, rails, stations, warehouses, fleets, truckPrices, railPrices }
   * @returns { combos, meta }
   *   combo: { id, mode, label, path, legs[], totalCost(元/吨含税|null),
   *            totalAmount(元|null), effSource('computed'|'port_channel'|'none'),
   *            fallback:{name,cost}|null, missingLegs[], carriers:{rail,road[]},
   *            warehouse:{id,name}|null, line }
   */
  function build(input, datasets) {
    var ds = datasets || {};
    var ports = Array.isArray(ds.ports) ? ds.ports : [];
    var rails = Array.isArray(ds.rails) ? ds.rails : [];
    var warehouses = Array.isArray(ds.warehouses) ? ds.warehouses : [];
    var fleets = Array.isArray(ds.fleets) ? ds.fleets : [];
    var truckPrices = Array.isArray(ds.truckPrices) ? ds.truckPrices : [];
    var railPrices = Array.isArray(ds.railPrices) ? ds.railPrices : [];

    var portName = String((input && input.port) || '').trim();
    var dest = (input && input.destination) || {};
    var station = String(dest.station || '').trim();
    var goodsName = String((input && (input.goods || input.cargoName)) || '').trim()
      || String((input && input.category) || '').trim();
    var tonnage = Number(input && input.tonnage) || 0;
    var city = STATION_CITY_ALIAS[station] || norm(station);
    var nodeTo = endNode(dest) || city || station;

    var port = null;
    for (var pi = 0; pi < ports.length; pi++) {
      if (norm(ports[pi] && ports[pi].name) === norm(portName)) { port = ports[pi]; break; }
    }

    var fleetNames = fleets.map(function (f) { return (f && f.name) || ''; })
      .filter(Boolean);
    var wh = matchWarehouse(warehouses, dest.yard, dest.steel);

    var combos = [];
    var line = norm(station) === '曹庄镇' ? '曹庄镇线' : '沧港线';
    // 转运节点：调用方（flow-data TRANSFER_OPTIONS）可注入，避免常量重复定义
    var transits = Array.isArray(ds.transferStations) && ds.transferStations.length
      ? ds.transferStations : TRANSFER_STATIONS;

    function push(mode, label, path, legs, fallback, missingLegs, extra) {
      var total = 0;
      // 全链路计价要求：至少一条腿，且所有腿均可计价（缺失腿以 null 价占位）
      var priced = legs.length > 0;
      for (var i = 0; i < legs.length; i++) {
        var p = legs[i] && legs[i].price;
        if (p == null || !(isFinite(p) && p >= 0)) { priced = false; break; }
        total += p;
      }
      var effSource = priced ? 'computed' : 'none';
      var effTotal = priced ? Math.round(total * 100) / 100 : null;
      if (!priced && fallback && isFinite(fallback.cost)) {
        effTotal = fallback.cost;
        effSource = 'port_channel';
      }
      combos.push({
        // 内容型稳定 id（mode + 转运站）：跨会话/重算保持一致，
        // 运力行 chanId 认领与勾选状态才能正确对应
        id: 'chan-' + mode + (extra && extra.transferStation ? '-' + norm(extra.transferStation) : ''),
        mode: mode,
        channelType: MODE_CHANNEL_TYPE[mode] || mode,
        label: label,
        path: path,
        legs: legs,
        totalCost: effTotal,
        totalAmount: (effTotal != null && tonnage > 0)
          ? Math.round(effTotal * tonnage * 100) / 100 : null,
        effSource: effSource,
        fallback: fallback || null,
        missingLegs: missingLegs || [],
        carriers: {
          rail: (extra && extra.railCarrier) || '',
          road: fleetNames.slice(),
        },
        warehouse: wh,
        line: (extra && extra.line) || '',
        transferStation: (extra && extra.transferStation) || '',
        // 运量派生（单一来源，替代原智能方案 plans[] 双轨）：
        // 公路按 吨/天 折算天数；铁路按 吨/列 折算列数；联运另计末段短驳车数
        qty: deriveQty(mode, tonnage),
        basis: qtyBasis(mode),
      });
    }

    /* ---- 1) 汽运直达：公路干线（港口 → 终点） ---- */
    (function () {
      var lane = latestLane(truckPrices, portName, [city, norm(station)], goodsName);
      var legs = [];
      var missing = [];
      var pc = port ? portChannelCost(port, 'road_direct') : null;
      var fallback = pc ? { name: pc.channel, cost: pc.cost } : null;
      if (lane) {
        legs.push(leg('公路干线运费', portName, nodeTo,
          Math.round(lane.price * TAX_RATE * 100) / 100,
          '汽运运价指数·' + (lane.date || '最新') + '（不含税 ' + lane.price + ' ×1.09）'));
      } else {
        missing.push('公路运价（价格指数未收录该线路）');
      }
      push('road_direct', MODE_LABEL.road_direct,
        portName + ' → 公路直达 → ' + nodeTo,
        legs, fallback, missing, {});
    })();

    /* ---- 2) 铁路直达：铁路干线至目的站（堆场于站旁，无短驳） ---- */
    (function () {
      var rl = buildRailLegs(portName, station || city,
        [station, city], station, rails, railPrices, goodsName);
      var pc = port ? portChannelCost(port, 'rail_direct') : null;
      var fallback = pc ? { name: pc.channel, cost: pc.cost } : null;
      push('rail_direct', MODE_LABEL.rail_direct,
        portName + ' → ' + rl.line + '铁路直达 → ' + nodeTo,
        rl.legs, fallback, rl.missing, {
          railCarrier: (rl.supplier && rl.supplier.name) || '',
          line: rl.line,
        });
    })();

    /* ---- 3) 公铁联运：铁路至转运站 + 公路短驳（每转运站一组） ---- */
    for (var ti = 0; ti < transits.length; ti++) {
      (function (tName) {
        // 转运站与目的站同站时无短驳意义（等同直达，跳过防重复）
        if (norm(tName) === norm(station)) return;
        var lane = latestLane(railPrices, portName, [tName], goodsName);
        if (!lane) return; // 无该转运线路 → 组合不可行，不生成
        var rl = buildRailLegs(portName, tName, [tName], tName, rails, railPrices, goodsName);
        var shortLane = latestLane(truckPrices, tName, [city], goodsName);
        var legs = rl.legs.slice();
        var missing = rl.missing.slice();
        if (shortLane) {
          legs.push(leg('公路短驳运费', tName, nodeTo,
            Math.round(shortLane.price * TAX_RATE * 100) / 100,
            '汽运运价指数·' + (shortLane.date || '最新') + '（不含税 ' + shortLane.price + ' ×1.09）'));
        } else {
          // 短驳缺失：空价占位 + 缺项标注，防止仅按已知腿部分计价充当总价
          legs.push(leg('公路短驳运费', tName, nodeTo, null, '待人工补充运价'));
          missing.push('中转短驳公路运价（价格指数未收录）');
        }
        var pc = port ? portChannelCost(port, 'rail_transit') : null;
        var fallback = pc ? { name: pc.channel, cost: pc.cost } : null;
        push('rail_transit', MODE_LABEL.rail_transit,
          portName + ' → ' + rl.line + '铁路 → ' + tName + ' → 公路短驳 → ' + nodeTo,
          legs, fallback, missing, {
            railCarrier: (rl.supplier && rl.supplier.name) || '',
            line: rl.line,
            transferStation: tName,
          });
      })(transits[ti]);
    }

    /* ---- 智能排序：总成本升序；无价置尾；同价「精确计价」优先；路径字典序兜底 ---- */
    combos.sort(function (a, b) {
      var ta = a.totalCost, tb = b.totalCost;
      if (ta == null && tb == null) return a.path < b.path ? -1 : (a.path > b.path ? 1 : 0);
      if (ta == null) return 1;
      if (tb == null) return -1;
      if (ta !== tb) return ta - tb;
      var sa = a.effSource === 'computed' ? 0 : 1;
      var sb = b.effSource === 'computed' ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return a.path < b.path ? -1 : (a.path > b.path ? 1 : 0);
    });
    for (var ri = 0; ri < combos.length; ri++) combos[ri].rank = ri + 1;

    return {
      combos: combos,
      meta: {
        computedAt: new Date().toISOString(),
        line: line,
        city: city,
        sources: {
          ports: ports.length,
          rails: rails.length,
          warehouses: warehouses.length,
          fleets: fleetNames.length,
          truckLanes: truckPrices.length,
          railLanes: railPrices.length,
        },
      },
    };
  }

  /* ==================== 导出 ==================== */

  return {
    TAX_RATE: TAX_RATE,
    STATION_CITY_ALIAS: STATION_CITY_ALIAS,
    TRANSFER_STATIONS: TRANSFER_STATIONS,
    MODE_LABEL: MODE_LABEL,
    MODE_CHANNEL_TYPE: MODE_CHANNEL_TYPE,
    ROAD_TONS_PER_DAY: ROAD_TONS_PER_DAY,
    RAIL_TONS_PER_TRAIN: RAIL_TONS_PER_TRAIN,
    ROAD_TONS_PER_TRUCK: ROAD_TONS_PER_TRUCK,
    norm: norm,
    parseCost: parseCost,
    parseRailFees: parseRailFees,
    latestLane: latestLane,
    portChannelCost: portChannelCost,
    supplierForLine: supplierForLine,
    matchWarehouse: matchWarehouse,
    deriveQty: deriveQty,
    build: build,
  };
});
