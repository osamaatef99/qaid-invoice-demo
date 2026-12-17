const $ = (sel, root = document) => root.querySelector(sel);

/* Same origin by default. When the page sits on Cloudflare Pages and the
   extractor runs elsewhere, set window.QAID_API in /config.js. */
const API = (window.QAID_API || "").replace(/\/$/, "");

const els = {
  dropzone: $("#dropzone"),
  file: $("#file"),
  pick: $("#pick"),
  working: $("#working"),
  workingText: $("#working-text"),
  notice: $("#notice"),
  card: $("#result-card"),
  eyebrow: $("#result-eyebrow"),
  title: $("#result-title"),
  sub: $("#result-sub"),
};

let current = null;

/* ── helpers ─────────────────────────────────────────── */
function count(n, one, two, few, many) {
  if (n === 0) return `لا ${many}`;
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${n} ${few}`;
  return `${n} ${many}`;
}

const qty = (v) => (v == null ? "—" : String(v).replace(/\.00$/, ""));

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function modeLabel(mode) {
  return mode === "ocr" ? "قراءة بصرية OCR" : "نص PDF";
}

/* ── render ──────────────────────────────────────────── */
function render(data) {
  current = data;
  const flaggedFields = data.fields.filter((f) => f.flag);
  const flaggedItems = (data.items || []).filter((i) => i.flag);
  const failedChecks = (data.checks || []).filter((c) => !c.ok);
  const totalFlags = flaggedFields.length + flaggedItems.length;

  const flagPill = totalFlags
    ? `<span class="pill pill-flag"><span class="pill-dot"></span>${count(totalFlags, "صف واحد يحتاج مراجعة", "صفان يحتاجان مراجعة", "صفوف تحتاج مراجعة", "صفاً تحتاج مراجعة")}</span>`
    : `<span class="pill pill-ok"><span class="pill-dot"></span>كل الحقول مطابقة</span>`;

  const pairs = [];
  for (let i = 0; i < data.fields.length; i += 2) pairs.push([data.fields[i], data.fields[i + 1]]);

  const fieldRows = pairs
    .map(([a, b]) => {
      const cell = (f) =>
        f
          ? `<td class="label${f.flag ? " cell-flag" : ""}">${esc(f.label)}</td>
             <td class="value${f.flag ? " cell-flag" : ""}">
               <span dir="ltr">${esc(f.value ?? "—")}</span>
               ${f.flag ? `<span class="pill pill-flag">مراجعة بشرية</span>` : ""}
               ${f.flag && f.note ? `<span class="field-note">${esc(f.note)}</span>` : ""}
             </td>`
          : `<td class="label"></td><td class="value"></td>`;
      return `<tr>${cell(a)}${cell(b)}</tr>`;
    })
    .join("");

  const itemRows = (data.items || [])
    .map(
      (i) => `
      <tr class="${i.flag ? "is-flagged" : ""}">
        <td class="item-desc" data-label="الوصف">${esc(i.desc)}</td>
        <td class="num" dir="ltr" data-label="الكمية">${esc(qty(i.qty))}</td>
        <td class="num" dir="ltr" data-label="سعر الوحدة">${esc(i.unit ?? "—")}</td>
        <td class="num value" data-label="الإجمالي">
          <span dir="ltr">${esc(i.total ?? "—")}</span>
          ${i.flag ? `<span class="pill pill-flag">مراجعة بشرية</span>` : ""}
          ${i.flag && i.note ? `<span class="field-note">${esc(i.note)}</span>` : ""}
        </td>
      </tr>`
    )
    .join("");

  const checks = (data.checks || [])
    .map(
      (c) => `
      <li class="${c.ok ? "" : "bad"}">
        <span class="check-dot"></span>
        <span>${esc(c.label)}${c.detail ? ` <span class="check-detail">— ${esc(c.detail)}</span>` : ""}</span>
      </li>`
    )
    .join("");

  els.card.innerHTML = `
    <header class="result-head">
      <div class="result-file">
        <span class="file-badge">PDF</span>
        <div>
          <div class="file-name">${esc(data.file)}</div>
          <div class="file-meta">
            ${data.pages === 1 ? "صفحة واحدة" : `${data.pages} صفحات`} · ${modeLabel(data.mode)} ·
            ${data.fields_ok} من ${data.fields_total} حقلاً
          </div>
        </div>
      </div>
      <div class="result-actions">
        ${flagPill}
        <button class="btn btn-tint btn-sm" id="csv">تنزيل CSV</button>
        <button class="btn btn-quiet btn-sm" id="again">فاتورة أخرى</button>
      </div>
    </header>

    <div class="table-wrap">
      <table class="data-table fields">
        <caption>بيانات الفاتورة</caption>
        <tbody>${fieldRows}</tbody>
      </table>
    </div>

    ${
      itemRows
        ? `<div class="table-wrap">
            <table class="data-table">
              <caption>البنود</caption>
              <thead><tr><th>الوصف</th><th>الكمية</th><th>سعر الوحدة</th><th>الإجمالي</th></tr></thead>
              <tbody>${itemRows}</tbody>
            </table>
          </div>`
        : ""
    }

    ${checks ? `<ul class="checks">${checks}</ul>` : ""}
  `;

  $("#csv")?.addEventListener("click", downloadCsv);
  $("#again")?.addEventListener("click", reset);
}

function setResultMode(mode) {
  if (mode === "live") {
    els.eyebrow.textContent = "نتيجتك";
    els.title.textContent = "تم استخراج الفاتورة";
    els.sub.textContent =
      "هذا ناتج محرك الاستخراج على ملفك. الصفوف المعلَّمة تحتاج مراجعة بشرية قبل التسليم.";
  }
}

/* ── csv ─────────────────────────────────────────────── */
function downloadCsv() {
  if (!current) return;
  const rows = [["الحقل", "القيمة", "الحالة"]];
  current.fields.forEach((f) => rows.push([f.label, f.value ?? "", f.flag ? "مراجعة بشرية" : ""]));
  rows.push([]);
  rows.push(["الوصف", "الكمية", "سعر الوحدة", "الإجمالي", "الحالة"]);
  (current.items || []).forEach((i) =>
    rows.push([i.desc, i.qty ?? "", i.unit ?? "", i.total ?? "", i.flag ? "مراجعة بشرية" : ""])
  );
  const csv = "\ufeff" + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `qaid-${(current.file || "invoice").replace(/\.pdf$/i, "")}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/* ── upload ──────────────────────────────────────────── */
async function upload(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
    showNotice("الملف لازم يكون PDF. صور الموبايل غير مدعومة في هذه النسخة.");
    return;
  }
  if (file.size > 10 * 1024 * 1024) {
    showNotice("الملف أكبر من ١٠ ميجابايت. جرّب ملفاً أصغر.");
    return;
  }

  hideNotice();
  els.dropzone.hidden = true;
  els.working.hidden = false;

  const t0 = performance.now();
  const setPhase = () => {
    const ms = performance.now() - t0;
    const phase = warm.ready ? "بنقرا الفاتورة" : "بنجهّز السيرفر";
    const shown = ms < 10000 ? (ms / 1000).toFixed(1) : String(Math.floor(ms / 1000));
    els.workingText.textContent = `${phase}… ${shown} ث`;
  };
  setPhase();
  const tick = setInterval(setPhase, 500);

  try {
    const res = await fetch(`${API}/api/extract`, { method: "POST", body: file });
    clearInterval(tick);
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    if (data && data.error) throw new Error(data.error);
    els.working.hidden = true;
    els.dropzone.hidden = false;
    setResultMode("live");
    render(data);
    $("#result").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    clearInterval(tick);
    els.working.hidden = true;
    els.dropzone.hidden = false;
    const msg = err && err.message && /[\u0600-\u06FF]/.test(err.message)
      ? err.message
      : "تعذّر استخراج البيانات من هذا الملف. تأكد أنه PDF فيه نص، وجرّب مرة أخرى.";
    showNotice(msg);
    console.error(err);
  }
}

function showNotice(msg) {
  els.notice.textContent = msg;
  els.notice.hidden = false;
}
function hideNotice() {
  els.notice.hidden = true;
}

function reset() {
  els.file.value = "";
  els.eyebrow.textContent = "مثال";
  els.title.textContent = "هكذا يظهر الناتج";
  els.sub.textContent =
    "فاتورة ضريبية سعودية فيها خطأ في حساب الضريبة. الأداة قرأت الحقول التسعة، وعلّمت حقل الضريبة لأنه لا يساوي 15% من الصافي.";
  loadExample();
prewarm();
  $("#upload").scrollIntoView({ behavior: "smooth", block: "center" });
}

/* ── wiring ──────────────────────────────────────────── */
els.pick.addEventListener("click", (e) => {
  e.stopPropagation();
  els.file.click();
});
els.dropzone.addEventListener("click", () => els.file.click());
els.dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    els.file.click();
  }
});
els.file.addEventListener("change", (e) => upload(e.target.files[0]));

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
  if (f) upload(f);
});

const warm = { ready: false };
function prewarm() {
  if (!API) { warm.ready = true; return; }
  fetch(`${API}/health`, { cache: "no-store", mode: "cors" })
    .then((r) => { warm.ready = r.ok; })
    .catch(() => { warm.ready = false; });
}

async function loadExample() {
  try {
    const res = await fetch("/assets/example.json");
    render(await res.json());
  } catch (err) {
    console.error(err);
  }
}

loadExample();
prewarm();
