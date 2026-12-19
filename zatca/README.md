# فاحص فواتير ZATCA

صفحة واحدة (HTML/CSS/JS، بدون build) بتاخد فاتورة PDF وتطلع تقرير بالحقول الناقصة
مقابل متطلبات الهيئة. المتطلبات ومصادرها في `../docs/zatca-requirements.md`.

- الاستخراج: نفس خدمة قيد (`/api/extract` على Render)، والرد فيه `lines` (نص الفاتورة).
- فحص الـQR: في المتصفح (`pdf.js` + `jsQR`)، ثم فك TLV ومقارنته بالحقول.
- الصفحة ثابتة بالكامل: مفيش قاعدة بيانات ومفيش تخزين للفواتير.

## النشر

Cloudflare Pages، رفع مباشر (مش مربوط بـGit):
Workers & Pages → `qaid-zatca` → Create deployment → ارفع zip للفولدر ده → Save and deploy.

المشروع: https://qaid-zatca.pages.dev

## إعدادات

`config.js`: `api` (عنوان خدمة الاستخراج) و`contact` (لينك التواصل آخر التقرير؛ فاضي = الزر بيختفي).
