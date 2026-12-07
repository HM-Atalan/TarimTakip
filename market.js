/* ============================================================
 * TarımTakip – Piyasa fiyatları
 * Kaynaklar: Antalya BB, İzmir BB, TOBB, HKS/TZOB (tarim.ai derlemesi)
 * CROPS tek ürün kataloğudur. Kaynaklar farklı fiyat türleriyle ayrı tutulur.
 * ============================================================ */
(() => {
  "use strict";

  const DATA_URL = new URL("data/market-prices.json", document.baseURI);
  const CACHE_KEY = "tt_market_cache_v2";
  const CACHE_TTL = 30 * 60 * 1000;
  const MAX_AGE_DAYS = 7;

  window.MARKET_CACHE = window.MARKET_CACHE || { data: null, fetchedAt: 0, error: null };

  const norm = value => String(value ?? "")
    .toLocaleUpperCase("tr-TR")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/İ/g, "I")
    .replace(/ı/g, "I")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");

  const escapeHTML = value => {
    if (typeof window.esc === "function") return window.esc(String(value ?? ""));
    return String(value ?? "").replace(/[&<>"']/g, c => ({
      "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
    }[c]));
  };

  const cropEntries = () => {
    // cropData.js declares `const CROPS` (global lexical binding), not window.CROPS.
    const catalog = window.CROPS || (typeof CROPS !== "undefined" ? CROPS : {});
    const out = [];
    Object.entries(catalog).forEach(([category, values]) => {
      if (!Array.isArray(values)) return;
      values.forEach(label => out.push({ label: String(label), category }));
    });
    return out;
  };

  // Yalnızca gerçek eş anlamlılar; çeşit adlarını silen genel alias kullanılmaz.
  const SYNONYMS = {
    "HIYAR": ["SALATALIK"],
    "SALATALIK": ["HIYAR"],
    "MISIR": ["MISIR DANE"],
    "ZEYTIN YAGLIK": ["ZEYTIN"],
    "ZEYTIN SOFRALIK": ["ZEYTIN"]
  };

  const baseName = value => {
    const n = norm(value);
    return n
      .replace(/^SERA /, "")
      .replace(/\s*\([^)]*\)\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  };

  const safeMatch = (cropLabel, marketName) => {
    const a = norm(cropLabel);
    const b = norm(marketName);
    if (!a || !b) return false;
    if (a === b) return true;

    // norm() parantezleri temizlediği için çeşit bilgisini ham etiketten al.
    // Kaynakta çeşit adı açıkça yoksa çeşide özel tarlaya genel fiyat eşleştirme.
    const rawVariety = String(cropLabel ?? "").match(/\(([^)]+)\)/)?.[1];
    if (rawVariety) {
      const v = norm(rawVariety);
      if (!v || !b.includes(v)) return false;
    }

    const aBase = baseName(a);
    const bBase = baseName(b);
    if (aBase === bBase) return true;

    const aliases = SYNONYMS[a] || SYNONYMS[aBase] || [];
    if (aliases.some(x => b === norm(x) || baseName(b) === norm(x))) return true;

    // Yalnızca tam kelime dizisi eşleşmesi. Kısa alt dizgilerle eşleştirme yok.
    const wordsA = aBase.split(" ").filter(Boolean);
    const wordsB = bBase.split(" ").filter(Boolean);
    if (!wordsA.length || !wordsB.length) return false;
    return wordsA.length === wordsB.length && wordsA.every((w, i) => w === wordsB[i]);
  };

  const registeredCrops = () => {
    const fields = Array.isArray(window.DB?.fields) ? window.DB.fields : [];
    const catalog = cropEntries();
    const selected = [];
    const seen = new Set();

    fields.forEach(field => {
      if (!field?.crop) return;
      const cropNorm = norm(field.crop);
      const entry = catalog.find(x => norm(x.label) === cropNorm);
      const label = entry?.label || String(field.crop);
      const key = norm(label);
      if (!seen.has(key)) {
        seen.add(key);
        selected.push({ label, category: entry?.category || "diğer", fieldNames: [field.name].filter(Boolean) });
      } else {
        const existing = selected.find(x => norm(x.label) === key);
        if (existing && field.name && !existing.fieldNames.includes(field.name)) existing.fieldNames.push(field.name);
      }
    });
    return selected;
  };

  const productForRecord = record => {
    const candidates = cropEntries();
    const exact = candidates.find(x => norm(x.label) === norm(record.product || record.name));
    if (exact) return exact.label;
    const matched = candidates.find(x => safeMatch(x.label, record.product || record.name));
    return matched?.label || String(record.product || record.name || "Diğer");
  };

  const isRecent = date => {
    if (!date) return false;
    const d = new Date(`${date}T12:00:00`);
    if (Number.isNaN(d.getTime())) return false;
    return (Date.now() - d.getTime()) / 86400000 <= MAX_AGE_DAYS;
  };

  const money = value => Number(value).toLocaleString("tr-TR", {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  });

  const renderSourceCard = source => {
    const status = source.status || (source.records?.length ? "ok" : "unavailable");
    const cls = status === "ok" ? "ok" : (status === "partial" || status === "stale") ? "partial" : "err";
    const statusText = status === "ok" ? "Güncel veri" : status === "stale" ? "Son başarılı veri (eski)" : status === "partial" ? "Kısmi veri" : "Ulaşılamadı";
    const count = Array.isArray(source.records) ? source.records.length : 0;
    return `<div class="market-source">
      <div class="market-source-head">
        <div class="market-source-name">${escapeHTML(source.name || source.id)}</div>
        <span class="market-status ${cls}">${statusText}</span>
      </div>
      <div class="market-source-meta">
        ${escapeHTML(source.priceType || "Fiyat türü belirtilmemiş")}<br>
        Tarih: ${escapeHTML(source.date || "—")} · ${count} kayıt
        ${source.error ? `<div class="market-error">${escapeHTML(source.error)}</div>` : ""}
        ${source.url ? `<a href="${escapeHTML(source.url)}" target="_blank" rel="noopener">Kaynağı aç ↗</a>` : ""}
      </div>
    </div>`;
  };

  const recordPrice = record => {
    const unit = record.unit || "—";
    if (record.min != null && record.max != null) {
      return `<div class="market-source-line"><span>${escapeHTML(record.sourceName || record.source)}</span>
        <span class="market-price-value">${money(record.min)}–${money(record.max)} ₺</span></div>
        <div class="market-price-sub">/${escapeHTML(unit)} · ${escapeHTML(record.date || "—")} · Min–maks</div>`;
    }
    if (record.average != null) {
      return `<div class="market-source-line"><span>${escapeHTML(record.sourceName || record.source)}</span>
        <span class="market-price-value">${money(record.average)} ₺</span></div>
        <div class="market-price-sub">/${escapeHTML(unit)} · ${escapeHTML(record.date || "—")} · Ortalama
        ${record.volume != null ? ` · Hacim: ${escapeHTML(record.volume)}` : ""}</div>`;
    }
    if (record.producer != null || record.market != null) {
      const producer = record.producer != null ? `${money(record.producer)} ₺` : "—";
      const market = record.market != null ? `${money(record.market)} ₺` : "—";
      return `<div class="market-source-line"><span>${escapeHTML(record.sourceName || record.source)}</span>
        <span class="market-price-value">Üretici ${producer}<br>Market ${market}</span></div>
        <div class="market-price-sub">/${escapeHTML(unit)} · ${escapeHTML(record.date || "—")} · TZOB karşılaştırması</div>`;
    }
    return "";
  };

  const buildProductCards = data => {
    const allRecords = (data.sources || []).flatMap(s =>
      (s.records || []).map(r => ({ ...r, source: s.id, sourceName: s.name, priceType: s.priceType }))
    );

    const registered = registeredCrops();
    const priorityLabels = registered.map(x => x.label);

    const chosen = [];
    const used = new Set();
    priorityLabels.forEach(label => {
      const matching = allRecords.filter(r => safeMatch(label, [r.product || r.name, r.variety].filter(Boolean).join(" ")));
      if (matching.length) {
        const key = norm(label);
        if (!used.has(key)) {
          used.add(key);
          chosen.push({ label, records: matching });
        }
      }
    });

    // General market products are appended from actual source records.
    // CROPS remains the sole field-crop catalogue; no second alias catalogue is maintained.
    const sourceProductLabel = r => [r.product || r.name, r.variety].filter(Boolean).map(x => String(x).trim()).filter(Boolean).join(" ");
    const generalNames = [...new Set(allRecords.map(sourceProductLabel).filter(Boolean))];
    generalNames.forEach(sourceName => {
      const canonical = cropEntries().find(x => safeMatch(x.label, sourceName));
      const label = canonical?.label || sourceName;
      const key = norm(label);
      if (used.has(key)) return;
      const matches = allRecords.filter(r => norm(sourceProductLabel(r)) === norm(sourceName));
      if (matches.length) {
        used.add(key);
        chosen.push({ label, records: matches });
      }
    });

    return chosen.slice(0, 24).map(item => {
      const rows = item.records
        .filter(r => (r.min != null && r.max != null) || r.average != null || r.producer != null || r.market != null)
        .sort((a,b) => String(a.sourceName).localeCompare(String(b.sourceName), "tr"));
      if (!rows.length) return "";
      return `<div class="market-product">
        <div class="market-product-title"><span>${escapeHTML(item.label)}</span><span class="tag tgr">${rows.length} kaynak</span></div>
        ${rows.map(r => `<div class="market-product-source">${recordPrice(r)}</div>`).join("")}
      </div>`;
    }).join("");
  };

  window.fetchMarketPrices = async (force = false) => {
    const now = Date.now();
    if (!force && window.MARKET_CACHE.data && now - window.MARKET_CACHE.fetchedAt < CACHE_TTL) {
      return window.MARKET_CACHE.data;
    }

    // Last known good data is retained separately; it is never relabelled as current.
    if (!force) {
      try {
        const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
        if (cached?.data && now - cached.savedAt < 7 * 86400000) {
          window.MARKET_CACHE = { data: cached.data, fetchedAt: cached.savedAt, error: null };
        }
      } catch (_) {}
    }

    try {
      const dataUrl = new URL(DATA_URL.href);
      dataUrl.searchParams.set("v", String(Date.now()));
      const response = await fetch(dataUrl.href, {
        method: "GET",
        headers: { "Accept": "application/json" },
        cache: "no-store"
      });
      if (!response.ok) throw new Error(`Piyasa servisi HTTP ${response.status}`);
      const data = await response.json();
      if (!data || !Array.isArray(data.sources)) throw new Error("Piyasa servisi beklenen veri biçimini döndürmedi.");

      window.MARKET_CACHE = { data, fetchedAt: now, error: null };
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ data, savedAt: now })); } catch (_) {}
      return data;
    } catch (error) {
      window.MARKET_CACHE.error = error;
      if (window.MARKET_CACHE.data) return window.MARKET_CACHE.data;
      throw error;
    }
  };

  window.renderMarketPanel = async (force = false) => {
    const el = document.querySelector("#market-prices");
    if (!el) return;
    el.innerHTML = `<div class="market-loading"><span class="spin"></span> Piyasa kaynakları sorgulanıyor…</div>`;

    try {
      const data = await window.fetchMarketPrices(force);
      const sources = data.sources || [];
      const cards = buildProductCards(data);
      const failed = sources.filter(s => s.status !== "ok").length;
      const updated = data.generatedAt || new Date().toISOString();

      el.innerHTML = `
        <div class="market-toolbar">
          <div class="market-note">Kaynakların fiyat türleri birbirinden ayrıdır. Hal min–maks, borsa işlem fiyatı ve HKS ortalaması aynı istatistik değildir.</div>
          <div class="market-note">Son sorgu: ${escapeHTML(new Date(updated).toLocaleString("tr-TR"))}</div>
        </div>
        <div class="market-source-grid">${sources.map(renderSourceCard).join("")}</div>
        <div class="market-section-title">${registeredCrops().length ? "Tarlalarında kayıtlı ürünler ve piyasa referansları" : "Genel piyasa ürünleri"}</div>
        <div class="market-products">${cards || `<div class="market-empty">Eşleşen ürün fiyatı bulunamadı. Kaynak kayıtları yukarıda listelenmiştir.</div>`}</div>
        ${failed ? `<div class="market-note market-stale" style="margin-top:9px;">${failed} kaynak güncellenemedi. "Son başarılı veri (eski)" olarak işaretlenen fiyatlar güncel kabul edilmemelidir; tarihi kaynak kartında gösterilir.</div>` : ""}
        <div class="market-note" style="margin-top:9px;">Fiyatlar referans niteliğindedir; ürün çeşidi, kalite, ambalaj, hal/tescil ve işlem koşulları farklı olabilir. Satış teklifi veya üretici eline geçen net fiyat değildir.</div>`;
    } catch (error) {
      el.innerHTML = `<div class="market-empty">Piyasa verileri alınamadı: ${escapeHTML(error.message)}
        <div style="margin-top:8px"><button class="btn btns" onclick="window.refreshMarketPrices()">Tekrar dene</button></div>
        <div class="market-note" style="margin-top:8px">Piyasa verileri GitHub Actions tarafından üretilen data/market-prices.json dosyasından okunur. İlk veri üretimi henüz yapılmamış olabilir.</div></div>`;
    }
  };

  window.refreshMarketPrices = () => window.renderMarketPanel(true);
})();
