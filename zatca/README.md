# فاحص فواتير ZATCA

صفحة واحدة (HTML/CSS/JS، بدون build) بتاخد فاتورة PDF وتطلع تقرير بالحقول الناقصة
مقابل متطلبات الهيئة. المتطلبات ومصادرها في `../docs/zatca-requirements.md`.

- الاستخراج: نفس خدمة قيد (`/api/extract` على Render)، والرد بقى فيه `lines` (نص الفاتورة)
  اللي القواعد بتشتغل عليه.
- فحص الـQR: في المتصفح (`pdf.js` لرسم الصفحة + `jsQR` لفك الرمز)، ثم فك TLV ومقارنته بالحقول.
- الصفحة ثابتة بالكامل: مفيش قاعدة بيانات ومفيش تخزين للفواتير.

## النشر

Cloudflare Pages، رفع مباشر (مش مربوط بـGit):

1. Workers & Pages → `qaid-zatca` → Create deployment.
2. ارفع zip للفولدر ده، ثم Save and deploy.

المشروع الحالي: https://qaid-zatca.pages.dev

## إعدادات

`config.js`:

- `api`: عنوان خدمة الاستخراج (افتراضياً `https://qaid-demo.onrender.com`).
- `contact`: لينك التواصل اللي يظهر آخر التقرير. فاضي = الزر بيختفي.
