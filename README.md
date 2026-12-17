
# قيد — صفحة استخراج الفواتير

صفحة عربية RTL: الزائر يرفع فاتورة PDF، الحقول المستخرجة تظهر في جدول، وكل صف
يحتاج مراجعة بشرية معلَّم بوضوح. تحتها محرك استخراج بايثون + خادم صغير.

## تشغيل محلي

```
python3 -m venv .venv && source .venv/bin/activate    # ويندوز: .venv\Scripts\activate
pip install -r requirements.txt
python server.py
```

افتح `http://127.0.0.1:8000`. جرّب `samples/invoice.pdf`.

OCR (الفواتير الممسوحة) محتاج tesseract على الجهاز:

```
# Debian/Ubuntu
sudo apt-get install tesseract-ocr tesseract-ocr-ara
# macOS
brew install tesseract tesseract-lang
```

## إزاي بيشتغل

1. **مسار النص:** `pdfplumber` بيقرأ الحروف بمواضعها؛ بنعيد ترتيبها من اليمين
   لليسار فالعربي يطلع منطقي (مش مقلوب ولا بأشكال العرض).
2. **مسار OCR:** لو الصفحة فيها نص أقل من ٨٠ حرف، بنحوّلها صورة 300dpi بـPyMuPDF
   ونشغّل `tesseract -l ara+eng`.
3. **الاستخراج:** تعبيرات نمطية للحقول (رقم الفاتورة، التاريخ، الرقم الضريبي،
   المورد، العملة، الإجمالي قبل الضريبة، الخصم، الضريبة، الإجمالي) + البنود من السطور.
4. **الفحوص:** الضريبة = 15% من الصافي، الإجمالي = الصافي + الضريبة، مجموع البنود =
   الإجمالي قبل الضريبة. أي فحص فاشل أو حقل ناقص بيتعلّم «مراجعة بشرية».

## الملفات

```
web/            الصفحة (HTML/CSS/JS + خطوط IBM Plex Sans Arabic + example.json)
extractor.py    محرك الاستخراج
server.py       خادم ثابت + POST /api/extract (stdlib، من غير فريموورك)
samples/        الفاتورة النموذجية (فيها خطأ مقصود في الضريبة)
docs/DEPLOY.md  خطوات النشر بنقرة بنقرة
Dockerfile      للنشر على Render أو أي مستضيف حاويات
```

`web/assets/example.json` هو ناتج حقيقي للمحرك على `samples/invoice.pdf`:

```
python3 extractor.py samples/invoice.pdf > web/assets/example.json
```

## واجهة الـAPI

```
POST /api/extract      جسم الطلب: ملف PDF خام (Content-Type: application/pdf)
GET  /health           {"ok":true}
```

الرد JSON: `fields[]` (key, label, value, note, flag)، `items[]`، `checks[]`،
`mode` (text|ocr)، `flagged`، `fields_ok`، `fields_total`.

## متغيرات البيئة

| المتغير | الافتراضي | الاستخدام |
|---|---|---|
| `PORT` | `8000` | Render بيحدّده تلقائياً |
| `MAX_MB` | `10` | أقصى حجم ملف |
| `ALLOW_ORIGIN` | `*` | الأصل المسموح (CORS) |

## حدود معروفة

- PDF نصي: دقيق وسريع (٠.٢ ثانية للفاتورة).
- ممسوح: OCR عربي بيشتغل بس أضعف — أرقام وعناوين بتتلخبط، وبيتعلّم للمراجعة.
- صور موبايل: مش مدعومة (زي ما الصفحة بتقول).
- فاتورة فيها خصم أو ختم فوق الأرقام: محتاجة عين بشر.
