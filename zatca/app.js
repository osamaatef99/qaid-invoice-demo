import { parseFields, runRules, decodeQrTlv, IMPOSSIBLE } from "./parse.js";
import * as pdfjs from "./vendor/pdf.min.mjs";

pdfjs.GlobalWorkerOptions.workerSrc = "./vendor/pdf.worker.min.mjs";

const $ = (sel, root = document) => root.querySelector(sel);
const API = ((window.QAID_ZATCA && window.QAID_ZATCA.api) || "").replace(/\/$/, "");
const CONTACTS = (window.QAID_ZATCA && window.QAID_ZATCA.contacts) || [];

const els = {
  dropzone: $("#dropzone"),
  file: $("#file"),
  pick: $("#pick"),
  sample: $("#sample"),
  working: $("#working"),
  workingText: $("#working-text"),
  notice: $("#notice"),
  section: $("#result-section"),
  report: $("#report"),
  verdict: $("#verdict-title"),
};

const MAX_MB = 10;
let busy = false;

/* ── helpers ─────────────────────────────────────────── */
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* الأرقام والتواريخ جوه جملة عربية بتتقلب في العرض (bidi)، فبنثبّتها LTR. */
const escLtr = (s) =>
  esc(s).replace(/([A-Za-z0-9][A-Za-z0-9,.:\-\/]*)/g, (m) => `<bdi dir="ltr">${m}</bdi>`);

function count(n, one, two, few, many) {
  if (n === 0) return `لا ${many}`;
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${n} ${few}`;
  return `${n} ${many}`;
}

const TYPE_LABEL = {
  simplified: "فاتورة ضريبية مبسطة",
  standard: "فاتورة ضريبية",
  unknown: "نوع غير واضح",
};

function showNotice(msg) {
  els.notice.textContent = msg;
  els.notice.hidden = false;
}

function setWorking(text) {
  els.workingText.textContent = text;
}

/* ── قراءة الـQR من الصفحة ───────────────────────────── */
async function scanQr(file) {
  let doc;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  } catch {
    return { found: false, ok: false, reason: "no_pdf" };
  }
  const pages = Math.min(doc.numPages, 2);
  let nonTlv = null;
  const tryDecode = (img) => (window.jsQR ? window.jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" }) : null);

  for (let p = 1; p <= pages; p++) {
    const page = await doc.getPage(p);
    for (const scale of [1.6, 2.2, 3.2, 4.2]) {
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      await page.render({ canvasContext: ctx, viewport }).promise;
      let img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let hit = tryDecode(img);
      // لو مش لاقيه في الصفحة كلها، بنقسّمها 4 أرباع ونحاول تاني (QR صغير أو دقته واطية).
      if (!hit) {
        const halfW = Math.floor(canvas.width / 2), halfH = Math.floor(canvas.height / 2);
        const quads = [[0, 0], [halfW, 0], [0, halfH], [halfW, halfH]];
        for (const [qx, qy] of quads) {
          const c2 = document.createElement("canvas");
          c2.width = halfW; c2.height = halfH;
          c2.getContext("2d").drawImage(canvas, qx, qy, halfW, halfH, 0, 0, halfW, halfH);
          const img2 = c2.getContext("2d").getImageData(0, 0, halfW, halfH);
          hit = tryDecode(img2);
          if (hit) break;
        }
      }
      canvas.width = canvas.height = 0;
      if (hit && hit.data) {
        const parsed = decodeQrTlv(hit.data);
        if (parsed.ok) return { found: true, ...parsed };
        nonTlv = { found: true, ok: false, reason: parsed.reason };
        break;
      }
    }
    if (nonTlv) break;
  }
  return nonTlv || { found: false, ok: false, reason: "not_found" };
}

/* ── الاستخراج من خدمة قيد ───────────────────────────── */
async function extract(file) {
  if (!API) throw new Error("خدمة الاستخراج مش مضبوطة (config.js).");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 75000);
  try {
    const res = await fetch(`${API}/api/extract`, {
      method: "POST",
      headers: { "Content-Type": "application/pdf" },
      body: file,
      signal: ctrl.signal,
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `الخدمة ردّت بـ${res.status}`);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

/* ── التشغيل ─────────────────────────────────────────── */
async function handle(file) {
  if (busy) return;
  if (!file) return;
  const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
  if (!isPdf) return showNotice("الملف لازم يكون PDF.");
  if (file.size > MAX_MB * 1024 * 1024) return showNotice(`الحد الأقصى ${MAX_MB} ميجا.`);

  busy = true;
  els.notice.hidden = true;
  els.section.hidden = true;
  els.dropzone.hidden = true;
  els.working.hidden = false;
  els.sample.disabled = true;
  setWorking("جارٍ قراءة الفاتورة…");

  const tick = setTimeout(() => setWorking("بنفك رمز الـQR وبنفحص الحقول…"), 1200);
  const slow = setTimeout(() => setWorking("أول فاتورة في الجلسة بتاخد شوية وقت لحد ما الخدمة تصحى…"), 6000);

  try {
    const [data, qr] = await Promise.all([extract(file), scanQr(file).catch(() => null)]);
    const lines = Array.isArray(data.lines) ? data.lines : [];
    const fields = parseFields(lines);
    const rules = runRules(fields, qr);
    render(file, data, fields, rules, qr);
  } catch (err) {
    els.dropzone.hidden = false;
    const msg = err && err.name === "AbortError"
      ? "الخدمة خدت وقت أطول من المتوقع. جرّب تاني بعد لحظات."
      : String((err && err.message) || err);
    showNotice(`مقدرناش نقرا الفاتورة: ${msg}`);
  } finally {
    clearTimeout(tick);
    clearTimeout(slow);
    els.working.hidden = true;
    els.sample.disabled = false;
    busy = false;
  }
}

/* ── التقرير ─────────────────────────────────────────── */
function render(file, data, fields, rules, qr) {
  const missing = rules.filter((r) => r.status === "missing");
  const unsure = rules.filter((r) => r.status === "unsure");
  const ok = rules.filter((r) => r.status === "ok");

  els.verdict.textContent = missing.length
    ? `الفاتورة ناقصها ${count(missing.length, "حاجة واحدة", "حاجتان", "حاجات", "حاجة")}`
    : unsure.length
      ? "مفيش حاجة ناقصة ظاهرة — وفيه حاجات محتاجة تأكيد"
      : "كل اللي الأداة بتقدر تفحصه سليم";

  const pills = [
    missing.length ? `<span class="pill pill-bad"><span class="pill-dot"></span>${missing.length} ناقص</span>` : "",
    unsure.length ? `<span class="pill pill-warn"><span class="pill-dot"></span>${unsure.length} محتاج تأكيد</span>` : "",
    ok.length ? `<span class="pill pill-ok"><span class="pill-dot"></span>${ok.length} سليم</span>` : "",
  ].join("");

  const row = (r) => `
    <div class="rule">
      <span class="rule-mark ${r.status === "ok" ? "ok" : r.status === "missing" ? "bad" : "unsure"}" aria-hidden="true">${
        r.status === "ok" ? "✓" : r.status === "missing" ? "!" : "?"
      }</span>
      <div class="rule-main">
        <div class="rule-name">${esc(r.name)}</div>
        ${r.detail ? `<div class="rule-detail">${escLtr(r.detail)}</div>` : ""}
        ${r.fix && r.status !== "ok" ? `<div class="rule-fix">${escLtr(r.fix)}</div>` : ""}
        ${r.src ? `<div class="rule-src">${escLtr(r.src)}</div>` : ""}
      </div>
    </div>`;

  const group = (title, list, note) =>
    list.length
      ? `<div class="group"><div class="group-head"><h3>${title}</h3><span class="count">${list.length}</span></div>
         ${note ? `<p class="group-note">${note}</p>` : ""}${list.map(row).join("")}</div>`
      : "";

  const qrNote = qr && qr.ok
    ? `الـQR اتقرأ وفيه ${Object.keys(qr.tags).length} حقول — اتقارن باللي مطبوع.`
    : "";

  els.report.innerHTML = `
    <header class="report-head">
      <div class="report-file">
        <span class="file-badge">PDF</span>
        <div>
          <div class="file-name" dir="auto">${esc(file.name)}</div>
          <div class="file-meta">
            ${data.pages === 1 ? "صفحة واحدة" : `${data.pages || 1} صفحات`} ·
            ${data.mode === "ocr" ? "قراءة بصرية" : "نص PDF"} ·
            ${esc(TYPE_LABEL[fields.type] || "نوع غير واضح")}
          </div>
        </div>
      </div>
      <div class="pills">${pills}</div>
    </header>

    <div class="report-body">
      ${group("ناقص", missing, "الحاجات دي لازم تتضاف قبل ما الفاتورة تطلع من النظام.")}
      ${group("محتاج تأكيد", unsure, "الأداة مش قادرة تحسمها من الـPDF — راجعها بعينك.")}
      ${group("سليم", ok, qrNote)}

      <div class="group">
        <div class="group-head"><h3>مش ممكن نتأكد منه من PDF</h3></div>
        <p class="group-note">دي حاجات إجبارية في الفاتورة الإلكترونية، بس مش بتظهر في النسخة المطبوعة.</p>
        <ul class="plain-list">
          ${IMPOSSIBLE.map((i) => `<li><strong>${esc(i.name)}</strong><span>${esc(i.why)}</span></li>`).join("")}
        </ul>
      </div>
    </div>

    <p class="disclaimer">
      التقرير ده بيوصف الحقول الظاهرة في نص الفاتورة. مش معناه إن الفاتورة مقبولة عند هيئة الزكاة والضريبة والجمارك،
      ومش بيغطي الختم التشفيري أو الإبلاغ على منصة فاتورة.
    </p>

    <div class="report-actions">
      <button class="btn btn-tint btn-sm" id="again">افحص فاتورة تانية</button>
      <button class="btn btn-quiet btn-sm" id="copy">انسخ التقرير</button>
    </div>
  `;

  els.section.hidden = false;
  $("#again")?.addEventListener("click", reset);
  $("#copy")?.addEventListener("click", () => copyReport(file, fields, rules));

  const cta = document.createElement("div");
  cta.className = "cta";
  cta.innerHTML = `
    <p><strong>الفاتورة ناقصة حاجة؟</strong> مكتبك ممكن يصلّحها في دقايق، أو نبني لك أداة تسحب بيانات الفواتير لشيت واحد بدل ما حد يكتبها بإيده.</p>
    ${CONTACTS.map((contact, index) => `<a class="btn ${index === 0 ? "btn-primary" : "btn-tint"} btn-sm" href="${esc(contact.href)}" target="_blank" rel="noopener">${esc(contact.label)}</a>`).join("")}
  `;
  if (!document.querySelector(".cta")) els.section.querySelector(".container").appendChild(cta);

  els.section.scrollIntoView({ behavior: "smooth", block: "start" });
}

function copyReport(file, fields, rules) {
  const lines = [
    `تقرير فاحص ZATCA — ${file.name}`,
    `نوع الفاتورة: ${TYPE_LABEL[fields.type] || "غير واضح"}`,
    "",
    ...rules.map((r) => `${r.status === "ok" ? "✓" : r.status === "missing" ? "✗ ناقص" : "? تأكيد"} — ${r.name}${r.detail ? ": " + r.detail : ""}`),
    "",
    "الأداة بتفحص الحقول الظاهرة بس، ومش إقرار من الهيئة.",
  ];
  navigator.clipboard?.writeText(lines.join("\n"));
  const btn = $("#copy");
  if (btn) {
    btn.textContent = "اتنسخ ✓";
    setTimeout(() => (btn.textContent = "انسخ التقرير"), 1800);
  }
}

function reset() {
  els.section.hidden = true;
  els.dropzone.hidden = false;
  els.file.value = "";
  els.notice.hidden = true;
  document.querySelector(".cta")?.remove();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

/* ── الأحداث ─────────────────────────────────────────── */
els.pick.addEventListener("click", (e) => {
  e.preventDefault();
  els.file.click();
});
els.file.addEventListener("change", () => handle(els.file.files[0]));
els.dropzone.addEventListener("click", (e) => {
  if (e.target.closest("button")) return;
  els.file.click();
});
els.dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    els.file.click();
  }
});
["dragenter", "dragover"].forEach((ev) =>
  els.dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    els.dropzone.classList.add("is-over");
  })
);
["dragleave", "drop"].forEach((ev) =>
  els.dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    els.dropzone.classList.remove("is-over");
  })
);
els.dropzone.addEventListener("drop", (e) => {
  const f = e.dataTransfer?.files?.[0];
  if (f) handle(f);
});

els.sample.addEventListener("click", async () => {
  if (busy) return;
  try {
    const res = await fetch("./samples/sample-invoice.pdf");
    if (!res.ok) throw new Error("مش لاقيين الفاتورة النموذجية");
    const blob = await res.blob();
    handle(new File([blob], "فاتورة-نموذجية.pdf", { type: "application/pdf" }));
  } catch (err) {
    showNotice(String(err.message || err));
  }
});
