/* ============================================================
   订单管理模块 · 智能通道组合优化器单元测试
   ------------------------------------------------------------
   运行：node --test tests/channel-optimizer.test.js
   覆盖：价格解析（内嵌文本/费用结构）、线路匹配（别名/货类/最新日期）、
         组合枚举（直达/铁路直达/公铁联运×转运站）、计价优先级
         （供应商包干价 > 运价指数；缺失段回退港口通道综合报价）、
         智能排序（总成本升序、无价置尾、精确计价优先）
   夹具形状与实库一致（truckPrices 31 行/railPrices 16 行/
   rails fees jsonb/ports channels 内嵌报价）
   ============================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../business/flow/channel-optimizer.js');

/* ---------- 测试夹具（与实库同构） ---------- */

const FIX = {
  ports: [
    {
      id: 'port-1', name: '黄骅港',
      channels: [
        { name: '黄骅港汽运直达', route: '黄骅港 → 武安', via: '—', cost: '81 元/吨' },
        { name: '黄骅港公铁联运经曹庄镇站', route: '黄骅港 → 曹庄镇站 → 武安', via: '曹庄镇站', cost: '87 元/吨' },
        { name: '黄骅港铁路直达', route: '黄骅港 → 武安', via: '—', cost: '91.6 元/吨' },
      ],
    },
    { id: 'port-2', name: '天津港', channels: [] },
  ],
  rails: [
    {
      id: 'rs-canggang', name: '沧州沧港铁路有限公司',
      fees: {
        // 实库形态：条款带序号前缀（1）、（2）——序号不得被误当价格
        items: [
          '1、铁路运输包干服务费用包括以下内容：',
          '（1）邯黄运输综合服务费 13 元/吨（含 9% 的税）。',
          '（2）沧港运输综合服务费 13.75 元/吨（其中铁路运费 11.65 元/吨，含 9% 的税；取送车费 2.1 元/吨，含 6% 的税）。',
          '（3）沧州站经国铁到乙方指定到站运费如下（含 9% 的税）：',
        ],
        tables: [],
      },
    },
    {
      id: 'rs-jiandou', name: '河北建投交通多式联运',
      fees: {
        // 实库形态：结构化表格（headers 定位「单价」列，rows 取纯数值）
        items: ['运费实行包干价结算，包括从渤海西站至曹庄镇站铁路运输的各项费用（不含港杂），具体费用如下：'],
        tables: [
          {
            headers: ['费用项目', '单价（元/吨）', '税率'],
            rows: [
              ['铁路运输包干价（渤海西站至曹庄镇站，不含港杂）', '44', '9%'],
              ['到站装卸及服务费', '6.6', '6%'],
            ],
          },
        ],
      },
    },
  ],
  stations: [{ id: 'st-1', name: '曹庄镇站' }, { id: 'st-2', name: '邢台南站' }],
  warehouses: [{ id: 'wh-1', name: '河北陆港保税物流中心' }],
  fleets: [{ id: 'f-1', name: '武安腾飞汽运车队' }, { id: 'f-2', name: '邯邢快运车队' }],
  truckPrices: [
    { from: '黄骅港', to: '武安', goods: '钢铁', price: 74.41, dataDate: '2026-06-15' },
    { from: '黄骅港', to: '武安', goods: '铁矿石', price: 72.20, dataDate: '2026-08-01' },
    { from: '黄骅港', to: '武安', goods: '铁矿石', price: 73.91, dataDate: '2026-09-18' },
  ],
  railPrices: [
    { from: '黄骅港站', to: '曹庄镇站', goods: '铁矿石', price: 47.95, dataDate: '2026-09-10' },
    { from: '黄骅港站', to: '武安', goods: '铁矿石', price: 51.80, dataDate: '2026-07-02' },
    { from: '黄骅港站', to: '武安', goods: '铁矿石', price: 52.35, dataDate: '2026-09-20' },
    { from: '黄骅港站', to: '邢台南站', goods: '钢坯', price: 45.20, dataDate: '2026-08-12' },
    { from: '天津港站', to: '武安', goods: '钢坯', price: 60.50, dataDate: '2026-09-01' },
  ],
};

const INPUT = {
  port: '黄骅港',
  destination: { station: '武安站', yard: '河北陆港保税物流中心（保税堆场）', steel: '' },
  tonnage: 70000,
  goods: '铁矿石',
  category: '铁矿石',
};

/* ---------- 基础解析 ---------- */

test('parseCost：提取内嵌数值文本', () => {
  assert.equal(O.parseCost('91.6 元/吨'), 91.6);
  assert.equal(O.parseCost('综合运输费用（含税）87 元/吨'), 87);
  assert.equal(O.parseCost('1,675.84 元/箱'), 1675.84);
  assert.equal(O.parseCost('面议'), null);
  assert.equal(O.parseCost(''), null);
  assert.equal(O.parseCost(null), null);
});

test('parseRailFees：拆分包干价与服务费条款', () => {
  const f = O.parseRailFees(FIX.rails[1].fees);
  assert.equal(f.pack.price, 44);
  assert.ok(/包干价/.test(f.pack.note));
  assert.equal(f.services.length, 1);
  assert.equal(f.services[0].price, 6.6);

  const g = O.parseRailFees(FIX.rails[0].fees);
  assert.equal(g.pack, null);
  assert.equal(g.services.length, 2);
  assert.deepEqual(g.services.map(s => s.price), [13, 13.75]);
});

test('norm：去「站」后缀', () => {
  assert.equal(O.norm('武安站'), '武安');
  assert.equal(O.norm('黄骅港站'), '黄骅港');
  assert.equal(O.norm(' 黄骅港 '), '黄骅港');
});

/* ---------- 线路匹配 ---------- */

test('latestLane：同货类取最新日期', () => {
  const r = O.latestLane(FIX.truckPrices, '黄骅港', ['武安'], '铁矿石');
  assert.equal(r.price, 73.91);
  assert.equal(r.date, '2026-09-18');
});

test('latestLane：终点候选按序命中', () => {
  const r = O.latestLane(FIX.railPrices, '黄骅港站', ['康城站', '武安'], '铁矿石');
  assert.equal(r.price, 52.35); // 康城无线路 → 命中武安
  assert.equal(r.to, '武安');
});

test('latestLane：货类三级匹配（精确>包含>任意）', () => {
  const any = O.latestLane(FIX.railPrices, '黄骅港站', ['邢台南站'], '铁矿石');
  assert.equal(any.price, 45.20); // 只有钢坯 → 任意货类兜底
  assert.equal(O.latestLane(FIX.truckPrices, '黄骅港', ['曹庄镇'], '铁矿石'), null);
});

test('portChannelCost：按方式关键字解析港口通道报价', () => {
  const p = FIX.ports[0];
  assert.equal(O.portChannelCost(p, 'road_direct').cost, 81);
  assert.equal(O.portChannelCost(p, 'rail_transit').cost, 87);
  assert.equal(O.portChannelCost(p, 'rail_direct').cost, 91.6);
  assert.equal(O.portChannelCost(FIX.ports[1], 'road_direct'), null);
});

test('supplierForLine：按线路关键字匹配供应商', () => {
  assert.equal(O.supplierForLine(FIX.rails, '沧港线').id, 'rs-canggang');
  assert.equal(O.supplierForLine(FIX.rails, '曹庄镇线').id, 'rs-jiandou');
  assert.equal(O.supplierForLine([], '沧港线'), null);
});

/* ---------- 组合拼装 ---------- */

test('build：黄骅港→武安站 生成全部可行组合', () => {
  const { combos, meta } = O.build(INPUT, FIX);

  // 组合数：汽运直达 1 + 铁路直达 1 + 公铁联运 2（曹庄镇站/邢台南站）
  assert.equal(combos.length, 4);
  assert.equal(meta.line, '沧港线');
  assert.equal(meta.city, '武安');

  const modes = combos.map(c => c.mode);
  assert.equal(modes.filter(m => m === 'rail_transit').length, 2);
  assert.ok(modes.includes('road_direct'));
  assert.ok(modes.includes('rail_direct'));
  // 通道类型直出（flow-data 口径）+ 稳定内容 id，下游无需再映射
  assert.ok(combos.every(c => ['road', 'rail_direct', 'rail_transit'].indexOf(c.channelType) >= 0));
  const ids = combos.map(c => c.id);
  assert.equal(new Set(ids).size, ids.length, '组合 id 唯一');
  assert.ok(ids.includes('chan-road_direct'));
  assert.ok(ids.includes('chan-rail_direct'));
});

test('build：运量派生（天数/列数/短驳车数）随组合直出', () => {
  const { combos } = O.build(INPUT, FIX);
  const road = combos.find(c => c.mode === 'road_direct');
  assert.deepEqual(road.qty, { qty: 28, unit: '天' }); // ⌈70000/2500⌉
  const direct = combos.find(c => c.mode === 'rail_direct');
  assert.equal(direct.qty.qty, 20); // ⌈70000/3500⌉
  assert.equal(direct.qty.unit, '列');
  const transit = combos.find(c => c.mode === 'rail_transit');
  assert.equal(transit.qty.qty, 20);
  assert.equal(transit.qty.road.qty, 2122); // ⌈70000/33⌉
  assert.ok(transit.basis.indexOf('吨/车') >= 0);
});

test('build：汽运直达计价 = 不含税指数价 ×1.09', () => {
  const { combos } = O.build(INPUT, FIX);
  const road = combos.find(c => c.mode === 'road_direct');
  assert.equal(road.totalCost, 80.56); // 73.91 × 1.09
  assert.equal(road.effSource, 'computed');
  assert.equal(road.legs.length, 1);
  assert.ok(/×1\.09/.test(road.legs[0].note));
  assert.equal(road.totalAmount, Math.round(80.56 * 70000 * 100) / 100);
});

test('build：铁路直达 = 火运指数价 + 供应商服务费（沧港线）', () => {
  const { combos } = O.build(INPUT, FIX);
  const rail = combos.find(c => c.mode === 'rail_direct');
  assert.equal(rail.line, '沧港线');
  assert.equal(rail.carriers.rail, '沧州沧港铁路有限公司');
  // 52.35 + 13 + 13.75 = 79.1
  assert.equal(rail.totalCost, 79.1);
  assert.equal(rail.legs.length, 3);
  assert.equal(rail.effSource, 'computed');
});

test('build：曹庄镇线公铁联运优先供应商包干价', () => {
  const { combos } = O.build(INPUT, FIX);
  const transit = combos.find(c => c.mode === 'rail_transit' && /曹庄镇站/.test(c.path));
  assert.ok(transit, '曹庄镇站转运组合应存在');
  // 包干价 44 替代指数价 47.95；+ 装卸 6.6；短驳缺失 → 回退港口通道综合报价
  assert.deepEqual(transit.missingLegs, ['中转短驳公路运价（价格指数未收录）']);
  assert.equal(transit.effSource, 'port_channel');
  assert.equal(transit.totalCost, 87);
  assert.equal(transit.fallback.cost, 87);
  // 腿内：44 + 6.6 + 短驳空价占位
  assert.equal(transit.legs.length, 3);
  assert.equal(transit.legs[2].price, null);
});

test('build：邢台南站公铁联运同样回退综合报价且组合保留', () => {
  const { combos } = O.build(INPUT, FIX);
  const transit = combos.find(c => c.mode === 'rail_transit' && /邢台南站/.test(c.path));
  assert.ok(transit, '邢台南站转运组合应存在');
  assert.equal(transit.effSource, 'port_channel');
});

test('build：仓储节点与汽运承运商候选注入', () => {
  const { combos } = O.build(INPUT, FIX);
  for (const c of combos) {
    assert.deepEqual(c.warehouse, { id: 'wh-1', name: '河北陆港保税物流中心' });
    assert.deepEqual(c.carriers.road, ['武安腾飞汽运车队', '邯邢快运车队']);
  }
});

/* ---------- 智能排序 ---------- */

test('build：排序 = 总成本升序，精确计价优先于综合报价', () => {
  const { combos } = O.build(INPUT, FIX);
  const priced = combos.filter(c => c.totalCost != null);
  for (let i = 1; i < priced.length; i++) {
    assert.ok(priced[i - 1].totalCost <= priced[i].totalCost, '升序');
  }
  // 铁路直达 79.1 < 汽运直达 80.56 < 回退组合 87（回退组合 effSource=port_channel 排后）
  assert.equal(combos[0].mode, 'rail_direct');
  assert.equal(combos[0].rank, 1);
  assert.equal(combos[1].mode, 'road_direct');
  assert.ok(combos.slice(2).every(c => c.effSource === 'port_channel'));
});

test('build：全量无数据时组合保留且总价置空', () => {
  const { combos } = O.build(INPUT, {});
  assert.equal(combos.length, 2); // 无转运线路 → 仅直达两组
  assert.ok(combos.every(c => c.totalCost == null && c.effSource === 'none'));
  assert.ok(combos.every(c => c.missingLegs.length >= 1));
});

test('build：无匹配港口时仍生成骨架组合', () => {
  const input = Object.assign({}, INPUT, { port: '日照港' });
  const { combos } = O.build(input, FIX);
  assert.ok(combos.length >= 2);
  assert.ok(combos.every(c => c.effSource === 'none' || c.effSource === 'port_channel'));
});
