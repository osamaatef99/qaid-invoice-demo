# فاحص فواتير ZATCA

صفحة واحدة (HTML/CSS/JS، بدون build) بتاخد فاتورة PDF وتطلع تقرير بالحقول الناقصة
مقابل متطلبات الهيئة. المتطلبات ومصادرها في `../docs/zatca-requirements.md`.

- الاستخراج: نفس خدمة قيد (`/api/extract` على Render)، والرد بقى فيه `lines` (نص الفاتورة)
  اللي القواعد بتشتغل عليه.
- فحص الـQR: في المتصفح (`pdf.js` لرسم الصفحة + `jsQR` لفك الرمز)، ثم فك TLV ومقارنته بالحقول.
- الصفحة ثابتة بالكامل: مفيش قاعدة بيانات ومفيش تخزين للفواتير.

## النشر

Cloudflare Pages، رفع مباشر من الفولدر ده (مش مربوط بـGit):

```
npx wrangler pages deploy zatca --project-name qaid-zatca
```

أو من لوحة Cloudflare: Workers & Pages → Create → Pages → Upload assets.

## إعدادات

`config.js`:

- `api`: عنوان خدمة الاستخراج (افتراضياً `https://qaid-demo.onrender.com`).
- `contact`: لينك التواصل اللي يظهر آخر التقرير. فاضي = الزر بيختفي.
