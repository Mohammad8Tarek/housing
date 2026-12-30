# HR Link bridge / برنامج ربط موظفي الـ HR

Reads employees from the HR web system for Housing's **Settings > HR
Employees** page. It runs on a computer in the hotel that can open HR, because
the Housing server cannot. It is separate from HR Sync (`interfaces/hr-sync`)
and changes nothing in it. The browser add-on (`interfaces/hr-link-addon`) does
the same with no program running; this one suits a computer nobody sits at.

The HR account is saved in Housing (its password encrypted) and handed over
`https`, for one request at a time, to the program that holds that hotel's key.
The program writes it nowhere. It only reads from HR, and sends back only the
fields Housing uses. Nothing is saved as a profile until someone reviews the
employees and presses save.

## التشغيل

1. من الهاوسنج افتح **الإعدادات > موظفين الـ HR**، وضيف مصدر: العنوان واليوزر
   والباسورد والفرع. استخدم حساب HR للقراءة بس.
2. من نفس الصفحة نزّل **البرنامج**، ودوس **إنشاء مفتاح** ونزّل ملف الإعدادات.
3. على جهاز في الفندق بيفتح موقع الـ HR، نزّل Node.js 20 أو أحدث، وحط
   الملفين في فولدر واحد.
4. شغّله وسيبه شغال:

   ```bash
   node hr-link-bridge.cjs
   ```

5. ارجع للمصدر في الهاوسنج ودوس **اختبار الاتصال والفرع**. لو الفرع فاضي أو
   غلط هتظهرلك الفروع المتاحة تختار منها، والباسورد مش بيتبعت.

One computer can serve several hotels: put each hotel's settings file next to
the program (`hr-link-bridge.config.3.json`, ...).

To start it with Windows, add a Task Scheduler task that runs the same command
"At startup". Let only the administrators of that computer read the folder:
the key in the settings file is enough to receive the HR account.

## Trying HR without Housing

Add an `hr` part to the settings file, then run `--test` with an employee
number. It shows which fields were read, not what is in them, and sends nothing
to Housing. Remove the part afterwards.

```json
{ "hr": { "url": "", "branch": "", "username": "", "password": "" } }
```

```bash
node hr-link-bridge.cjs --test 1234
```

After that it lists the names of everything HR has about the employee, with no
values, for choosing what else to bring.

## If something fails

| Message                                        | What to do                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `cannot open ...`                              | This computer does not reach HR. Open the site in its browser first.                                                                       |
| `HR asks for a branch`, `HR has no branch ...` | Use one of the names or numbers it lists. The password was not sent.                                                                       |
| `does not carry its list of branches`          | Use the branch's number instead of its name.                                                                                               |
| `HR refused this account`                      | Correct the source and test it. A refused password is not sent again until then.                                                           |
| `the sign-in page is not the one ...`          | HR changed its sign-in page: see `signIn`.                                                                                                 |
| `Could not read the profile page`              | National ID, nationality and gender come from there. The account may not open other people's profiles, or the page changed: `readProfile`. |
| `Could not read the marital status`            | HR has a number for it and no page that says what it means: see `readMaritalStatus`.                                                       |
| `HR says ... employees but sent ...`           | The list changed while it was read. Try again.                                                                                             |
| `not found in it (... rows, ...)`              | The directory (mobile, email, contract end, photo) names people another way: see `findInDirectory` and the columns it prints.              |
| `Housing answered 400. It did not accept: ...` | HR sends that field in a form Housing does not know: `HrRowSchema` in `artifacts/api-server/src/lib/hr-link/employees.ts`.                 |
| `Housing refused the key`                      | A newer key was made in Housing. Download the settings file again.                                                                         |

This reads the pages staff use, not an official API, so an HR update can break
it. If the vendor offers an official read-only API, prefer it.
