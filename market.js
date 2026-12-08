(() => {
  const hksUrl = 'https://tarim.ai/api/v1/urunler.json';
  const hksSource = 'https://www.hal.gov.tr/Sayfalar/FiyatDetaylari.aspx';
  const municipalSources = {
    'İstanbul Hali': 'https://tarim.ibb.istanbul/tr/istatistik/124/hal-fiyatlari.html',
    'İzmir Hali': 'https://acikveri.bizizmir.com/dataset/sebze-ve-meyve-hal-fiyatlari'
  };
  const preferredNames = {
    HIYAR: 'SALATALIK', 'KURU SOGAN': 'SOGAN KURU', 'YESIL SOGAN': 'SOGAN TAZE',
    'TAZE SOGAN': 'SOGAN TAZE', 'TAZE FASULYE': 'FASULYE TAZE',
    'TAZE BARBUNYA': 'BARBUNYA TAZE', 'TAZE BEZELYE': 'BEZELYE TAZE',
    'DOLMALIK BIBER': 'BIBER DOLMALIK', 'SIVRI BIBER': 'BIBER SIVRI',
    'KAPYA BIBER': 'BIBER KAPYA', 'BIBER DOLMA': 'BIBER DOLMALIK',
    'BEYAZ LAHANA': 'LAHANA'
  };
  const normal = value => String(value ?? '').toLocaleUpperCase('tr-TR')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
  const canonical = value => {
    const key = normal(value);
    return preferredNames[key] || key;
  };
  const dayTR = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(new Date());
  const validDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= dayTR();
  const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
  const money = value => value.toLocaleString('tr-TR', { maximumFractionDigits: 2 });
  const esc = value => window.esc(value);
  const getCatalog = () => [...new Set(Object.values(window.CROPS).flat())]
    .sort((a, b) => a.localeCompare(b, 'tr-TR'));

  const matchesCrop = (name, crop) => {
    if (canonical(name) === canonical(crop)) return true;
    // Generic crops can use named varieties. Specific crops require a matching label.
    return !/[()]/.test(crop) && !crop.startsWith('Sera ') &&
      /\(/.test(name) && canonical(name.split('(')[0]) === canonical(crop);
  };

  function municipalPrices(body) {
    return (body?.haller || []).flatMap(market => {
      if (!Object.hasOwn(municipalSources, market.hal) || !validDate(market.tarih) ||
          !Array.isArray(market.fiyatlar)) return [];
      return market.fiyatlar.filter(row => row.urun && row.birim && positive(row.en_dusuk) &&
        positive(row.en_yuksek) && row.en_dusuk <= row.en_yuksek).map(row => ({
        name: row.urun, kind: row.tip, unit: row.birim, date: market.tarih, market: market.hal,
        min: row.en_dusuk, max: row.en_yuksek
      }));
    });
  }

  function nationalPrices(body) {
    return (body?.products || []).filter(row => row.name && row.unit && validDate(row.date) && positive(row.price))
      .map(row => ({ name: row.name, unit: row.unit, date: row.date, market: 'Türkiye geneli (HKS)', average: row.price }));
  }

  const fallback = ['Domates', 'Patates', 'Salatalık', 'Elma', 'Portakal', 'Mandalina', 'Limon', 'Havuç'];
  function selectPrices(items, crops) {
    const groups = crops.map(crop => items.filter(row => matchesCrop(row.name, crop))
      .sort((a, b) => Number(canonical(b.name) === canonical(crop)) - Number(canonical(a.name) === canonical(crop)) ||
        b.date.localeCompare(a.date)));
    const selected = new Map();
    for (let index = 0; groups.some(group => index < group.length) && selected.size < 12; index++) {
      for (const group of groups) {
        const row = group[index];
        if (!row) continue;
        const key = JSON.stringify([row.market, row.date, canonical(row.name), row.kind, row.unit, row.min, row.max, row.average]);
        selected.set(key, row);
        if (selected.size === 12) break;
      }
    }
    return [...selected.values()];
  }

  async function readPrices(url, parse) {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(7000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const items = parse(await response.json());
    if (!items.length) throw new Error('Geçerli fiyat bulunamadı');
    return items;
  }

  let selectedCrop = '';
  let pending;
  let cached;
  let renderSequence = 0;
  const cacheMinutes = 15 * 60 * 1000;
  async function getPrices(force) {
    if (pending) return pending;
    if (!force && cached && Date.now() - cached.time < cacheMinutes) return cached;
    pending = Promise.allSettled([
      readPrices(hksUrl, nationalPrices),
      readPrices('./market-prices.json', municipalPrices)
    ]).then(results => {
      const sources = results.map((result, i) => result.status === 'fulfilled'
        ? { items: result.value, failed: false }
        : { items: cached?.sources[i].items || [], failed: true });
      cached = { sources, time: Date.now() };
      return cached;
    }).finally(() => { pending = null; });
    return pending;
  }

  function card(row) {
    const price = row.average ? money(row.average) : `${money(row.min)}–${money(row.max)}`;
    return `<article class="market-item">
      <div class="market-name">${esc(row.name)}</div>
      <div class="market-price">${price} ₺ / ${esc(row.unit)}</div>
      <div class="market-unit">${esc(row.market)} · ${esc(row.date.split('-').reverse().join('.'))}</div>
      <div class="market-unit">${row.average ? 'Hacim ağırlıklı ortalama' : 'En düşük – en yüksek'}${row.kind ? ' · ' + esc(row.kind) : ''}</div>
    </article>`;
  }

  window.renderMarketPanel = async (force = false) => {
    const element = document.querySelector('#market-prices');
    const picker = document.querySelector('#market-crop');
    if (!element || !picker) return;
    const catalog = getCatalog();
    if (picker.options.length === 1) {
      catalog.forEach(crop => picker.add(new Option(crop, crop)));
      picker.addEventListener('change', () => {
        selectedCrop = picker.value;
        window.renderMarketPanel();
      });
    }
    const serial = ++renderSequence;
    if (!cached || force) element.textContent = 'Hal fiyatları yükleniyor…';
    const { sources } = await getPrices(force);
    if (serial !== renderSequence) return;
    const items = sources.flatMap(source => source.items);
    const fields = [...new Set((window.DB?.fields || []).filter(field => field.status !== 'fallow')
      .map(field => field.crop?.trim()).filter(Boolean))];
    const crops = selectedCrop ? [selectedCrop] : fields.length ? fields : fallback.filter(name => catalog.includes(name));
    const rows = selectPrices(items, crops);
    const message = !items.length ? 'Hal fiyatlarına şu anda ulaşılamıyor.'
      : selectedCrop ? `${selectedCrop} için yayımlanmış fiyat bulunamadı.`
      : fields.length ? 'Tarla ürünlerin için yayımlanmış fiyat bulunamadı.' : 'Yayımlanmış fiyat bulunamadı.';
    const warning = sources.some(source => source.failed) && items.length
      ? '<p class="market-empty-note">Bazı kaynaklara ulaşılamadı. Mevcut bültenler kendi tarihleriyle gösteriliyor.</p>' : '';
    element.innerHTML = rows.length ? `${warning}<div class="market-grid">${rows.map(card).join('')}</div>
      <div class="market-footnote"><a href="${hksSource}">Ticaret Bakanlığı HKS</a> · <a href="https://tarim.ai/veri">tarim.ai derlemesi</a><br>
      <a href="${municipalSources['İstanbul Hali']}">İBB</a> ve <a href="${municipalSources['İzmir Hali']}">İzmir Büyükşehir Belediyesi</a> açık verisi ·
      <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> · <a href="https://haldebugun.com/acik-veri">haldebugun.com derlemesi</a></div>`
      : `${warning}<div class="market-empty-note">${esc(message)}</div>`;
  };
  window.refreshMarketPrices = () => window.renderMarketPanel(true);
})();
