/* ============================================================
   market.js – TarımTakip piyasa fiyatları
   Ürün kataloğu: cropData.js içindeki window.CROPS
   Aktif kaynak: İzmir Büyükşehir Belediyesi açık hal fiyatı API'si
   Antalya ve HKS adaptörleri doğrulanmış veri uç noktaları
   sağlanana kadar bilinçli olarak pasif tutulur.
   ============================================================ */

window.MARKET_CACHE = window.MARKET_CACHE || {
  items: null, date: null, fetchedAt: 0, error: null
};

window.MARKET_SOURCE_STATUS = {
  izmir: { name: 'İzmir Büyükşehir Belediyesi', state: 'active', priceType: 'Günlük min.–maks.' },
  antalya: { name: 'Antalya Büyükşehir Belediyesi', state: 'pending', priceType: 'Günlük min.–maks.' },
  hks: { name: 'Ticaret Bakanlığı HKS', state: 'pending', priceType: 'Ortalama fiyat / işlem hacmi' }
};

/* Türkçe karakter, noktalama ve boşlukları standartlaştırır. */
window.marketNorm = value => String(value ?? '')
  .toLocaleUpperCase('tr-TR')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/İ/g, 'I')
  .replace(/ı/g, 'I')
  .replace(/[^A-Z0-9 ]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

/* Kaynaklarda farklı kullanılan adlar için kontrollü eş anlamlılar.
   Ana ürün listesi değildir; esas katalog her zaman CROPS'tur. */
window.MARKET_SYNONYMS = {
  HIYAR: 'SALATALIK',
  SALATALIK: 'SALATALIK',
  'KIRMIZI DOMATES': 'DOMATES'
};

window.extractMarketArray = body => {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== 'object') return [];
  const queue = [body];
  const visited = new Set();
  while (queue.length) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      if (current.some(item => item && (item.MalAdi || item.malAdi || item.mal_adi))) return current;
      current.forEach(value => { if (value && typeof value === 'object') queue.push(value); });
      continue;
    }
    Object.values(current).forEach(value => { if (value && typeof value === 'object') queue.push(value); });
  }
  return [];
};

/* API fiyatları bazen string ve virgüllü ondalık gelebilir. */
window.marketNumber = value => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (value === null || value === undefined || value === '') return null;
  let text = String(value).trim().replace(/\s/g, '');
  if (!text) return null;
  if (text.includes(',') && text.includes('.')) {
    text = text.lastIndexOf(',') > text.lastIndexOf('.')
      ? text.replace(/\./g, '').replace(',', '.')
      : text.replace(/,/g, '');
  } else if (text.includes(',')) {
    text = text.replace(',', '.');
  }
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
};

window.normalizeMarketItem = item => {
  const name = String(item?.MalAdi ?? item?.malAdi ?? item?.mal_adi ?? item?.name ?? '').trim();
  const type = String(item?.MalTipAdi ?? item?.malTipAdi ?? item?.mal_tip_adi ?? item?.type ?? '').trim();
  const unit = String(item?.Birim ?? item?.birim ?? item?.unit ?? 'Kg').trim() || 'Kg';
  const min = window.marketNumber(item?.AsgariUcret ?? item?.asgariUcret ?? item?.asgari_ucret ?? item?.min);
  const max = window.marketNumber(item?.AzamiUcret ?? item?.azamiUcret ?? item?.azami_ucret ?? item?.max);
  if (!name || min === null || max === null || min <= 0 || max <= 0 || max < min) return null;
  return {
    id: `${window.marketNorm(name)}|${window.marketNorm(type)}|${window.marketNorm(unit)}`,
    name, type, unit, min, max,
    source: 'izmir', sourceName: window.MARKET_SOURCE_STATUS.izmir.name,
    priceType: 'min-max'
  };
};

window.fetchMarketPrices = async (force = false) => {
  const cache = window.MARKET_CACHE;
  const ttl = 60 * 60 * 1000;
  if (!force && Array.isArray(cache.items) && Date.now() - cache.fetchedAt < ttl) return cache;

  let lastError = null;
  for (let offset = 0; offset < 10; offset++) {
    const date = new Date();
    date.setDate(date.getDate() - offset);
    const dateKey = window.dateKey(date);
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeout = controller ? setTimeout(() => controller.abort(), 12000) : null;
      let response;
      try {
        response = await fetch(
          `https://openapi.izmir.bel.tr/api/ibb/halfiyatlari/sebzemeyve/${encodeURIComponent(dateKey)}`,
          { method: 'GET', headers: { Accept: 'application/json' }, signal: controller?.signal }
        );
      } finally {
        if (timeout) clearTimeout(timeout);
      }
      if (!response.ok) {
        lastError = new Error(`İzmir API HTTP ${response.status}`);
        continue;
      }
      const body = await response.json();
      const items = window.extractMarketArray(body)
        .map(window.normalizeMarketItem)
        .filter(Boolean);
      if (items.length) {
        window.MARKET_CACHE = {
          items, date: dateKey, fetchedAt: Date.now(), error: null
        };
        return window.MARKET_CACHE;
      }
    } catch (error) {
      lastError = error;
      if (error?.name === 'AbortError') lastError = new Error('İzmir fiyat servisi zaman aşımına uğradı.');
    }
  }

  window.MARKET_CACHE = {
    items: null, date: null, fetchedAt: Date.now(),
    error: lastError || new Error('Son 10 gün içinde yayımlanmış fiyat verisi bulunamadı.')
  };
  return window.MARKET_CACHE;
};

/* CROPS kategorilerinden tekil ürün kataloğu üretir. */
window.getMarketCropCatalog = () => {
  const source = window.CROPS || {};
  const catalog = [];
  const seen = new Set();
  Object.entries(source).forEach(([category, names]) => {
    if (!Array.isArray(names)) return;
    names.forEach(name => {
      const label = String(name ?? '').trim();
      const key = window.marketNorm(label);
      if (!key || seen.has(key)) return;
      seen.add(key);
      catalog.push({ label, key, category });
    });
  });
  return catalog;
};

window.marketCanonicalKey = value => {
  const key = window.marketNorm(value);
  return window.MARKET_SYNONYMS[key] || key;
};

/* Kaynak ürün adı ile CROPS kaydı arasında güvenli eşleşme.
   Çeşitli ürünler (dolmalık/sivri/kapya gibi) genel ürünle eşleştirilmez. */
window.matchMarketProduct = (marketItem, cropLabel) => {
  const marketName = window.marketCanonicalKey(marketItem?.name || '');
  const cropName = window.marketCanonicalKey(cropLabel || '');
  if (!marketName || !cropName) return null;
  if (marketName === cropName) return { level: 'exact', label: cropLabel };

  const marketRaw = String(marketItem?.name || '').trim();
  const cropRaw = String(cropLabel || '').trim();
  const marketBase = window.marketNorm(marketRaw.split('(')[0]);
  const cropBase = window.marketNorm(cropRaw.split('(')[0]);
  const cropHasVariety = /\([^)]*\)/.test(cropRaw);
  const marketHasVariety = /\([^)]*\)/.test(marketRaw);

  /* Genel tarla ürünü, kaynakta aynı ürünün çeşit belirtilmiş adıyla eşleşebilir.
     Çeşitli tarla ürünü ise genel kaynak fiyatına bağlanmaz. */
  if (!cropHasVariety && marketBase === cropBase && marketBase) {
    return { level: marketHasVariety ? 'family' : 'exact', label: cropLabel };
  }
  return null;
};

window.selectMarketProducts = (items, fields = []) => {
  const catalog = window.getMarketCropCatalog();
  const catalogByKey = new Map(catalog.map(crop => [crop.key, crop]));
  const registered = [];
  const registeredKeys = new Set();

  (fields || []).forEach(field => {
    const fieldCrop = String(field?.crop ?? '').trim();
    if (!fieldCrop) return;
    const key = window.marketNorm(fieldCrop);
    const crop = catalogByKey.get(key);
    if (!crop || registeredKeys.has(crop.key)) return;
    registeredKeys.add(crop.key);
    const matches = (items || []).map(item => ({ item, match: window.matchMarketProduct(item, crop.label) }))
      .filter(entry => entry.match)
      .sort((a, b) => (a.match.level === 'exact' ? 0 : 1) - (b.match.level === 'exact' ? 0 : 1));
    matches.forEach(({ item, match }) => registered.push({
      ...item, cropLabel: crop.label, matchLevel: match.level
    }));
  });

  /* Genel görünüm yalnızca CROPS kataloğunda bulunan ürünlerden seçilir. */
  const popularLabels = [
    'Domates', 'Patates', 'Soğan (kuru)', 'Salatalık', 'Elma', 'Portakal',
    'Mandalina', 'Limon', 'Üzüm', 'Karpuz', 'Kavun', 'Havuç'
  ];
  const general = [];
  const generalSeen = new Set();
  popularLabels.forEach(label => {
    const crop = catalog.find(entry => entry.key === window.marketNorm(label));
    if (!crop) return;
    (items || []).forEach(item => {
      const match = window.matchMarketProduct(item, crop.label);
      if (!match || generalSeen.has(item.id)) return;
      generalSeen.add(item.id);
      general.push({ ...item, cropLabel: crop.label, matchLevel: match.level });
    });
  });

  return {
    registered: registered.slice(0, 12),
    general: general.filter(item => !registered.some(registeredItem => registeredItem.id === item.id)).slice(0, 12)
  };
};

window.marketEscape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

window.renderMarketPriceCard = item => `
  <article class="market-item">
    <div class="market-name">${window.marketEscape(item.name)}${item.type ? ` <small>${window.marketEscape(item.type)}</small>` : ''}</div>
    <div class="market-price">${item.min.toLocaleString('tr-TR', { maximumFractionDigits: 2 })}–${item.max.toLocaleString('tr-TR', { maximumFractionDigits: 2 })} ₺</div>
    <div class="market-unit">/ ${window.marketEscape(item.unit)}</div>
    ${item.matchLevel === 'family' ? '<div class="market-match-note">Ürün ailesi eşleşmesi · çeşit belirtilmemiş</div>' : ''}
  </article>`;

window.renderMarketPanel = async (force = false) => {
  const element = document.querySelector('#market-prices');
  if (!element) return;
  element.innerHTML = '<div class="empty"><span class="spin"></span> Güncel hal fiyatları yükleniyor…</div>';

  const data = await window.fetchMarketPrices(force);
  const fields = Array.isArray(window.DB?.fields) ? window.DB.fields : [];
  const hasRegisteredCrops = fields.some(field => String(field?.crop ?? '').trim());

  if (!data.items) {
    element.innerHTML = `
      <div class="market-source-status market-source-error">
        <strong>İzmir fiyat servisine ulaşılamadı.</strong>
        <span>${window.marketEscape(data.error?.message || 'Bilinmeyen bağlantı hatası')}</span>
      </div>
      <div class="market-source-list">${window.renderMarketSourceStatus()}</div>
      <div class="market-footnote">Veri kaynağı: <a href="https://openapi.izmir.bel.tr/" target="_blank" rel="noopener noreferrer">İzmir Büyükşehir Belediyesi Açık Veri</a></div>`;
    return;
  }

  const selected = window.selectMarketProducts(data.items, fields);
  const registeredHtml = selected.registered.length
    ? `<div class="market-section"><div class="market-section-title">Tarla kayıtlarınla eşleşen ürünler</div><div class="market-grid">${selected.registered.map(window.renderMarketPriceCard).join('')}</div></div>`
    : `<div class="market-empty-note">${hasRegisteredCrops ? 'Kayıtlı ürünlerin için İzmir verisinde güvenilir bir ürün/çeşit eşleşmesi bulunamadı.' : 'Henüz tarla ürünü kaydı bulunmuyor.'}</div>`;
  const generalHtml = selected.general.length
    ? `<div class="market-section"><div class="market-section-title">Genel piyasa ürünleri</div><div class="market-grid">${selected.general.map(window.renderMarketPriceCard).join('')}</div></div>`
    : '<div class="market-empty-note">Genel ürün listesindeki ürünler için bu tarihte fiyat verisi bulunamadı.</div>';

  element.innerHTML = `
    <div class="market-meta"><span class="market-source-pill market-source-ok">● İzmir verisi alındı</span><span>Veri tarihi: <strong>${window.marketEscape(data.date)}</strong></span><span>${data.items.length} ürün kaydı</span></div>
    ${registeredHtml}${generalHtml}
    <div class="market-section market-comparison"><div class="market-section-title">Diğer resmî kaynaklar</div><div class="market-source-list">${window.renderMarketSourceStatus()}</div></div>
    <div class="market-footnote">İzmir Büyükşehir Belediyesi günlük hal fiyatlarıdır; üretici satış fiyatı veya gerçekleşmiş çiftçi geliri değildir. <a href="https://openapi.izmir.bel.tr/" target="_blank" rel="noopener noreferrer">Kaynağı aç</a></div>`;
};

window.renderMarketSourceStatus = () => Object.entries(window.MARKET_SOURCE_STATUS)
  .filter(([key]) => key !== 'izmir')
  .map(([, source]) => `
    <div class="market-source-row">
      <div><strong>${window.marketEscape(source.name)}</strong><small>${window.marketEscape(source.priceType)}</small></div>
      <span class="market-source-pill market-source-pending">Entegrasyon bekliyor</span>
    </div>`).join('');

window.refreshMarketPrices = () => window.renderMarketPanel(true);
