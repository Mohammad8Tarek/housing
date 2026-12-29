# HR Link bridge / برنامج ربط موظفي الـ HR

Reads employees from the HR web system for Housing's **Settings > HR
Employees** page. It runs on a computer in the hotel that can open HR: the HR
password stays on that computer, and only the fields Housing needs leave it,
over `https`. It is separate from HR Sync (`interfaces/hr-sync`) and changes
nothing in it.

It only reads. Nothing is saved in Housing until someone reviews the employees
and presses save.

## التشغيل

1. على جهاز في الفندق بيفتح موقع الـ HR، نزّل Node.js 20 أو أحدث.
2. انسخ الفولدر ده على الجهاز، وانسخ `config.example.json` باسم
   `hr-link-bridge.config.json`.
3. من الهاوسنج افتح **الإعدادات > موظفين الـ HR** ودوس **إنشاء مفتاح**، وحط
   المفتاح في `housing.key`.
4. حط عنوان سيستم الـ HR في `hr.url`، وحط في `hr.username` و`hr.password` حساب HR للقراءة بس، ومخصص للربط.
5. لو صفحة دخول الـ HR بتطلب **الفرع**، اكتب اسمه في `hr.branch` زي ما هو في
   القايمة. لو سبته فاضي، التجربة اللي تحت هتطبعلك الفروع المتاحة من غير ما تبعت
   الباسورد. لو الفرع بيحدد موظفين أنهي فندق، يبقى كل فندق في الهاوسنج ليه نسخة
   من البرنامج بمفتاحه وفرعه.
6. جرّب برقم موظف موجود (مفيش حاجة بتتبعت للهاوسنج):

   ```bash
   node hr-link-bridge.cjs --test 1234
   ```

7. شغّله وسيبه شغال:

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
| `HR asks for a branch`, `HR has no branch called`   | Put one of the names or codes it prints in `hr.branch`. The password was not sent.                         |
| `does not carry its list of branches`               | The list is filled by a script. Put the branch code in `hr.loginFields` under the box name it prints.      |
| `did not find a sign-in form this program can read` | The HR sign-in page works in a way this program does not know. `findLoginForm` is the place to change.     |
| `signed in, but the employees page did not open`    | The account may not have the Employees page, or HR asks for something else at sign-in (see `loginFields`). |
| `HR says ... employees but sent ...`                | The list changed while it was read. Try again.                                                             |
| `Housing refused the key`                           | A newer key was made in Housing. Put it in the config file.                                                |

`hr.loginFields` (optional) fills other boxes of the HR sign-in form, by
the box's own name: `"loginFields": { "BranchCode": "1" }`.

This reads the pages staff use, not an official API, so an HR update can break
it. If the vendor offers an official read-only API, prefer it.
