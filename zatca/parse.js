/* قراءة نص الفاتورة وفحصها مقابل متطلبات ZATCA.
   منطق بناء السطور والنطاقات (labels) متحوّل من extractor.py بتاع قيد،
   وبيشتغل هنا في المتصفح على نص PDF.js. الدوال هنا نقية: بتاخد نص، بترجّع بيانات. */

const AR = "\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff";
const AR_RE = new RegExp(`[${AR}]`);
const SHAPED_RE = /[\ufb50-\ufdff\ufe70-\ufeff]/;
const MONEY_RE = /[0-9][0-9,]*(?:\.[0-9]{1,2})?/g;

/* ── بناء السطور من عناصر PDF.js ───────────────────────────────
   كل عنصر له transform [.., x, y] و width و height. السطر = عناصر بنفس y،
   والكلمة = عناصر متلاصقة. العربي بيتقلب ويترجع لأصله (NFKC) لأن الـPDF
   بيخزّن الحروف في شكلها النهائي وبترتيب بصري. */
export function buildLines(items) {
  const rows = new Map();
  for (const it of items) {
    const str = (it.str || "").trim();
    if (!str) continue;
    const x = it.transform[4];
    const y = Math.round(it.transform[5] / 4) * 4;
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y).push({ x, w: it.width || 0, s: str, h: it.height || 10 });
  }
  const ys = [...rows.keys()].sort((a, b) => b - a); // من فوق لتحت
  const lines = [];
  for (const y of ys) {
    const toks = tokens(rows.get(y));
    const line = toks.join(" ").replace(/\s+/g, " ").trim();
    if (line) lines.push(line);
  }
  return lines;
}

function tokens(cells) {
  cells.sort((a, b) => a.x - b.x);
  const groups = [];
  let cur = [];
  for (const c of cells) {
    if (cur.length) {
      const prev = cur[cur.length - 1];
      const size = c.h || 10;
      const gap = c.x - (prev.x + prev.w);
      const aPrev = AR_RE.test(prev.s);
      const aCur = AR_RE.test(c.s);
      if (gap > 0.18 * size || (aPrev !== aCur && gap > 0.05 * size)) {
        groups.push(cur);
        cur = [];
      }
    }
    cur.push(c);
  }
  if (cur.length) groups.push(cur);

  const out = groups.map((g) => {
    let s = g.map((c) => c.s).join("");
    if (SHAPED_RE.test(s)) s = [...s].reverse().join("");
    return { x: g[0].x, s: norm(s) };
  });

  if (out.some((o) => AR_RE.test(o.s))) out.sort((a, b) => b.x - a.x);
  else out.sort((a, b) => a.x - b.x);
  return out.map((o) => o.s).filter(Boolean);
}

function norm(s) {
  // NFKC بيرجّع الحروف العربية من أشكالها المتصلة (ﺔ → ة)، وبيوحّد الأرقام.
  return (s || "").normalize("NFKC").replace(/\u0640/g, "");
}


/* ── التواريخ ─────────────────────────────────────────────────
   قاعدة YYYY-MM-DD في معيار XML (BR-KSA-F-01) بتخص حقول الـXML.
   على الطبعة، دليل الفوترة الضريبية بتاع الهيئة بيسمح بالتاريخ بالأرقام
   بترتيب يوم/شهر/سنة، وأمثلته نفسها فيها 15/10/2020 وتاريخ مكتوب بالعربي.
   فالأداة بتقبل أي تاريخ واضح، و«محتاج تأكيد» للحالات الملتبسة فعلاً بس. */
const AR_MONTHS = {
  "يناير": 1, "فبراير": 2, "مارس": 3, "أبريل": 4, "ابريل": 4, "مايو": 5, "يونيو": 6,
  "يوليو": 7, "أغسطس": 8, "اغسطس": 8, "سبتمبر": 9, "أكتوبر": 10, "اكتوبر": 10,
  "نوفمبر": 11, "ديسمبر": 12,
};

function arDigits(s) {
  return (s || "")
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

const pad = (n) => String(n).padStart(2, "0");
const isoOf = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const validYmd = (y, m, d) => y >= 2000 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31;

/* بيرجّع { raw, iso, kind } — kind: clear | ambiguous | none */
/* أرقام عربية-هندية جوه نص عربي بتطلع مقلوبة في الـPDF (٨١ بدل ١٨)،
   فبنجرب القراءة كما هي وبعد قلب كل مجموعة أرقام، واللي تطلع تاريخ صحيح هي الصح. */
function arDigitVariants(raw) {
  const straight = arDigits(raw);
  const flipped = arDigits(raw.replace(/[\u0660-\u0669\u06f0-\u06f9]{2,}/g, (m) => [...m].reverse().join("")));
  return straight === flipped ? [straight] : [straight, flipped];
}

export function parseDate(lines) {
  const raw = lines.join("\n");
  for (const text of arDigitVariants(raw)) {
    const hit = parseDateFrom(text);
    if (hit && hit.kind !== "none") return hit;
  }
  return { raw: null, iso: null, kind: "none" };
}

function parseDateFrom(text) {

  const arabic = text.match(/(\d{1,4})\s*(?:من\s*)?(يناير|فبراير|مارس|أبريل|ابريل|مايو|يونيو|يوليو|أغسطس|اغسطس|سبتمبر|أكتوبر|اكتوبر|نوفمبر|ديسمبر)\s*(\d{1,4})/);
  if (arabic) {
    const a = +arabic[1], b = +arabic[3];
    const y = a > 31 ? a : b > 31 ? b : null;
    const d = a > 31 ? b : a;
    const m = AR_MONTHS[arabic[2]];
    if (y && validYmd(y, m, d)) return { raw: arabic[0], iso: isoOf(y, m, d), kind: "clear" };
  }

  const iso = text.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/);
  if (iso && validYmd(+iso[1], +iso[2], +iso[3])) {
    return { raw: iso[0], iso: isoOf(+iso[1], +iso[2], +iso[3]), kind: "clear" };
  }

  const num = text.match(/(?<!\d)(\d{1,2})([-/.])(\d{1,2})\2(\d{2,4})(?!\d)/);
  if (num) {
    const a = +num[1], b = +num[3];
    let y = +num[4];
    if (y < 100) y += 2000;
    const raw = num[0];
    if (a > 12 && b <= 12 && validYmd(y, b, a)) return { raw, iso: isoOf(y, b, a), kind: "clear" };
    if (b > 12 && a <= 12 && validYmd(y, a, b)) return { raw, iso: isoOf(y, a, b), kind: "clear" };
    if (validYmd(y, b, a)) return { raw, iso: isoOf(y, b, a), kind: "ambiguous", alt: isoOf(y, a, b) };
  }
  return { raw: null, iso: null, kind: "none" };
}

/* ── استخراج الحقول ──────────────────────────────────────────── */
const NUM_TOKEN = /^[\d][\d,]*(?:\.\d{1,2})?$/;

function toNum(s) {
  if (s == null) return null;
  const v = parseFloat(String(s).replace(/,/g, ""));
  return Number.isFinite(v) ? v : null;
}

function fmt(v) {
  return v == null ? null : v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/* رقم مربوط بلافتة: أول رقم بعد اللافتة في نفس السطر، مع تجاهل النِسب. */
function valueAfter(lines, labels) {
  const words = ["الكمية", "سعر الوحدة", "الوصف", "البنود", "الإجمالي", "Total", "Qty"];
  for (const label of labels) {
    for (const line of lines) {
      const at = line.indexOf(label);
      if (at < 0) continue;
      const rest = line.slice(at + label.length);
      const before = line.slice(0, at);
      const others = words.filter((w) => w !== label && line.includes(w));
      const pick = (txt) => {
        const found = [...txt.matchAll(new RegExp(MONEY_RE.source, "g"))];
        const nums = found.filter((m) => {
          const n = m[0];
          const at = m.index;
          const before = txt.slice(Math.max(0, at - 8), at).trim().toLowerCase();
          const after = txt.slice(at + n.length, at + n.length + 1);
          if (before.endsWith("%") || after === "%") return false;      // نسبة
          if (before.endsWith(":") || after === ":") return false;      // وقت
          if (/^(no|رقم|الرقم|\.no)$/.test(before.replace(/[.:]/g, ""))) return false; // رقم تعريف
          if (!n.includes(".") && !n.includes(",") && n.replace(/\D/g, "").length >= 13) return false; // رقم ضريبي/هوية
          return true;
        });
        return nums.length ? toNum(nums[nums.length - 1][0]) : null;
      };
      if (others.length >= 2) continue; // سطر عناوين أعمدة، مش قيمة
      const v = pick(rest) ?? pick(before);
      if (v != null) return v;
    }
  }
  return null;
}

function firstMatch(lines, patterns, needDigit = false) {
  for (const p of patterns) {
    for (const line of lines) {
      const m = line.match(p);
      if (!m || !m[1]) continue;
      const v = m[1].trim();
      if (needDigit && !/\d/.test(v)) continue;
      return v;
    }
  }
  return null;
}

export function parseFields(lines) {
  const text = lines.join("\n");

  // نوع الفاتورة
  let type = null;
  if (/فاتورة\s*ضريبية\s*مبسطة|Simplified\s*Tax\s*Invoice/i.test(text)) type = "simplified";
  else if (/فاتورة\s*ضريبية|Tax\s*Invoice/i.test(text)) type = "standard";
  else if (/فاتورة|invoice/i.test(text)) type = "unknown";

  const invoiceNo = firstMatch(lines, [
    /رقم\s*الفاتورة\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/._]{2,30})/,
    /(?:Invoice|INV)\s*(?:No\.?|Number|#)\s*:?\s*([A-Za-z0-9][A-Za-z0-9\-/._]{2,30})/i,
    /([A-Za-z0-9][A-Za-z0-9\-/._]{2,30})\s*:?\s*(?:Invoice\s*(?:No\.?|Number)|INV(?![\w-]))\b/i,
  ], false);

  const dt = parseDate(lines);
  const time = firstMatch(lines, [/(?<!\d)(\d{1,2}:\d{2}(?::\d{2})?)(?!\d)/]);

  const sellerVat = firstMatch(lines, [
    /(?:الرقم\s*الضريبي|الرقم\s*الضريبي\s*للمورد|VAT\s*(?:Registration\s*)?(?:No|Number)?)\s*:?\s*(\d{15})/i,
    /\b(3\d{14})\b/,
  ]);

  const buyerVat = (() => {
    const pats = [
      /(?:الرقم\s*الضريبي\s*للعميل|الرقم\s*الضريبي\s*للمشتري)\s*:?\s*(\d{15})/,
      /(?:Buyer|Customer)\s*VAT\s*(?:No\.?|Number)?\s*:?\s*(\d{15})/i,
      /VAT\s*(?:No\.?|Number)\s*(?:of\s*)?(?:the\s*)?(?:buyer|customer)\s*:?\s*(\d{15})/i,
    ];
    for (const p of pats) for (const line of lines) {
      const m = line.match(p);
      if (m) return m[1];
    }
    return null;
  })();

  const seller = firstMatch(lines, [
    /(?:اسم\s*)?(?:المورد|البائع)\s*:?\s*(.{3,70})/,
    /(?:Seller|Supplier)\s*:?\s*(.{3,70})/i,
  ]) || guessSeller(lines, text);

  const buyerOtherId = (() => {
    for (const line of lines) {
      if (!/(العميل|المشتري|Buyer|Customer)/i.test(line)) continue;
      const m = line.match(/(?:سجل\s*تجاري|السجل\s*التجاري|هوية|رقم\s*الهوية|C\.?R\.?|ID)\s*:?\s*(\d{8,12})/i);
      if (m) return m[1];
    }
    return null;
  })();

  const buyer = firstMatch(lines, [
    /(?:اسم\s*)?(?:العميل|المشتري)\s*:?\s*(.{3,70})/,
    /(?:Buyer|Customer)\s*:?\s*(.{3,70})/i,
  ]);

  const subtotal = valueAfter(lines, [
    "المجموع قبل الضريبة", "المبلغ قبل الضريبة", "الإجمالي قبل الضريبة",
    "المجموع الخاضع للضريبة", "المبلغ الخاضع للضريبة", "الخاضع للضريبة",
    "المجموع بعد الخصم", "الصافي", "Subtotal", "Taxable Amount",
  ]);
  const discount = valueAfter(lines, ["الخصم", "Discount"]);
  const vatAmount = valueAfter(lines, [
    "ضريبة القيمة المضافة", "مبلغ الضريبة", "الضريبة", "VAT Amount", "Total VAT", "VAT",
  ]);
  const total = valueAfter(lines, [
    "الإجمالي المستحق", "المبلغ المستحق", "الإجمالي شامل", "الإجمالي مع الضريبة",
    "المجموع الكلي", "الإجمالي", "Grand Total", "Total",
  ]);

  const currency = /(SAR|ر\.س|ريال)/.test(text) ? "SAR" : /(USD|دولار|\$)/.test(text) ? "USD" : null;

  const items = parseItems(lines);
  const hasItemsHeader = /(^|\s)(البنود|الأصناف|تفاصيل الفاتورة|Items)(\s|$)/.test(text) || (/الوصف/.test(text) && /الكمية/.test(text));
  const vatStatement = /شامل(ة)?\s*(ضريبة|الضريبة)|تشمل\s*(ضريبة|الضريبة)|includes?\s*VAT|VAT\s*inclusive/i.test(text);
  const addressLine = lines.find((l) =>
    /(الرياض|جدة|الدمام|مكة|المدينة المنورة|المدينة|الخبر|بريدة|عنيزة|أبها|تبوك|حائل|الطائف|جيزان|نجران|ينبع|الأحساء|الهفوف|الجبيل|الخرج)\b/.test(l) ||
    /(طريق|شارع|حي\s|مبنى|ص\.?\s?ب|P\.?O\.?\s?Box|Street|Road|Building)/i.test(l)
  );

  return {
    type, invoiceNo,
    dateRaw: dt.raw, dateISO: dt.iso, dateKind: dt.kind, dateAlt: dt.alt || null,
    time: time || null, timeFormatOk: Boolean(time && /^\d{1,2}:\d{2}:\d{2}$/.test(time)),
    seller, sellerVat, buyer, buyerVat, buyerOtherId,
    subtotal, discount, vatAmount, total,
    currency, items, hasItemsHeader, vatStatement,
    address: addressLine || null,
    lineCount: lines.length,
  };
}

function guessSeller(lines, text) {
  const company = /(شركة|مؤسسة|مكتب|مصنع|متجر|محدودة|Company|LLC|Ltd|\bEst\b)/i;
  const bad = /(العميل|الرقم|التاريخ|البنود|الإجمالي|العملة|فاتورة|Tax|Invoice)/;
  for (const line of lines) {
    const parts = line.split(/فاتورة\s*ضريبية|فاتورة|Tax Invoice|INVOICE/i).map((x) => x.replace(/^[\s.\-—|]+|[\s.\-—|]+$/g, "").trim());
    const cand = parts[0] || parts[1] || "";
    if (company.test(cand) && !bad.test(cand) && cand.length > 3 && cand.length <= 70) return cand;
  }
  return null;
}

function parseItems(lines) {
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^(البنود|الأصناف|تفاصيل الفاتورة|Items)$/.test(lines[i]) || (/الوصف/.test(lines[i]) && /الكمية/.test(lines[i]))) {
      start = i;
      break;
    }
  }
  if (start < 0) return [];
  const rows = [];
  for (const line of lines.slice(start + 1)) {
    if (/^(المجموع|المبلغ|الإجمالي|ضريبة|الخصم|العملة|Total|Subtotal)/.test(line) && /\d/.test(line)) break;
    const nums = line.match(MONEY_RE) || [];
    if (nums.length < 3) continue;
    // الترتيب العربي: وصف ثم كمية ثم سعر ثم إجمالي. الترتيب الإنجليزي بيطلع معكوس
    // (إجمالي، سعر، كمية، وصف) فبنعرف الاتجاه من أول حرف في السطر.
    const ltrNums = /^[\d]/.test(line);
    const tot = toNum(ltrNums ? nums[0] : nums[nums.length - 1]);
    const unit = toNum(ltrNums ? nums[1] : nums[nums.length - 2]);
    const qty = toNum(ltrNums ? nums[2] : nums[nums.length - 3]);
    const desc = (ltrNums
      ? line.slice(line.lastIndexOf(nums[2]) + nums[2].length)
      : line.slice(0, line.lastIndexOf(nums[nums.length - 3]))
    ).replace(/[—\-|]+$/, "").trim();
    if (!desc || tot == null) continue;
    rows.push({ desc, qty, unit, total: tot });
  }
  return rows;
}

/* ── فك الـQR (TLV) ──────────────────────────────────────────── */
export function decodeQrTlv(raw) {
  let text = (raw || "").trim();
  // بعض الفواتير بتحط الـbase64 مباشرة، وبعضها بتحطه جوه نص تاني.
  const b64 = text.replace(/^data:.*?base64,/, "");
  let bytes;
  try {
    const bin = atob(b64.replace(/\s+/g, ""));
    bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return { ok: false, reason: "not_base64" };
  }
  const tags = {};
  let i = 0;
  while (i + 2 <= bytes.length) {
    const tag = bytes[i];
    const len = bytes[i + 1];
    if (tag < 1 || tag > 9 || i + 2 + len > bytes.length) return { ok: false, reason: "bad_tlv" };
    const val = bytes.slice(i + 2, i + 2 + len);
    tags[tag] = new TextDecoder("utf-8").decode(val);
    i += 2 + len;
  }
  if (!tags[1] || !tags[2]) return { ok: false, reason: "missing_tags", tags };
  return { ok: true, tags, phase: tags[6] ? 2 : 1 };
}

/* ── القواعد ─────────────────────────────────────────────────── */
/* كل قاعدة: اسم، حالة، إيه المطلوب، والمصدر. الحالة: ok | missing | unsure */
export function runRules(f, qr) {
  const R = [];
  const add = (id, name, status, detail, fix, src) => R.push({ id, name, status, detail, fix, src });

  const isSimplified = f.type === "simplified";
  const isStandard = f.type === "standard";

  /* نوع الفاتورة */
  add("type", "نوع الفاتورة مكتوب على المستند",
    f.type === "simplified" || f.type === "standard" ? "ok" : "missing",
    f.type === "simplified" ? "فاتورة ضريبية مبسطة" : f.type === "standard" ? "فاتورة ضريبية" : "مفيش عنوان «فاتورة ضريبية» أو «فاتورة ضريبية مبسطة»",
    "العنوان لازم يكون مكتوب صريح: «فاتورة ضريبية» أو «فاتورة ضريبية مبسطة».",
    "الملحق (2) — بند 1.1 (نوع الفاتورة)");

  /* رقم الفاتورة */
  add("invoice_no", "رقم الفاتورة",
    f.invoiceNo ? "ok" : "missing",
    f.invoiceNo ? `المقروء: ${f.invoiceNo}` : "مش لاقيين رقم فاتورة في نص المستند",
    "رقم متسلسل فريد من نظامك، ومطبوع على الفاتورة.",
    "الملحق (2) — بند 2.1 (Invoice Reference Number)");

  /* التاريخ */
  const qrStampDate = qr && qr.ok && qr.tags && qr.tags[3] ? (String(qr.tags[3]).match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || null : null;
  if (f.dateKind === "none") {
    add("date", "تاريخ الإصدار", "missing", "مفيش تاريخ إصدار مقروء في الفاتورة",
      "تاريخ إصدار الفاتورة لازم يكون مطبوع عليها.", "الملحق (2) — بند 3.1");
  } else if (f.dateKind === "clear") {
    const conflict = qrStampDate && f.dateISO && qrStampDate !== f.dateISO;
    add("date", "تاريخ الإصدار", conflict ? "missing" : "ok",
      `المطبوع ${f.dateRaw}${f.dateISO && f.dateRaw !== f.dateISO ? ` (${f.dateISO})` : ""}`,
      conflict ? `تاريخ الـQR ${qrStampDate} مختلف عن تاريخ الفاتورة المطبوع.` : null,
      "الملحق (2) — بند 3.1 · دليل الفوترة الضريبية (التاريخ بالأرقام يوم/شهر/سنة)");
  } else {
    const qrMatch = qrStampDate && (qrStampDate === f.dateISO || qrStampDate === f.dateAlt);
    add("date", "تاريخ الإصدار", qrMatch ? "ok" : "unsure",
      qrMatch ? `المطبوع ${f.dateRaw} — والـQR بيأكد إنه ${qrStampDate}`
              : `المطبوع ${f.dateRaw} — ينفع ${f.dateISO} أو ${f.dateAlt}`,
      null,
      "الملحق (2) — بند 3.1 · دليل الفوترة الضريبية (يوم/شهر/سنة)");
  }

  /* الوقت: إجباري في الفاتورة الإلكترونية، ومش مطلوب على الطبعة —
     فلو مش مطبوع بناخده من الـQR (Tag 3) لو موجود. */
  const qrStamp = qr && qr.ok && qr.tags && qr.tags[3] ? String(qr.tags[3]) : null;
  if (f.time && f.timeFormatOk) {
    add("time", "وقت الإصدار", "ok", `المقروء ${f.time}`, null, "الملحق (2) — بند 3.2");
  } else if (f.time) {
    add("time", "وقت الإصدار", "missing", `المطبوع «${f.time}» — الصيغة المطلوبة HH:mm:ss`,
      "زوّد الثواني: 14:32:00 بدل 14:32.", "الملحق (2) — بند 3.2 (HH:mm:ss)");
  } else if (qrStamp) {
    const qrDate = (qrStamp.match(/^(\d{4}-\d{2}-\d{2})/) || [])[1] || null;
    const sameDate = !f.dateISO || !qrDate || qrDate === f.dateISO;
    add("time", "وقت الإصدار", sameDate ? "ok" : "missing",
      `مش مطبوع، وموجود في QR: ${qrStamp}`,
      sameDate ? null : "تاريخ الوقت اللي جوه الـQR مختلف عن تاريخ الفاتورة المطبوع.",
      "الملحق (2) — بند 3.2 · الدليل الفني (Tag 3)");
  } else {
    add("time", "وقت الإصدار", "ok",
      "مش مطبوع — وده مسموح: الوقت إجباري في الفاتورة الإلكترونية، بس مش مطلوب يظهر على الطبعة",
      null, "الملحق (2) — بند 3.2 (الظهور على الطبعة: غير مطلوب)");
  }

  /* البائع */
  add("seller", "اسم البائع", f.seller ? "ok" : "missing",
    f.seller ? `المقروء: ${f.seller}` : "مش لاقيين اسم البائع في النص",
    "اسم المنشأة زي ما هو في شهادة التسجيل.",
    "الملحق (2) — بند 4.1 (اسم البائع)");

  /* الرقم الضريبي للبائع */
  if (!f.sellerVat) {
    add("seller_vat", "الرقم الضريبي للبائع", "missing", "مفيش رقم ضريبي بـ15 رقماً في الفاتورة",
      "الرقم الضريبي 15 رقماً، بيبدأ وينتهي بـ3.",
      "الملحق (2) — بند 4.3 · الدليل الفني ص.24 (15 رقماً، تبدأ وتنتهي بـ3)");
  } else if (!/^3\d{13}3$/.test(f.sellerVat)) {
    add("seller_vat", "الرقم الضريبي للبائع", "missing",
      `المقروء ${f.sellerVat} — مش 15 رقماً بيبدأ وينتهي بـ3`,
      "راجع الرقم: 15 رقماً، أول رقم 3 وآخر رقم 3.",
      "الملحق (2) — بند 4.3 · الدليل الفني ص.24");
  } else {
    add("seller_vat", "الرقم الضريبي للبائع", "ok", `المقروء ${f.sellerVat} — 15 رقماً`,
      null, "الملحق (2) — بند 4.3");
  }

  /* العنوان */
  add("address", "عنوان البائع", f.address ? "ok" : "missing",
    f.address ? `المقروء: ${f.address.slice(0, 80)}` : "مقدرناش نأكد عنوان من النص",
    "العنوان مطلوب يظهر على الفاتورة.",
    "الملحق (2) — بند 4.2 (عنوان البائع)");

  /* العميل */
  if (isStandard) {
    add("buyer", "اسم العميل", f.buyer ? "ok" : "missing",
      f.buyer ? `المقروء: ${f.buyer}` : "الفاتورة الضريبية (B2B) لازم فيها اسم العميل",
      "اسم العميل إجباري في الفاتورة الضريبية العادية.",
      "الملحق (2) — بند 5.1 (اسم المشتري)");
    add("buyer_vat", "رقم تعريف العميل", (f.buyerVat || f.buyerOtherId) ? "ok" : "missing",
      f.buyerVat ? `الرقم الضريبي: ${f.buyerVat}` : f.buyerOtherId ? `رقم تعريف بديل: ${f.buyerOtherId}` : "مفيش رقم ضريبي ولا رقم تعريف بديل للعميل",
      (f.buyerVat || f.buyerOtherId) ? null : "الفاتورة الضريبية محتاجة رقم العميل الضريبي، أو رقم تعريف بديل (سجل تجاري/هوية).",
      "الملحق (2) — بنود 5.3 و5.4");
  } else if (isSimplified) {
    add("buyer", "اسم العميل", "ok",
      f.buyer ? `المقروء: ${f.buyer}` : "مش إجباري في المبسطة إلا لتعليم/صحة خاصة للمواطنين",
      null, "الملحق (2) — بند 5.1 (شرطي)");
  }

  /* المبالغ */
  add("subtotal", "المبلغ قبل الضريبة", f.subtotal != null ? "ok" : "missing",
    f.subtotal != null ? fmt(f.subtotal) : "مفيش مبلغ خاضع للضريبة مقروء",
    "المبلغ الخاضع للضريبة لازم يكون مطبوع.",
    "الملحق (2) — بند 8.3");

  add("vat_amount", "مبلغ الضريبة", f.vatAmount != null ? "ok" : "missing",
    f.vatAmount != null ? fmt(f.vatAmount) : "مفيش مبلغ ضريبة مقروء",
    "إجمالي الضريبة لازم يكون مطبوع.",
    "الملحق (2) — بند 8.4");

  add("total", "الإجمالي شامل الضريبة", f.total != null ? "ok" : "missing",
    f.total != null ? fmt(f.total) : "مفيش إجمالي مقروء",
    "الإجمالي شامل الضريبة لازم يكون مطبوع.",
    "الملحق (2) — بند 8.5");

  /* الحساب */
  if (f.subtotal != null && f.vatAmount != null) {
    const base = f.subtotal - (f.discount || 0);
    const expected = base * 0.15;
    const diff = Math.abs(expected - f.vatAmount);
    const tol = Math.max(0.05, Math.abs(expected) * 0.002);
    add("vat_math", "الضريبة = 15% من الصافي", diff <= tol ? "ok" : "missing",
      `المتوقع ${fmt(expected)} · المطبوع ${fmt(f.vatAmount)}`,
      diff <= tol ? null : "راجع حساب الضريبة أو نسبة الضريبة على الفاتورة.",
      "لائحة الضريبة — 15% (الملحق (2) بند 7.8)");
  }

  if (f.subtotal != null && f.vatAmount != null && f.total != null) {
    const base = f.subtotal - (f.discount || 0);
    const expected = base + f.vatAmount;
    const diff = Math.abs(expected - f.total);
    add("total_math", "الإجمالي = الصافي + الضريبة", diff <= Math.max(0.05, expected * 0.002) ? "ok" : "missing",
      `المتوقع ${fmt(expected)} · المطبوع ${fmt(f.total)}`,
      diff <= 0.05 ? null : "الإجمالي مش مطابق لمجموع الصافي والضريبة.",
      "الملحق (2) — بند 8.5");
  }

  /* العملة */
  add("currency", "العملة ريال سعودي", f.currency === "SAR" ? "ok" : f.currency ? "missing" : "unsure",
    f.currency === "SAR" ? "SAR مطبوع على الفاتورة" : f.currency ? `العملة المقروءة ${f.currency}` : "مفيش عملة واضحة",
    f.currency && f.currency !== "SAR" ? "الضريبة لازم تكون بالريال السعودي." : null,
    "الملحق (2) — بند 8.4 (VAT Total must be in SAR)");

  /* البنود */
  if (f.items.length) {
    add("items", "البنود فيها وصف وكمية وسعر", "ok", `${f.items.length} بند مقروء`, null,
      "الملحق (2) — بنود 7.1 و7.3 و7.4");
  } else if (f.hasItemsHeader) {
    add("items", "بنود الفاتورة", "unsure",
      "فيه قسم بنود في الفاتورة، بس الأعمدة مش مقروءة كسطور (وصف/كمية/سعر/إجمالي)",
      "لو البنود مطبوعة كأعمدة عادية، الأداة هتقراها. لو التخطيط مختلف، راجعها بعينك.",
      "الملحق (2) — بنود 7.1 و7.3 و7.4");
  } else {
    add("items", "بنود الفاتورة", "missing", "مفيش بنود (وصف/كمية/سعر) مقروءة في الفاتورة",
      "الفاتورة لازم فيها بنود بوصفها وكميتها وسعرها.",
      "الملحق (2) — بنود 7.1 و7.3 و7.4");
  }

  /* عبارة شامل الضريبة */
  if (isSimplified) {
    add("vat_statement", "عبارة «شامل ضريبة القيمة المضافة»", f.vatStatement ? "ok" : "missing",
      f.vatStatement ? "العبارة موجودة" : "الفاتورة المبسطة لازم تقول إن المبلغ شامل الضريبة",
      "ضيف سطر: «المبالغ تشمل ضريبة القيمة المضافة».",
      "الملحق (2) — بند 7.11 (statement “inclusive of VAT”)");
  }

  /* الـQR */
  if (qr && qr.ok) {
    const t = qr.tags;
    add("qr", "رمز QR مقروء", "ok",
      `اتقرأ وفيه ${Object.keys(t).length} حقول (المرحلة ${qr.phase === 2 ? "الثانية" : "الأولى"})`,
      null, "الملحق (2) — بند 2.4 · الدليل الفني ص.58 (TLV)");

    const sameName = t[1] && f.seller && loose(t[1]) && loose(f.seller) && (loose(t[1]).includes(loose(f.seller).slice(0, 8)) || loose(f.seller).includes(loose(t[1]).slice(0, 8)));
    add("qr_seller", "اسم البائع في QR = المطبوع", t[1] ? (sameName ? "ok" : "unsure") : "missing",
      t[1] ? `داخل QR: ${t[1]}` : "مفيش اسم بائع جوه الـQR",
      sameName ? null : "راجع إن الـQR متولّد من نفس الفاتورة.",
      "الدليل الفني — حقول QR (Tag 1)");

    add("qr_vat", "الرقم الضريبي في QR = المطبوع",
      t[2] && f.sellerVat ? (t[2] === f.sellerVat ? "ok" : "missing") : "unsure",
      t[2] ? `داخل QR: ${t[2]}` : "مفيش رقم ضريبي جوه الـQR",
      t[2] && f.sellerVat && t[2] !== f.sellerVat ? "الرقم داخل الـQR مختلف عن المطبوع — QR مش متولّد من الفاتورة دي." : null,
      "الدليل الفني — حقول QR (Tag 2)");

    const tTotal = toNum(t[4]);
    add("qr_total", "الإجمالي في QR = المطبوع",
      tTotal != null && f.total != null ? (Math.abs(tTotal - f.total) <= 0.05 ? "ok" : "missing") : "unsure",
      t[4] ? `داخل QR: ${t[4]}` : "مفيش إجمالي جوه الـQR",
      tTotal != null && f.total != null && Math.abs(tTotal - f.total) > 0.05 ? "الإجمالي داخل الـQR مختلف عن المطبوع." : null,
      "الدليل الفني — حقول QR (Tag 4)");

    const tVat = toNum(t[5]);
    add("qr_vat_amount", "الضريبة في QR = المطبوعة",
      tVat != null && f.vatAmount != null ? (Math.abs(tVat - f.vatAmount) <= 0.05 ? "ok" : "missing") : "unsure",
      t[5] ? `داخل QR: ${t[5]}` : "مفيش مبلغ ضريبة جوه الـQR",
      tVat != null && f.vatAmount != null && Math.abs(tVat - f.vatAmount) > 0.05 ? "مبلغ الضريبة داخل الـQR مختلف عن المطبوع." : null,
      "الدليل الفني — حقول QR (Tag 5)");
  } else if (qr && qr.found) {
    add("qr", "محتوى رمز QR", "missing",
      "لقينا رمز QR على الفاتورة، بس اللي جواه مش الـTLV المتوقّع (5 حقول على الأقل)",
      "الرمز لازم يتولّد من الفاتورة نفسها ويحتوي: اسم البائع، الرقم الضريبي، الوقت، الإجمالي، الضريبة.",
      "الملحق (2) — بند 2.4 · الدليل الفني ص.58 (TLV)");
  } else {
    add("qr", "رمز QR", "missing",
      "مفيش رمز QR اتقرأ في الصفحة (جرّبناه على ٤ مقاسات وتقسيمات للصفحة)",
      "الـQR إجباري على الفاتورة المطبوعة، ولازم يتولّد من الفاتورة نفسها.",
      "الملحق (2) — بند 2.4 · الدليل الفني ص.58");
  }

  return R;
}

function loose(s) {
  return (s || "").replace(/[\s\u0640]/g, "").replace(/[إأآا]/g, "ا").replace(/[ىي]/g, "ي").replace(/ة/g, "ه");
}

/* الحاجات اللي مش ممكن تتأكد من PDF مهما عملت */
export const IMPOSSIBLE = [
  { name: "الختم التشفيري (Cryptographic Stamp)", why: "بيتولد بمفتاح خاص جوه جهاز الإصدار، ومش بيتطبع على الورق." },
  { name: "هاش الفاتورة والفاتورة السابقة (Hash / PIH)", why: "محتوى XML موقّع — الـPDF نسخة للقراءة بس." },
  { name: "العداد (ICV) والـUUID", why: "مش مطلوب يظهروا في الطبعة، فغيابهم مش عيب." },
  { name: "إن الرقم الضريبي مسجّل فعلاً عند الهيئة", why: "ده بيتأكد من خدمة التحقق بتاعة ZATCA، مش من الفاتورة." },
  { name: "الإبلاغ أو الخلوص (Reporting / Clearance)", why: "بيحصل على منصة فاتورة، مش على الورق." },
];
