const fs = require('node:fs/promises');
const path = require('node:path');

const file = path.join(__dirname, 'market-prices.json');
const endpoint = 'https://haldebugun.com/api/son.json';
const markets = { istanbul: 'İstanbul Hali', izmir: 'İzmir Hali' };

async function getVarieties(id, hal, date) {
  const response = await fetch(`https://haldebugun.com/indir/${id}-${date}.csv`, {
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const csv = (await response.text()).replace(/^\uFEFF/, '');
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (!header.startsWith('Tarih;Hal;Ürün;Çeşit;Tür;Birim;En düşük (TL);En yüksek (TL);')) {
    throw new Error('CSV sütunları değişti');
  }
  return lines.flatMap(line => {
    const [day, market, product, variety, type, unit, low, high] = line
      .split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/)
      .map(cell => cell.replace(/^"|"$/g, '').replace(/""/g, '"').trim());
    const min = Number(low?.replace(/\./g, '').replace(',', '.'));
    const max = Number(high?.replace(/\./g, '').replace(',', '.'));
    if (market !== hal || day !== date || !product || !variety || !unit ||
        !Number.isFinite(min) || !Number.isFinite(max) || min <= 0 || max < min) return [];
    return [{ urun: `${product} (${variety})`, tip: type, birim: unit, en_dusuk: min, en_yuksek: max }];
  });
}

async function update() {
  const previous = JSON.parse(await fs.readFile(file, 'utf8')).haller || [];
  const response = await fetch(endpoint, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Hal bülteni HTTP ${response.status}`);
  const data = await response.json();
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(new Date());
  let received = 0;
  const updates = await Promise.all(Object.entries(markets).map(async ([id, hal]) => {
    const prior = previous.find(market => market.hal === hal);
    const market = data.haller.find(market => market.hal === hal);
    const fiyatlar = market?.fiyatlar?.filter(row => typeof row.urun === 'string' && row.urun.trim() &&
      typeof row.birim === 'string' && row.birim.trim() && Number.isFinite(row.en_dusuk) &&
      Number.isFinite(row.en_yuksek) && row.en_dusuk > 0 && row.en_yuksek >= row.en_dusuk)
      .map(({ urun, birim, en_dusuk, en_yuksek }) => ({ urun, birim, en_dusuk, en_yuksek }));
    if (!fiyatlar?.length || !/^\d{4}-\d{2}-\d{2}$/.test(market.tarih) || market.tarih > today) {
      console.warn(`${hal}: geçerli bülten alınamadı`);
      return prior;
    }
    received++;
    if (prior?.tarih > market.tarih) return prior;
    const varieties = await getVarieties(id, hal, market.tarih).catch(error => {
      console.warn(`${hal}: çeşit bülteni alınamadı (${error.message})`);
      return prior?.tarih === market.tarih ? prior.fiyatlar.filter(row => row.tip) : [];
    });
    return { hal, tarih: market.tarih, fiyatlar: [...fiyatlar, ...varieties] };
  }));
  const haller = updates.filter(Boolean);
  if (!received) throw new Error('İstanbul ve İzmir için geçerli bülten alınamadı.');
  const temporary = `${file}.tmp`;
  await fs.writeFile(temporary, JSON.stringify({ haller }, null, 2) + '\n');
  await fs.rename(temporary, file);
  haller.forEach(market => console.log(`${market.hal}: ${market.tarih}, ${market.fiyatlar.length} fiyat`));
}

update().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
