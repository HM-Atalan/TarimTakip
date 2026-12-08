const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('dashboard switches between tarla crops and the cropData catalog with a 12-card cap', async () => {
  const display = {};
  const picker = {
    value: '', options: [{ value: '' }],
    add(option) { this.options.push(option); },
    addEventListener(_, callback) { this.change = callback; }
  };
  const day = '2026-01-01';
  const rows = [
    ...Array.from({ length: 18 }, (_, i) => ({
      urun: `Domates (Çeşit ${i})`, birim: 'kg', en_dusuk: 22, en_yuksek: 48
    })),
    { urun: 'Biber (Dolma)', birim: 'kg', en_dusuk: 32, en_yuksek: 60 },
    { urun: 'Biber (Sivri)', birim: 'kg', en_dusuk: 21, en_yuksek: 48 },
    { urun: 'Biber', birim: 'kg', en_dusuk: 21, en_yuksek: 60 },
    { urun: 'Elma', birim: 'kg', en_dusuk: 20, en_yuksek: 40 }
  ];
  const browser = vm.createContext({
    AbortSignal,
    Option: class { constructor(label, value) { this.label = label; this.value = value; } },
    document: { querySelector: id => id === '#market-crop' ? picker : display },
    fetch: async url => ({
      ok: true, json: async () => url.startsWith('https:')
        ? { products: [{ name: 'Domates', unit: 'kg', date: day, price: 35 }] }
        : { haller: [{ hal: 'İzmir Hali', tarih: day, fiyatlar: rows }] }
    }),
    DB: { fields: [{ crop: 'Domates' }, { crop: 'Elma', status: 'fallow' }, { crop: 'Biber (sivri)' }] }
  });
  browser.window = browser;
  for (const file of ['cropData.js', 'utils.js', 'market.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), browser);
  }
  await browser.renderMarketPanel();
  const catalog = new Set(Object.values(browser.CROPS).flat());
  assert.deepEqual(new Set(picker.options.slice(1).map(option => option.value)), catalog);
  assert.equal((display.innerHTML.match(/<article /g) || []).length, 12);
  assert.match(display.innerHTML, /Biber \(Sivri\)/);
  assert.match(display.innerHTML, /Hacim ağırlıklı ortalama/);
  assert.doesNotMatch(display.innerHTML, /Elma|Biber \(Dolma\)/);

  picker.value = 'Biber (dolmalık)';
  picker.change();
  await browser.renderMarketPanel();
  assert.match(display.innerHTML, /Biber \(Dolma\)/);
  assert.equal((display.innerHTML.match(/<article /g) || []).length, 1);

  picker.value = 'Buğday';
  picker.change();
  await browser.renderMarketPanel();
  assert.match(display.innerHTML, /Buğday için yayımlanmış fiyat bulunamadı/);
});
