# 📱 Sunrise Housing Employee Portal - Mobile PWA Setup

## ✅ ما تم إنجازه

تم تحسين البوابة الخاصة بالموظفين لتكون **تطبيق ويب تقدمي (PWA)** متوافق بالكامل مع الهواتف الذكية:

### 🎨 المميزات المضافة:

#### 1. **PWA الكامل (Progressive Web App)**

- ✅ Service Worker مع caching ذكي
- ✅ Manifest.json محسّن مع shortcuts
- ✅ أيقونات SVG متجاوبة
- ✅ Offline support مع صفحة offline جميلة

#### 2. **Mobile-First Design**

- ✅ تصميم موجه للهواتف أولاً
- ✅ Bottom navigation للهواتف
- ✅ Safe area insets لـ iPhone notch
- ✅ Dynamic viewport height (100dvh)

#### 3. **Performance Optimizations**

- ✅ Font optimization مع display: swap
- ✅ Image caching strategy
- ✅ API response caching
- ✅ Code splitting و minification

#### 4. **Gesture Support**

- ✅ Swipe detection hooks
- ✅ Haptic feedback support
- ✅ Orientation detection
- ✅ Device type detection

#### 5. **تجربة المستخدم المحسّنة**

- ✅ Tap highlight disabled
- ✅ Touch-friendly buttons (48px+)
- ✅ Glass morphism effects
- ✅ Smooth transitions

---

## 🚀 كيفية الاستخدام

### البناء والتشغيل

```bash
# تثبيت الاعتماديات
cd artifacts/employee-portal
npm install

# تشغيل في وضع التطوير
npm run dev

# بناء للإنتاج
npm run build

# معاينة البناء
npm run preview
```

### الوصول من الهاتف

1. **في المتصفح:**
   - اذهب إلى `http://[your-server]:10000`
   - يجب أن تشغل التطبيق على نفس الشبكة

2. **تثبيت التطبيق:**
   - **iOS (Safari):**
     - اضغط Share → Add to Home Screen
   - **Android (Chrome):**
     - اضغط Menu → Install App
     - أو انتظر البانر التثبيت التلقائي

3. **الاستخدام كتطبيق:**
   - سيعمل بدون شريط العناوين
   - يحفظ البيانات محلياً
   - يعمل بدون انترنت (مع fallback page)

---

## 📋 الملفات الجديدة/المعدلة

### ملفات جديدة:

```
public/
  ├── manifest.json          # Web app manifest
  ├── offline.html           # صفحة بدون انترنت
  └── icons/
      ├── icon-192.svg       # أيقونة 192x192
      ├── icon-512.svg       # أيقونة 512x512
      └── icon-512-maskable.svg  # للأيقونات القابلة للقناع

src/
  └── hooks/
      └── useMobileGestures.tsx  # Hooks للـ mobile gestures
```

### ملفات معدلة:

```
index.html                   # Meta tags محسّنة
src/index.css               # Mobile optimizations
vite.config.ts              # PWA plugin config محسّن
```

---

## 🎯 ميزات يمكن إضافتها لاحقاً

### 1. **تحسينات PWA إضافية**

- [ ] Background sync للطلبات المعلقة
- [x] Push notifications (see below)
- [ ] Periodic background sync
- [ ] App update notifications

### 2. **Gesture Enhancement**

- [ ] Pull-to-refresh
- [ ] Swipe between tabs
- [ ] Double-tap to zoom
- [ ] Long-press context menus

### 3. **Performance**

- [ ] Image optimization (webp)
- [ ] Service worker streaming
- [ ] Bundle analysis
- [ ] Critical CSS inlining

### 4. **Native Features**

- [ ] Camera access
- [ ] Geolocation
- [ ] File system API
- [ ] Bluetooth (إن أمكن)

---

## 🔧 التكوينات المتاحة

### تغيير اللون الأساسي:

قم بتعديل في `vite.config.ts`:

```typescript
theme_color: "#your-color";
background_color: "#your-color";
```

### تغيير Caching Strategy:

في `vite.config.ts` قسم `workbox`:

```typescript
runtimeCaching: [
  // أضف استراتيجيات caching مخصصة
];
```

### تحسين Safe Area:

تم تضمين `.pb-safe`, `.pt-safe`, `.ps-safe`, `.pe-safe` في التايلويند

---

## ✨ نصائح للـ Mobile

### للاختبار على الهاتف الفعلي:

1. استخدم نفس الشبكة المحلية
2. تأكد من أن البروتوكول HTTPS (إن أمكن)
3. استخدم DevTools في المتصفح

### للأداء الأفضل:

- استخدم شبكة سريعة (4G+)
- نظّف cache المتصفح دورياً
- اختبر في وضع بدون انترنت

### لتصحيح الأخطاء:

```javascript
// في console
navigator.serviceWorker
  .getRegistrations()
  .then((regs) => regs.forEach((r) => r.unregister()));

// ثم أعد تحميل الصفحة
```

---

## 📞 الدعم والمساعدة

- **Service Worker issues:** تحقق من Application tab في DevTools
- **Manifest errors:** استخدم Manifest validator online
- **Offline page:** موجود في `public/offline.html`
- **Icons issues:** تأكد من وجود ملفات SVG في `public/icons/`

---

**آخر تحديث:** مايو 2026
**الإصدار:** 1.0.0

## Push notifications

A resident gets a notification on their phone only on devices where they
turned it on: in the web portal from Settings or Notifications ("Enable"),
in the Android app by allowing notifications when asked. Each notification
goes only to that resident's own devices.

What sends one:

| Event                                             | Who gets it            |
| ------------------------------------------------- | ---------------------- |
| Checked in to a room                              | that resident          |
| Moved to another room or bed                      | that resident          |
| Checked out                                       | that resident          |
| Maintenance request resolved or closed            | the resident who asked |
| Announcement from the admin                       | its target residents   |
| New chat message                                  | the recipients         |
| Maintenance ticket assigned (staff / technicians) | the assignee           |

Logging out removes this device's subscription first, so the next person
on a shared phone or browser does not get the previous resident's alerts.

Settings:

- Web push works without setup: the API generates a VAPID key pair on first
  use and keeps it in `public.app_config`. To use your own pair, set
  `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_EMAIL` (a `mailto:`
  address) on the API service. Changing the pair later makes residents turn
  notifications on again.
- The Android app needs `FIREBASE_SERVICE_ACCOUNT_JSON` on the API service
  and `android/app/google-services.json` in the app build.
