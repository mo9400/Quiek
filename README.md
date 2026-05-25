# Qwick — Wait Smart, Not Long

نظام ذكي لإدارة الطوابير بدون أجهزة، بدون طابعة أرقام، وبدون تطبيق موبايل.

---

## المميزات

- **صفحة الزبون** — مسح QR، إدخال الاسم، متابعة الدور لحظياً
- **لوحة التحكم** — إدارة الطابور، Next/Skip/Recall، إحصائيات، QR Code
- **الشاشة العامة** — عرض رقم الدور الحالي والأرقام القادمة
- **Real-time** — تحديث فوري عبر Supabase WebSockets
- **ثنائي اللغة** — عربي (RTL) + English (LTR)

---

## هيكل المشروع

```
Qwick/
├── index.html          # صفحة الهبوط (الرئيسية)
├── join.html           # صفحة الزبون (الانضمام للطابور)
├── admin.html          # لوحة التحكم
├── display.html        # الشاشة العامة
├── css/styles.css      # التصميم
├── js/
│   ├── config.js           # الإعدادات الافتراضية
│   ├── config.local.js     # مفاتيح Supabase (أنشئه من المثال)
│   ├── supabase-client.js  # عميل Supabase
│   ├── i18n.js             # الترجمة
│   ├── ui.js               # Modal, debounce, connection status
│   ├── utils.js            # QR, toast, sound, clipboard
│   ├── auth.js               # تسجيل الدخول (Supabase Auth)
│   ├── customer.js         # منطق صفحة الزبون
│   ├── admin.js            # منطق لوحة التحكم
│   └── display.js          # منطق الشاشة العامة
├── assets/
│   ├── logo.svg
│   └── favicon.svg
├── supabase/schema.sql     # قاعدة البيانات + RLS + RPC
├── supabase/migration-auth.sql  # ترقية قاعدة موجودة (PIN → حسابات)
├── .env.example
└── README.md
```

---

## خطوات التشغيل

### 1. إنشاء مشروع Supabase

1. اذهب إلى [supabase.com](https://supabase.com) وأنشئ مشروعاً جديداً
2. من **SQL Editor**، نفّذ محتوى ملف `supabase/schema.sql` بالكامل
3. من **Authentication → Providers**، فعّل **Email** (البريد وكلمة المرور)
4. من **Settings → API**، انسخ:
   - `Project URL`
   - `anon public` key

> **قاعدة موجودة مسبقاً:** نفّذ `supabase/migration-auth.sql` ثم `supabase/migration-daily-reset.sql` (إعادة ترقيم الأدوار من 1 كل يوم) بدلاً من إعادة تشغيل schema كاملاً.

### 2. إعداد المفاتيح

```bash
cp js/config.local.example.js js/config.local.js
```

عدّل `js/config.local.js` وأضف مفاتيح Supabase:

```javascript
window.QWICK_CONFIG = {
  SUPABASE_URL: 'https://xxxxx.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbG...',
  PUSH_VAPID_PUBLIC_KEY: 'BEl...your_public_vapid_key',
};
```

أضف السطر التالي في كل ملف HTML **قبل** `config.js`:

```html
<script src="js/config.local.js"></script>
```

> أو عدّل `window.QWICK_CONFIG` مباشرة داخل كل HTML.

### 3. تشغيل محلي

```bash
# Python
python -m http.server 8080

# أو Node.js
npx serve .
```

افتح: `http://localhost:8080/` (الصفحة الرئيسية)

### 3.1 إعداد Push Notifications (اختياري لكن موصى به)

1. افتح `supabase/migration-push.sql` وانسخ محتواه ثم نفّذه في **Supabase SQL Editor**.

2. أنشئ مفاتيح VAPID (مرة واحدة):

```bash
npx web-push generate-vapid-keys
```

3. ضع المفتاح العام في `js/config.local.js`:

```javascript
PUSH_VAPID_PUBLIC_KEY: 'BEl...'
```

4. أضف أسرار Edge Function في Supabase:

- `PUSH_VAPID_PUBLIC_KEY`
- `PUSH_VAPID_PRIVATE_KEY`
- `PUSH_VAPID_SUBJECT` (مثال: `mailto:you@example.com`)

5. انشر الدالة:

```bash
supabase functions deploy send-push
```

### 4. إنشاء حساب موظف وطابور

1. من الرئيسية اضغط **دخول كموظف** أو افتح `admin.html`
2. أنشئ حساباً (بريد + كلمة مرور) أو سجّل الدخول
3. أنشئ طابوراً جديداً من لوحة **طوابيري**
4. حمّل QR Code أو انسخ الرابط للزبائن (`join.html?q=SLUG`)

---

## الروابط

| الصفحة | الرابط |
|--------|--------|
| **الرئيسية** | `https://موقعك.com/` |
| الزبون | `https://موقعك.com/join.html?q=SLUG` |
| لوحة التحكم | `https://موقعك.com/admin.html` |
| الشاشة العامة | `https://موقعك.com/display.html?q=SLUG` |

---

## الأمان

- **لوحة التحكم** محمية بحساب Supabase (بريد + كلمة مرور)
- كل طابور مرتبط بـ `owner_id` — لا يمكن لغير المالك إدارته
- جميع عمليات المدير تمر عبر RPC functions مع التحقق من الجلسة
- RLS مفعّل على جميع الجداول
- الزبون يقرأ فقط، لا يعدّل

---

## النشر

### Netlify / Vercel / GitHub Pages

1. ارفع الملفات كموقع Static
2. تأكد من إعداد `config.local.js` أو متغيرات البيئة
3. لا تشارك `service_role` key أبداً في Frontend

### Supabase Realtime

تأكد من تفعيل Realtime للجداول `queues` و `customers` من:
**Database → Replication**

---

## الهوية البصرية

| العنصر | القيمة |
|--------|--------|
| Primary | `#00BFA5` |
| Accent | `#FF6B6B` |
| Dark | `#263238` |
| Font (AR) | Cairo |
| Font (EN) | Inter |

---

## الترخيص

MIT — استخدمه بحرية في مشاريعك.

**Qwick — Wait Smart, Not Long**
