# خطوات النشر — بالترتيب، من غير أي حساب جديد

الهدف: الصفحة على Cloudflare Pages (تفتح فوراً) + الاستخراج على Render (مجاني).
الوقت المتوقع: ٢٥–٤٠ دقيقة، أغلبها انتظار بناء Render.

المطلوب قبل ما تبدأ: حساب GitHub `osamaatef99` (موجود)، وحساب Cloudflare (موجود).
Render هيتعمل بحساب GitHub نفسه — من غير كارت.

---

## ١. ريبو GitHub

1. افتح `https://github.com/new`.
2. **Repository name:** `qaid-invoice-demo`
3. **Description:** `Arabic RTL invoice-extraction demo page (pdfplumber + Tesseract)`
4. **Public** (مش Private — Pages بيقرأ من الريبو العام بسهولة أكبر).
5. متعلّمش على "Add a README" ولا ".gitignore" — الاتنين موجودين في الحزمة.
6. **Create repository**.

بعد كده، من جهازك جوه مجلد المشروع:

```
git init
git add .
git commit -m "قيد: صفحة استخراج الفواتير + محرك الاستخراج"
git branch -M main
git remote add origin https://github.com/osamaatef99/qaid-invoice-demo.git
git push -u origin main
```

لو مش مرتاح لـgit: من صفحة الريبو الفاضية اضغط **uploading an existing file**،
واسحب محتويات المجلد (مش المجلد نفسه)، واعمل Commit. نفس النتيجة.

---

## ٢. خدمة الاستخراج على Render

1. افتح `https://render.com` → **Get Started** → **GitHub** → **Authorize**.
   (لو طلب اختيار ريبوهات، اختار `qaid-invoice-demo` فقط.)
2. من الداشبورد: **New +** → **Web Service**.
3. اختار ريبو `qaid-invoice-demo` → **Connect**.
4. املأ الفورم:
   - **Name:** `qaid-demo` (ده اللي بيبني الرابط: `https://qaid-demo.onrender.com`)
   - **Region:** `Frankfurt (EU Central)` — الأقرب لمصر والسعودية.
   - **Branch:** `main`
   - **Runtime:** `Docker` (بيتعرّف عليه من الـDockerfile لوحده)
   - **Instance Type:** `Free` — 0.5 GB RAM · 0.1 CPU · $0/month
   - **Environment Variables:** سيبها فاضية دلوقتي (كلها اختيارية).
5. **Deploy Web Service**. البناء بياخد ٣–٦ دقايق (بينزّل tesseract والعربي).
6. لما يخلص، افتح `https://qaid-demo.onrender.com/health` — لازم ترجع `{"ok":true}`.
   أول طلب بعد خمول بياخد لحد دقيقة، ده طبيعي.

> **مهم:** متضيفش وسيلة دفع على Render. من غير كارت، أسوأ حاجة تحصل لو
> تعدّيت الحد المجاني إن الخدمة تتوقف للشهر — مش فاتورة.

---

## ٣. الصفحة على Cloudflare Pages

1. افتح `https://dash.cloudflare.com` → **Workers & Pages** → **Create application**.
2. تبويب **Pages** → **Connect to Git**.
3. **GitHub** → Authorize → اختار `qaid-invoice-demo` → **Begin setup**.
4. املأ:
   - **Project name:** `qaid` (الرابط: `https://qaid.pages.dev`)
   - **Production branch:** `main`
   - **Framework preset:** `None`
   - **Build command:** سيبها فاضية
   - **Build output directory:** `web`
5. **Save and Deploy**. البناء بياخد أقل من دقيقة (ملفات ثابتة).

---

## ٤. وصّل الصفحة بالخدمة (خطوة واحدة)

الصفحة لسه بتكلّم نفس السيرفر، فلازم تعرّفها عنوان Render:

1. من GitHub، افتح `web/config.js` → **Edit** (القلم).
2. غيّر السطر الأخير لـ:
   ```js
   window.QAID_API = "https://qaid-demo.onrender.com";
   ```
3. **Commit changes** — Pages هيعيد النشر لوحده في ثواني.

(اختياري، وبعد ما تتأكد إن كل حاجة شغالة): ارجع لـRender → خدمتك →
**Environment** → أضف `ALLOW_ORIGIN` = `https://qaid.pages.dev` → **Save**.
ده يقفل الـCORS على صفحتك بس.

---

## ٥. التحقق قبل ما تبعت اللينك

- [ ] `https://qaid-demo.onrender.com/health` → `{"ok":true}`
- [ ] `https://qaid.pages.dev` بتفتح والصفحة كاملة (الخط العربي ظاهر، مفيش مربعات)
- [ ] ارفع `samples/invoice.pdf` → الجدول ظهر، وحقل الضريبة معلَّم «مراجعة بشرية»
- [ ] «تنزيل CSV» بينزّل ملف بيفتح في إكسل بعربي سليم
- [ ] ارفع صورة JPG → رسالة «الملف لازم يكون PDF»
- [ ] افتح اللينك من الموبايل — الصفحة بتترتب في عمود واحد

أول رفع بعد خمول هياخد لحد دقيقة (Render بينيم الخدمة بعد ١٥ دقيقة سكوت).
الصفحة بتكتب «السيرفر يستيقظ… لحظات» بعد ٤ ثواني، فالزائر مش هيحس إنها واقفة.

---

## ٦. لو احتجت ترجّع نسخة قديمة

- **Render:** الخدمة → **Events** → النسخة اللي قبلها → **Rollback**.
- **Pages:** المشروع → **Deployments** → النسخة القديمة → **Rollback**.

---

## الترقية لما تحتاج سرعة

`Render Starter` بـ٧ دولار/شهر: 0.5 CPU و512MB وبدون نوم.
التغيير: الخدمة → **Settings** → **Instance Type** → `Starter` → **Save**.
ده بيحتاج كارت، وبيتوقف على موافقة صريحة.

---

## اللي مش في الحزمة (بمعرفة)

- مفيش دومين مخصص. `pages.dev` و`onrender.com` بيفوا بالغرض للديمو.
- مفيش تخزين للفواتير — الملف بيتحذف بعد الاستخراج (وده مقصود).
- مفيش تسجيل دخول ولا حدود استخدام. أي حد عنده اللينك يقدر يرفع.
  لو اللينك اتوزّع على أكتر من مكتب، رجّع `ALLOW_ORIGIN` لرابط صفحتك
  وخلّي بالك من استهلاك الـ750 ساعة.
