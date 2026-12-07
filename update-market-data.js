/* TarımTakip GitHub Actions market-data updater.
 * Node 20+; run from repository root: node scripts/update-market-data.js
 * Sources are independent; failed sources retain last successful data as stale.
 */
const fs = require("node:fs/promises");
const path = require("node:path");
const pdfParse = require("pdf-parse");

const SOURCES = {
  antalya: {
    id: "antalya",
    name: "Antalya Büyükşehir Belediyesi",
    priceType: "Günlük toptancı hal fiyatı · min–maks",
    url: "https://antalya.bel.tr/tr/halden-gunluk-fiyatlar"
  },
  izmir: {
    id: "izmir",
    name: "İzmir Büyükşehir Belediyesi",
    priceType: "Günlük toptancı hal fiyatı · min–maks",
    url: "https://openapi.izmir.bel.tr/"
  },
  tobb: {
    id: "tobb",
    name: "TOBB Ticaret Borsaları",
    priceType: "Günlük tescilli borsa işlemi · min–maks/ortalama",
    url: "https://borsa.tobb.org.tr/"
  },
  hks: {
    id: "hks",
    name: "Ticaret Bakanlığı HKS (tarim.ai derlemesi)",
    priceType: "Türkiye geneli hacim ağırlıklı ortalama hal fiyatı",
    url: "https://tarim.ai/veri"
  },
  tzob: {
    id: "tzob",
    name: "TZOB üretici–market fiyatları (tarim.ai derlemesi)",
    priceType: "Aylık üretici ve market fiyatı",
    url: "https://tarim.ai/veri"
  }
};

const dateTR = value => {
  if (!value) return null;
  const s = String(value);
  const iso = s.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2,"0")}-${iso[3].padStart(2,"0")}`;
  const tr = s.match(/(\d{1,2})[./](\d{1,2})[./](20\d{2})/);
  if (tr) return `${tr[3]}-${tr[2].padStart(2,"0")}-${tr[1].padStart(2,"0")}`;
  return null;
};

const numberTR = value => {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  let s = String(value).replace(/[^\d,.-]/g, "").trim();
  if (!s) return null;
  if (s.includes(",") && s.includes(".")) s = s.replace(/\./g,"").replace(",",".");
  else if (s.includes(",")) s = s.replace(",",".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

const textOnly = html => String(html || "")
  .replace(/<script[\s\S]*?<\/script>/gi," ")
  .replace(/<style[\s\S]*?<\/style>/gi," ")
  .replace(/<[^>]+>/g," ")
  .replace(/&nbsp;|&#160;/gi," ")
  .replace(/&amp;/gi,"&")
  .replace(/&#39;|&apos;/gi,"'")
  .replace(/&quot;/gi,'"')
  .replace(/&uuml;/gi,"ü").replace(/&Uuml;/g,"Ü")
  .replace(/&ouml;/gi,"ö").replace(/&Ouml;/g,"Ö")
  .replace(/&ccedil;/gi,"ç").replace(/&Ccedil;/g,"Ç")
  .replace(/&nbsp;/gi," ")
  .replace(/\s+/g," ").trim();

async function fetchWithTimeout(url, options = {}, timeoutMs = 18000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal, headers: {
      "User-Agent": "TarimTakip/1.0 (agricultural price reference)",
      ...(options.headers || {})
    }});
  } finally {
    clearTimeout(timer);
  }
}

async function getIzmir() {
  let lastError = "Son 10 günde yayımlanmış fiyat bulunamadı.";
  for (let offset=0; offset<10; offset++) {
    const d = new Date();
    d.setDate(d.getDate()-offset);
    const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
    try {
      const response = await fetchWithTimeout(`https://openapi.izmir.bel.tr/api/ibb/halfiyatlari/sebzemeyve/${key}`);
      if (!response.ok) { lastError = `HTTP ${response.status}`; continue; }
      const body = await response.json();
      const arrays = Array.isArray(body) ? [body] : Object.values(body || {}).filter(Array.isArray);
      const raw = arrays.find(a => a.some(x => x?.MalAdi || x?.malAdi)) || [];
      const records = raw.map(x => ({
        product: String(x.MalAdi || x.malAdi || "").trim(),
        variety: String(x.MalTipAdi || x.malTipAdi || "").trim(),
        unit: String(x.Birim || x.birim || "Kg"),
        min: numberTR(x.AsgariUcret ?? x.asgariUcret),
        max: numberTR(x.AzamiUcret ?? x.azamiUcret),
        date: key
      })).filter(x => x.product && x.min != null && x.max != null && x.min >= 0 && x.max >= x.min);
      if (records.length) return { ...SOURCES.izmir, status:"ok", date:key, records };
    } catch (e) { lastError = e.message; }
  }
  throw new Error(lastError);
}

async function getAntalya() {
  const pageUrl = "https://antalya.bel.tr/tr/halden-gunluk-fiyatlar";
  const page = await fetchWithTimeout(pageUrl);
  if (!page.ok) throw new Error(`Resmî sayfa HTTP ${page.status}`);
  const html = await page.text();

  // PDF URL is discovered from the official page; never hard-code a dated PDF.
  const matches = [...html.matchAll(/https?:\/\/gezipanel\.antalya\.bel\.tr\/Hal\/Uploads\/GunlukFiyatlar\/[^"'<>\\\s]+?\.pdf/gi)];
  const relative = [...html.matchAll(/(?:href|src)\s*=\s*["']([^"']*GunlukFiyatlar[^"']*\.pdf[^"']*)["']/gi)];
  const pdfUrl = matches[0]?.[0] || (relative[0]?.[1] ? new URL(relative[0][1], pageUrl).href : null);
  if (!pdfUrl) throw new Error("Resmî sayfada günlük PDF bağlantısı bulunamadı; belediye sayfa yapısı değişmiş olabilir.");

  const pdfResponse = await fetchWithTimeout(pdfUrl);
  if (!pdfResponse.ok) throw new Error(`Günlük PDF HTTP ${pdfResponse.status}`);
  const buffer = Buffer.from(await pdfResponse.arrayBuffer());
  const parsed = await pdfParse(buffer);
  const lines = String(parsed.text || "").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const joined = lines.join("\n");
  const dateMatch = joined.match(/(\d{1,2})[./](\d{1,2})[./](20\d{2})/);
  const date = dateMatch ? dateTR(dateMatch[0]) : null;
  const records = [];

  // PDF text extraction may place cells on one line or separate lines.
  for (let i=0; i<lines.length; i++) {
    const line = lines[i].replace(/\s+/g," ").trim();
    const m = line.match(/^\d+\s+(.+?)\s+(Kg|Adet|Bağ|Demet|Kasa|Çuval)\s+([\d.,]+)\s+([\d.,]+)$/i);
    if (m) {
      const min = numberTR(m[3]), max = numberTR(m[4]);
      if (m[1] && min != null && max != null && max >= min) {
        records.push({ product:m[1].trim(), unit:m[2], min, max, date });
      }
    }
  }
  if (!records.length) {
    // Conservative fallback: parse repeated product/unit/min/max sequences from extracted text.
    const rx = /(?:^|\n)\s*\d+\s+([^\n]+?)\s+(Kg|Adet|Bağ|Demet)\s+([\d.,]+)\s+([\d.,]+)(?=\s|$)/gim;
    let m;
    while ((m=rx.exec(joined))) {
      const min=numberTR(m[3]), max=numberTR(m[4]);
      if (min != null && max != null && max >= min) records.push({product:m[1].trim(),unit:m[2],min,max,date});
    }
  }
  if (!records.length) throw new Error("Antalya PDF indirildi ancak ürün satırları güvenilir biçimde ayrıştırılamadı.");
  return { ...SOURCES.antalya, status:"ok", date, pdfUrl, records };
}

function parseTobb(html) {
  const rows = [...String(html).matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(x=>x[1]);
  const out = [];
  let currentProduct = "";
  for (const row of rows) {
    const cells = [...row.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(x=>textOnly(x[1]));
    if (!cells.length) continue;
    const joined = cells.join(" | ");
    const productCandidate = cells[0] || "";
    if (/KG\s*$/i.test(productCandidate) || (/^(ARPA|BUĞDAY|BUGDAY|MISIR|ÇAVDAR|YULAF|NOHUT|FASULYE|AYÇİÇEĞİ|ZEYTİNYAĞI|İNCİR|CEVİZ)/i.test(productCandidate))) {
      currentProduct = productCandidate.replace(/\s*-\s*KG\s*$/i,"").trim();
      continue;
    }
    if (cells.length >= 6 && currentProduct) {
      const nums = cells.map(numberTR);
      const numeric = nums.filter(v=>v!=null);
      if (numeric.length >= 4) {
        const min=numeric[0], max=numeric[1], average=numeric[2];
        if (min >= 0 && max >= min && average >= 0) {
          out.push({
            product:currentProduct,
            exchange:cells[0],
            time:cells[1],
            min,max,average,
            volume:cells[5] || null,
            unit:"Kg",
            date:null
          });
        }
      }
    }
  }
  return out;
}

async function getTobb() {
  const url = "https://borsa.tobb.org.tr/index.php";
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`TOBB HTTP ${response.status}`);
  const html = await response.text();
  const dateMatch = textOnly(html).match(/Günlük Fiyat Bilgileri\s*\((\d{1,2}-\d{1,2}-20\d{2})\)/i);
  const date = dateMatch ? (() => {
    const [d,m,y]=dateMatch[1].split("-");
    return `${y}-${m.padStart(2,"0")}-${d.padStart(2,"0")}`;
  })() : null;
  const records = parseTobb(html).map(r=>({...r,date})).filter(r=>r.product);
  if (!records.length) throw new Error("TOBB sayfası açıldı ancak fiyat satırları ayrıştırılamadı.");
  return { ...SOURCES.tobb, status:"ok", date, records };
}

function flattenArray(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== "object") return [];
  for (const key of ["products","urunler","data","items","prices","prices_list"]) {
    if (Array.isArray(data[key])) return data[key];
  }
  return Object.values(data).find(Array.isArray) || [];
}

async function getHks() {
  const url = "https://tarim.ai/api/v1/urunler.json";
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`HKS derleme servisi HTTP ${response.status}`);
  const json = await response.json();
  const rows = flattenArray(json);
  const records = rows.map(x=>({
    product:String(x.name || x.product || x.urun || "").trim(),
    unit:String(x.unit || x.birim || "Kg"),
    average:numberTR(x.price ?? x.average ?? x.avg_price),
    volume:x.volume ?? x.hacim ?? null,
    date:dateTR(x.date || x.data_date)
  })).filter(x=>x.product && x.average != null && x.average >= 0);
  if (!records.length) throw new Error("HKS JSON yanıtında beklenen ürün/fiyat alanları bulunamadı.");
  const dates = records.map(x=>x.date).filter(Boolean).sort();
  return { ...SOURCES.hks, status:"ok", date:dates.at(-1) || null, records };
}

async function getTzob() {
  const url = "https://tarim.ai/api/v1/tzob.json";
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error(`TZOB derleme servisi HTTP ${response.status}`);
  const json = await response.json();
  const raw = Array.isArray(json?.prices) ? json.prices : flattenArray(json?.prices || json);
  const records = raw.map(x=>({
    product:String(x.name || x.product || x.urun || "").trim(),
    unit:String(x.unit || x.birim || "Kg"),
    producer:numberTR(x.producer ?? x.producer_price ?? x.ureticifiyati ?? x.ureticifiyati),
    market:numberTR(x.market ?? x.market_price ?? x.marketfiyati),
    date:dateTR(x.date || x.price_date || x.tarih)
  })).filter(x=>x.product && (x.producer != null || x.market != null))
    .map(x=>({ ...x, average: x.producer != null && x.market != null ? null : undefined }));
  if (!records.length) throw new Error("TZOB JSON yanıtında beklenen üretici/market fiyat alanları bulunamadı.");
  const dates=records.map(x=>x.date).filter(Boolean).sort();
  return { ...SOURCES.tzob, status:"ok", date:dates.at(-1)||null, records };
}

async function main() {
  const outputPath = path.join(process.cwd(), "data", "market-prices.json");
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  let previous = { generatedAt: null, sources: [] };
  try { previous = JSON.parse(await fs.readFile(outputPath, "utf8")); } catch (_) {}
  const previousById = new Map((previous.sources || []).map(s => [s.id, s]));
  const tasks = [
    ["antalya", getAntalya], ["izmir", getIzmir], ["tobb", getTobb],
    ["hks", getHks], ["tzob", getTzob]
  ];
  let successfulUpdates = 0;
  const settled = await Promise.all(tasks.map(async ([id, fn]) => {
    try {
      const fresh = await fn();
      successfulUpdates++;
      return { ...fresh, status: "ok", lastSuccessAt: new Date().toISOString(), error: null };
    } catch (error) {
      const old = previousById.get(id);
      if (old && Array.isArray(old.records) && old.records.length) {
        return {
          ...old,
          status: "stale",
          error: String(error?.message || error).slice(0, 240),
          staleSince: old.staleSince || new Date().toISOString()
        };
      }
      return {
        ...SOURCES[id], status: "unavailable", date: null, records: [],
        lastSuccessAt: null,
        error: String(error?.message || error).slice(0, 240)
      };
    }
  }));
  const payload = {
    schemaVersion: 1,
    generatedAt: successfulUpdates ? new Date().toISOString() : (previous.generatedAt || null),
    updatedSources: successfulUpdates,
    sources: settled
  };
  const serialized = JSON.stringify(payload, null, 2) + "\n";
  const oldSerialized = JSON.stringify(previous, null, 2) + "\n";
  if (serialized !== oldSerialized) {
    await fs.writeFile(outputPath, serialized, "utf8");
    console.log(`Piyasa verisi yazıldı. Başarılı kaynak güncellemesi: ${successfulUpdates}/${tasks.length}`);
  } else {
    console.log("Veri değişmedi; dosya yeniden yazılmadı.");
  }
  for (const source of settled) {
    console.log(`${source.id}: ${source.status}${source.date ? ` (${source.date})` : ""}${source.error ? ` — ${source.error}` : ""}`);
  }
  if (successfulUpdates === 0) console.warn("Hiçbir kaynak güncellenemedi. Önceki başarılı veriler varsa eski olarak korunmuştur.");
}

main().catch(error => {
  console.error("Piyasa veri güncellemesi başarısız:", error);
  process.exitCode = 1;
});
