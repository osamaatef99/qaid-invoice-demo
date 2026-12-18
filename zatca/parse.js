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
      const others = words.filter((w) => w !== label && line.includes(w));
      const nums = (rest.match(MONEY_RE) || []).filter((n) => !rest.slice(0, rest.indexOf(n)).trim().endsWith("%"));
      if (!nums.length) continue;
      if (others.length >= 2) continue; // سطر عناوين أعمدة، مش قيمة
      const v = toNum(nums[0]);
      if (v != null) return v;
    }
  }
  return null;
}

function firstMatch(lines, patterns) {
  for (const p of patterns) {
    for (const line of lines) {
      const m = line.match(p);
      if (m && m[1]) return m[1].trim();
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
  ]);

  const isoDate = firstMatch(lines, [/(\d{4}-\d{2}-\d{2})/]);
  const looseDate = isoDate ? null : firstMatch(lines, [/(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})/]);
  const time = firstMatch(lines, [/(?<!\d)(\d{1,2}:\d{2}(?::\d{2})?)(?!\d)/]);

  const sellerVat = firstMatch(lines, [
    /(?:الرقم\s*الضريبي|الرقم\s*الضريبي\s*للمورد|VAT\s*(?:Registration\s*)?(?:No|Number)?)\s*:?\s*(\d{15})/i,
    /\b(3\d{14})\b/,
  ]);

  const buyerVat = (() => {
    const pats = [
      /(?:الرقم\s*الضريبي\s*للعميل|الرقم\s*الضريبي\s*للمشتري|VAT\s*(?:No|Number)\s*(?:of\s*)?(?:the\s*)?buyer)\s*:?\s*(\d{15})/i,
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
  const vatStatement = /شامل(ة)?\s*(ضريبة|الضريبة)|تشمل\s*(ضريبة|الضريبة)|includes?\s*VAT|VAT\s*inclusive/i.test(text);
  const addressLine = lines.find((l) =>
    /(الرياض|جدة|الدمام|مكة|المدينة المنورة|المدينة|الخبر|بريدة|عنيزة|أبها|تبوك|حائل|الطائف|جيزان|نجران|ينبع|الأحساء|الهفوف|الجبيل|الخرج)\b/.test(l) ||
    /(طريق|شارع|حي\s|مبنى|ص\.?\s?ب|P\.?O\.?\s?Box|Street|Road|Building)/i.test(l)
  );

  return {
    type, invoiceNo,
    date: isoDate, dateRaw: isoDate || looseDate, dateFormatOk: Boolean(isoDate),
    time: time || null, timeFormatOk: Boolean(time && /^\d{1,2}:\d{2}:\d{2}$/.test(time)),
    seller, sellerVat, buyer, buyerVat,
    subtotal, discount, vatAmount, total,
    currency, items, vatStatement,
    address: addressLine || null,
    lineCount: lines.length,
  };
}

function guessSeller(lines, text) {
  const company = /(شركة|مؤسسة|مكتب|مصنع|متجر|محدودة|Company|LLC|Ltd|Est\.?)/;
  const bad = /(العميل|الرقم|التاريخ|البنود|الإجمالي|العملة|فاتورة|Tax|Invoice)/;
  for (const line of lines) {
    const cand = line.split(/فاتورة\s*ضريبية|فاتورة|Tax Invoice|INVOICE/i)[0].replace(/[—\-|]+$/, "").trim();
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
    if (/^(المجموع|المبلغ|الإجمالي|ضريبة|الخصم|العملة|Total|Subtotal)/.test(line)) break;
    const nums = line.match(MONEY_RE) || [];
    if (nums.length < 3) continue;
    const tot = toNum(nums[nums.length - 1]);
    const unit = toNum(nums[nums.length - 2]);
    const qty = toNum(nums[nums.length - 3]);
    const desc = line.slice(0, line.lastIndexOf(nums[nums.length - 3])).replace(/[—\-|]+$/, "").trim();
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
  /* ملاحظة مهمة: التاريخ جوّه سطر عربي بيتقري في الـPDF بترتيب الأجزاء من الشمال،
     فممكن يطلع 14-12-2026 وهو أصله 2026-12-14. عشان كده الصيغة المش واضحة
     بتتحط «مش متأكد» مش «ناقص». */
  if (!f.dateRaw) {
    add("date", "تاريخ الإصدار", "missing", "مفيش تاريخ إصدار مقروء في الفاتورة",
      "تاريخ الإصدار مطلوب على الطبعة بصيغة YYYY-MM-DD.", "الملحق (2) — بند 3.1");
  } else if (!f.dateFormatOk) {
    add("date", "صيغة تاريخ الإصدار", "unsure",
      `المقروء «${f.dateRaw}». الترتيب في الـPDF ممكن يقلب أجزاء التاريخ، فاتأكد بعينك.`,
      "لو التاريخ مطبوع 14-12-2026، المطلوب 2026-12-14.",
      "الملحق (2) — بند 3.1 (YYYY-MM-DD)");
  } else {
    add("date", "تاريخ الإصدار", "ok", `المقروء ${f.dateRaw}`, null, "الملحق (2) — بند 3.1");
  }

  /* الوقت — إجباري في الفاتورة الإلكترونية، بس مش مطلوب يظهر على الطبعة */
  if (!f.time) {
    add("time", "وقت الإصدار", "unsure", "مفيش وقت مطبوع على الفاتورة",
      "الوقت إجباري في الفاتورة الإلكترونية (HH:mm:ss)، بس مش لازم يظهر على الطبعة.",
      "الملحق (2) — بند 3.2");
  } else if (!f.timeFormatOk) {
    add("time", "وقت الإصدار", "unsure", `المقروء «${f.time}» — الصيغة المطلوبة HH:mm:ss`,
      "زوّد الثواني: 14:32:00 بدل 14:32.", "الملحق (2) — بند 3.2");
  } else {
    add("time", "وقت الإصدار", "ok", `المقروء ${f.time}`, null, "الملحق (2) — بند 3.2");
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
  add("address", "عنوان البائع", f.address ? "ok" : "unsure",
    f.address ? `المقروء: ${f.address.slice(0, 80)}` : "مقدرناش نأكد عنوان من النص",
    "العنوان مطلوب يظهر على الفاتورة.",
    "الملحق (2) — بند 4.2 (عنوان البائع)");

  /* العميل */
  if (isStandard) {
    add("buyer", "اسم العميل", f.buyer ? "ok" : "missing",
      f.buyer ? `المقروء: ${f.buyer}` : "الفاتورة الضريبية (B2B) لازم فيها اسم العميل",
      "اسم العميل إجباري في الفاتورة الضريبية العادية.",
      "الملحق (2) — بند 5.1 (اسم المشتري)");
    add("buyer_vat", "الرقم الضريبي للعميل", f.buyerVat ? "ok" : "unsure",
      f.buyerVat ? `المقروء ${f.buyerVat}` : "لو العميل مسجّل في الضريبة لازم رقمه يظهر؛ ولو مش مسجّل لازم رقم تعريف تاني",
      "لو العميل مسجّل، ضيف رقمه الضريبي. لو مش مسجّل، ضيف رقم تعريف (سجل تجاري/هوية).",
      "الملحق (2) — بنود 5.3 و5.4 (شرطية)");
  } else if (isSimplified) {
    add("buyer", "اسم العميل", "ok",
      f.buyer ? `المقروء: ${f.buyer}` : "مش إجباري في المبسطة إلا لتعليم/صحة خاصة للمواطنين",
      null, "الملحق (2) — بند 5.1 (شرطي)");
  } else {
    add("buyer", "بيانات العميل", "unsure", "مش واضح نوع الفاتورة، فمش بنقدر نحدد إجباري ولا لأ",
      null, "الملحق (2) — بند 5");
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
  } else {
    add("vat_math", "الضريبة = 15% من الصافي", "unsure", "ناقص أرقام، فمش قادرين نتحقق من الحساب",
      null, "الملحق (2) — بند 7.8");
  }

  if (f.subtotal != null && f.vatAmount != null && f.total != null) {
    const base = f.subtotal - (f.discount || 0);
    const expected = base + f.vatAmount;
    const diff = Math.abs(expected - f.total);
    add("total_math", "الإجمالي = الصافي + الضريبة", diff <= Math.max(0.05, expected * 0.002) ? "ok" : "missing",
      `المتوقع ${fmt(expected)} · المطبوع ${fmt(f.total)}`,
      diff <= 0.05 ? null : "الإجمالي مش مطابق لمجموع الصافي والضريبة.",
      "الملحق (2) — بند 8.5");
  } else {
    add("total_math", "الإجمالي = الصافي + الضريبة", "unsure", "ناقص أرقام، فمش قادرين نتحقق",
      null, "الملحق (2) — بند 8.5");
  }

  /* العملة */
  add("currency", "العملة ريال سعودي", f.currency === "SAR" ? "ok" : f.currency ? "missing" : "unsure",
    f.currency === "SAR" ? "SAR مطبوع على الفاتورة" : f.currency ? `العملة المقروءة ${f.currency}` : "مفيش عملة واضحة",
    f.currency && f.currency !== "SAR" ? "الضريبة لازم تكون بالريال السعودي." : null,
    "الملحق (2) — بند 8.4 (VAT Total must be in SAR)");

  /* البنود */
  add("items", "البنود فيها وصف وكمية وسعر", f.items.length ? "ok" : "unsure",
    f.items.length ? `${f.items.length} بند مقروء` : "مقدرناش نقرا بنود بترتيب واضح",
    "كل بند لازم يظهر بوصفه وكميته وسعر وحدته.",
    "الملحق (2) — بنود 7.1 و7.3 و7.4");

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
    add("qr", "رمز QR", "unsure",
      "مفيش رمز QR اتقرأ في الصفحة — يا إما مش موجود يا إما دقته واطية",
      "الـQR إجباري على الفاتورة المطبوعة. اتأكد إنه موجود وإنه مقروء بالموبايل.",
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
