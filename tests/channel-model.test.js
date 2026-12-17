/* ============================================================
   通道模型底座 + 组合→运力行唯一映射 · 单元测试
   运行：node --test tests/channel-model.test.js
   覆盖：通道组成结构完整性、计价规则常量、能力边界与量化标准、
         运量派生/时效、共享映射（与建单预填/运力导入同源）
   ============================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../business/flow/channel-model.js');
const D = require('../business/flow/order-new-data.js');

/* ---------- 一、组成结构 ---------- */

test('通道组成：三种通道的层级要素均已在 LEG_TYPES 中定义', () => {
  const modes = Object.keys(M.CHANNELS);
  assert.deepEqual(modes.sort(), ['rail_direct', 'rail_transit', 'road_direct']);
  modes.forEach(mode => {
    const ch = M.channelOf(mode);
    assert.ok(ch.chain.length >= 3, mode + ' 至少含港口/干线/末端');
    ch.chain.forEach(leg => {
      assert.ok(M.LEG_TYPES[leg], mode + ' 引用了未定义要素 ' + leg);
    });
    assert.equal(ch.chain[0], 'port_node');
    assert.equal(ch.chain[ch.chain.length - 1], 'end_node');
  });
});

test('通道结构：联运必经中转节点 + 短驳，直达无短驳', () => {
  assert.ok(M.chainOf('rail_transit').includes('transfer_node'));
  assert.ok(M.chainOf('rail_transit').includes('short_haul'));
  assert.equal(M.chainOf('rail_direct').includes('short_haul'), false);
  assert.equal(M.chainOf('road_direct').includes('rail_trunk'), false);
  assert.equal(M.channelTypeOf('rail_transit'), 'rail_transit');
});

test('要素计价属性：铁路/公路/短驳计价，节点类不单独计价', () => {
  assert.equal(M.LEG_TYPES.rail_trunk.priced, true);
  assert.equal(M.LEG_TYPES.road_trunk.priced, true);
  assert.equal(M.LEG_TYPES.short_haul.priced, true);
  assert.equal(M.LEG_TYPES.port_node.priced, false);
  assert.equal(M.LEG_TYPES.transfer_node.priced, false);
  assert.equal(M.LEG_TYPES.storage_node.priced, false);
  assert.equal(M.LEG_TYPES.end_node.priced, false);
});

/* ---------- 二、计价规则 ---------- */

test('计价规则：含税换算、取整、缺失策略与排序规则完整', () => {
  assert.equal(M.PRICING.taxRate, 1.09);
  assert.equal(M.PRICING.roundingDecimals, 2);
  assert.equal(M.round2(80.555), 80.56);
  assert.equal(M.PRICING.priority.length, 4);
  assert.equal(M.PRICING.missingPolicy.partialPricing, false);
  assert.ok(/升序/.test(M.PRICING.sorting));
});

/* ---------- 三、能力边界 ---------- */

test('能力标准：运力基准与运量派生（天数/列数/短驳车数）', () => {
  assert.equal(M.CAPABILITY.roadTonsPerDay, 2500);
  assert.equal(M.CAPABILITY.railTonsPerTrain, 3500);
  assert.equal(M.CAPABILITY.roadTonsPerTruck, 33);

  const road = M.deriveQty('road_direct', 70000);
  assert.deepEqual(road, { qty: 28, unit: '天' });            // ⌈70000/2500⌉
  const direct = M.deriveQty('rail_direct', 70000);
  assert.equal(direct.qty, 20);                                // ⌈70000/3500⌉
  assert.equal(direct.unit, '列');
  const transit = M.deriveQty('rail_transit', 70000);
  assert.equal(transit.road.qty, 2122);                        // ⌈70000/33⌉
  assert.equal(transit.road.unit, '车');
  assert.equal(M.deriveQty('road_direct', 0).qty, 0);
});

test('能力标准：时效 = ⌈运量/运力⌉，运力>0 最小 1，运力为 0 不可估算', () => {
  assert.equal(M.leadTime(70000, 3500), 20);
  assert.equal(M.leadTime(100, 3500), 1);
  assert.equal(M.leadTime(70000, 0), 0);
  assert.equal(M.leadTime(0, 3500), 0);
  assert.equal(M.defaultCapacityOf('road_direct'), 2500);
  assert.equal(M.defaultCapacityOf('rail_direct'), 3500);
});

test('能力标准：分配边界为 Σ计划量 ≤ 货物总量', () => {
  assert.equal(M.CAPABILITY.allocation.tolerance, 0);
  assert.ok(/cargoTotal/.test(M.CAPABILITY.allocation.rule));
});

/* ---------- 四、组合→运力行 唯一映射 ---------- */

const ORDER = {
  id: 'HZ202611300001',
  destPort: '黄骅港',
  cargoTotal: 70000,
  destination: { station: '武安站', yard: '河北陆港保税物流中心（保税堆场）', steel: '天铁集团' },
};

const COMBO_RAIL = {
  id: 'chan-rail_direct', mode: 'rail_direct', channelType: 'rail_direct',
  totalCost: 79.1, effSource: 'computed', transferStation: '',
  carriers: { rail: '沧州沧港铁路有限公司', road: ['万合集团'] },
  qty: { qty: 20, unit: '列' },
};
const COMBO_TRANSIT = Object.assign({}, COMBO_RAIL, {
  id: 'chan-rail_transit-曹庄镇', mode: 'rail_transit', channelType: 'rail_transit',
  transferStation: '曹庄镇站', totalCost: 87, effSource: 'port_channel',
  qty: { qty: 20, unit: '列', road: { qty: 2122, unit: '车' } },
});
const COMBO_ROAD = Object.assign({}, COMBO_RAIL, {
  id: 'chan-road_direct', mode: 'road_direct', channelType: 'road',
  totalCost: 80.56, qty: { qty: 28, unit: '天' },
});

test('共享映射：铁路直达行口径（运力/时效/承运商/chanId）', () => {
  const r = D.buildCapacityRowFromCombo(COMBO_RAIL, ORDER, 'cap_x');
  assert.equal(r.id, 'cap_x');
  assert.equal(r.orderId, ORDER.id);
  assert.equal(r.chanId, 'chan-rail_direct');
  assert.equal(r.channelType, 'rail_direct');
  assert.equal(r.origin, '黄骅港');
  assert.equal(r.destination, '天铁集团');   // 优先级：钢厂 > 堆场
  assert.equal(r.idleCapacity, 3500);
  assert.equal(r.plannedQty, 70000);
  assert.equal(r.price, 79.1);
  assert.equal(r.leadTime, 20);
  assert.equal(r.carrier, '沧州沧港铁路有限公司');
});

test('共享映射：公铁联运携带中转节点与短驳承运商', () => {
  const r = D.buildCapacityRowFromCombo(COMBO_TRANSIT, ORDER);
  assert.equal(r.channelType, 'rail_transit');
  assert.equal(r.transfer, '曹庄镇站');
  assert.equal(r.roadCarrier, '万合集团');
  assert.equal(r.price, 87);
});

test('共享映射：汽运直达运力基准为 2500 且承运商取公路候选', () => {
  const r = D.buildCapacityRowFromCombo(COMBO_ROAD, ORDER);
  assert.equal(r.channelType, 'road');
  assert.equal(r.idleCapacity, 2500);
  assert.equal(r.leadTime, 28);
  assert.equal(r.carrier, '万合集团');
});

test('建单预填：仅选中组合生成实价行（与运力导入共用同一映射）', () => {
  const order = Object.assign({}, ORDER, {
    smartPlan: { channels: [COMBO_RAIL, COMBO_ROAD], selectedChannelIds: ['chan-road_direct'] },
  });
  const rows = D.buildCapacityFromChannels(order, () => 'cap_y');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'cap_y');
  assert.equal(rows[0].chanId, 'chan-road_direct');
  assert.equal(rows[0].price, 80.56);
});
