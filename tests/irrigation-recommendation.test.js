const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function load() {
  const ctx = { window: null, console: { log() {}, warn() {}, error() {} }, Date, Math, JSON,
    Number, Object, Array, Set, Map, Promise, document: { querySelector: () => null },
    localStorage: { getItem: () => null, setItem() {} }, SATC: {}, WXC: {}, WX_HISTORY: {},
    RZWB_CACHE: {}, FB_USER: null, FB_MODE: false, SC: {} };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const file of ['constants.js', 'cropData.js', 'utils.js', 'phenology.js', 'soilModel.js', 'events.js']) {
    if (file === 'utils.js') vm.runInContext('window.agrd = crop => CROP_AGR[crop] || CROP_AGR.default;', ctx);
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), ctx, { filename: file });
  }
  ctx.simWX = () => [];
  return ctx;
}

function futureDate(w, offset) {
  const d = new Date(); d.setDate(d.getDate() + offset); return w.dateKey(d);
}

test('FAZ 11: deep root-zone depletion can trigger irrigation even with a wet surface', () => {
  const w = load();
  const field = { id: 'f', crop: 'Buğday', category: 'tahil', soilType: 'tinli', lat: 39, lon: 32 };
  const p = w.getRZWBParams(field);
  w.WXC[field.id] = { days: [] };
  const s = {
    params: p, kc: 1, ETc: 4, et: 4, log: [],
    surface: { Dr: 0, moist: p.fcs, pct: 100, Ks: 1 },
    deep: { Dr: p.taw_d, moist: p.fcd - p.taw_d, pct: 40, Ks: 0 },
  };
  const result = w.calcIrrigationNeed(field, s);
  assert.equal(result.needsIrrigation, true);
  assert.ok(result.DrTotal > result.rawTotal);
  assert.ok(result.recommendedMm > 0);
});

test('irrigation volumes and per-decare doses use the field area in the correct unit', () => {
  const w = load();
  const field = { area: 2500, areaUnit: 'm²' };
  assert.equal(w.parseIrrMm({ qty: 50, unit: 'm3' }, 85, field), 20);
  assert.equal(w.eventAmounts({ type: 'sulama', unit: 'mm', qty: 20, cost: 3, extra: {} }, field).total, 150);
  assert.equal(w.eventAmounts({ type: 'gübre', unit: 'kg/da', qty: 4, cost: 15, extra: {} }, field).total, 150);
  assert.equal(w.eventAmounts({ type: 'gübre', unit: 'kg', qty: 4, cost: 15, extra: {} }, field).total, 60);
  assert.equal(w.areaToDecare({ area: 1, areaUnit: 'acre' }), 4.0468564224);
});

test('harvest uses the selected sale unit and labor uses worker-days', () => {
  const w = load();
  const labor = w.eventAmounts({ type: 'işçilik', unit: 'toplam', cost: 800, extra: { 'e-wc': 3, 'e-wd': 1.5 } }, {});
  const harvest = w.eventAmounts({ type: 'hasat', unit: 'toplam', cost: 400,
    extra: { 'e-hq': 2, 'e-hu': 'ton', 'e-hp': 5000 } }, {});
  assert.equal(labor.total, 3600);
  assert.equal(harvest.revenue, 10000);
  assert.equal(harvest.profit, 9600);
});

test('effective rainfall rises continuously and soil moisture fractions become mm of water', () => {
  const w = load();
  for (const threshold of [5, 15, 30]) {
    assert.ok(w.calcEffectiveRain(threshold + 0.01) > w.calcEffectiveRain(threshold));
  }
  const p = w.getRZWBParams({ soilComposition: { clay: 20, sand: 40, silt: 40 } });
  assert.equal(p.fcs, 71);
  assert.equal(p.fcd, 143);
  assert.equal(p.taw_s, 35);
});

test('FAZ 11: forecast uses effective rainfall and Kc-adjusted ET0', () => {
  const w = load();
  const field = { id: 'f', crop: 'Buğday', category: 'tahil', soilType: 'tinli', lat: 39, lon: 32 };
  const p = w.getRZWBParams(field);
  w.WXC[field.id] = { days: [
    { date: futureDate(w, 1), rain: 40, et0: 6, tmax: 30, tmin: 18 },
    { date: futureDate(w, 2), rain: 0, et0: 4, tmax: 28, tmin: 16 },
  ] };
  const s = {
    params: p, kc: 0.5, ETc: 5, et: 5, log: [],
    surface: { Dr: p.taw_s, moist: p.wps, pct: 20, Ks: 0.2 },
    deep: { Dr: p.taw_d, moist: p.wpd, pct: 20, Ks: 0.2 },
  };
  const result = w.calcIrrigationNeed(field, s);
  assert.equal(result.futRain7d, 40);
  assert.equal(result.futEffectiveRain7d, 34);
  assert.equal(result.futET7d, 5);
  assert.equal(result.recommendedMm, result.deficitMm);
});

test('FAZ 11: extreme recorded irrigation is warned about but never truncated', () => {
  const w = load();
  assert.equal(w.parseIrrMm({ qty: 2000, unit: 'mm' }, 85), 2000);
  assert.equal(w.parseIrrMm({ qty: 500000, unit: 'lt' }, 85), 500);
  assert.equal(w.parseIrrMm({ qty: -10, unit: 'mm' }, 85), 0);
});
