# HR Link bridge / برنامج ربط موظفي الـ HR

Reads employees from the HR web system for Housing's **Settings > HR
Employees** page. It runs on a computer in the hotel that can open HR: the HR
password stays on that computer, and only the fields Housing needs leave it,
over `https`. It is separate from HR Sync (`interfaces/hr-sync`) and changes
nothing in it.

It only reads. Nothing is saved in Housing until someone reviews the employees
and presses save.

## التشغيل

1. على جهاز جوه شبكة الفندق بيفتح موقع الـ HR، نزّل Node.js 20 أو أحدث.
2. انسخ الفولدر ده على الجهاز، وانسخ `config.example.json` باسم
   `hr-link-bridge.config.json`.
3. من الهاوسنج افتح **الإعدادات > موظفين الـ HR** ودوس **إنشاء مفتاح**، وحط
   المفتاح في `housing.key`.
4. حط عنوان سيستم الـ HR في `hr.url`، وحط في `hr.username` و`hr.password` حساب HR للقراءة بس، ومخصص للربط.
5. جرّب برقم موظف موجود (مفيش حاجة بتتبعت للهاوسنج):

   ```bash
   node hr-link-bridge.cjs --test 1234
   ```

6. شغّله وسيبه شغال:

   ```bash
   node hr-link-bridge.cjs
   ```

To start it with Windows, add a Task Scheduler task that runs the same command
"At startup". Let only the administrators of that computer read the folder: the
config file holds the HR password.

## If something fails

| Message                                             | What to do                                                                                                 |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `cannot open ...`                                   | This computer does not reach HR. Open the site in its browser first.                                       |
| `HR refused this account`                           | Correct the username or password, then start the program again. It sends a wrong password once only.       |
| `did not find a sign-in form this program can read` | The HR sign-in page works in a way this program does not know. `findLoginForm` is the place to change.     |
| `signed in, but the employees page did not open`    | The account may not have the Employees page, or HR asks for something else at sign-in (see `loginFields`). |
| `HR says ... employees but sent ...`                | The list changed while it was read. Try again.                                                             |
| `Housing refused the key`                           | A newer key was made in Housing. Put it in the config file.                                                |

`hr.loginFields` (optional) fills other boxes of the HR sign-in form, such as a
hotel list: `"loginFields": { "LocationCode": "WH" }`.

This reads the pages staff use, not an official API, so an HR update can break
it. If the vendor offers an official read-only API, prefer it.
