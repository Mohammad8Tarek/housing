# HR Link browser add-on / إضافة المتصفح لموظفي الـ HR

Reads employees from the HR web system for Housing's **Settings > HR
Employees** page and for the new profile form, from the browser of the person
who asks. The Housing server
cannot open HR; that person's browser can. No program has to run. It works in
Chrome and Edge on a computer that opens the HR site, not on a phone.

It is downloaded from that page, which puts it together
(`artifacts/housing/src/lib/hr-link-addon.ts`) for that Housing address and the
HR addresses of the saved sources, so it can touch no other site.

## التركيب، مرة واحدة على كل متصفح

1. من **الإعدادات > موظفين الـ HR** نزّل الإضافة، وفك الملف في فولدر مش هتمسحه.
2. افتح `chrome://extensions` (أو `edge://extensions`)، وشغّل **Developer
   mode**، ودوس **Load unpacked** واختار الفولدر.
3. اعمل ريفريش لصفحة الهاوسنج.

بعد كدا اكتب الرقم الوظيفي ودوس **هات الموظف**.

## How it works

1. The page asks the server for a read. Someone with `hr_link.use_account` or
   `hr_link.manage_sources` gets the saved HR account for it, as the link
   program does with its key: treat them as people who can know that password,
   and use an HR account that can only read. Someone with `hr_link.lookup` alone
   gets only the address, and the add-on reads as whoever is signed in to HR in
   that browser. HR then shows the branch of that sign-in, not the source's.
2. `content.js` hands the request to `background.js`, which signs in to HR,
   reads with the link program's own code (`interfaces/hr-link-bridge`) and
   hands the answer back. The add-on stores nothing.
3. The page sends the answer to the server, and a person reviews it before
   anything is saved.

When the saved account is used, the person's own HR sign-in in that browser is
put aside during the read and put back after it.

After a change here or in how the program reads, raise `ADDON_VERSION`: the page
then asks people to download it again.

To put it on many computers without these steps, publish it in the Chrome Web
Store as unlisted, or install it by policy on computers joined to a domain.
