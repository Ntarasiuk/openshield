# Chrome Web Store listing

Copy these into the [developer dashboard](https://chrome.google.com/webstore/devconsole). The upload is `openshield.zip` from the latest release (or `npm run build && npm run package`).

## Store listing

- **Name and summary:** taken from the manifest
- **Category:** Privacy & Security
- **Language:** English
- **Images:** icon `extension/icons/icon128.png`; `screenshot-1.png` to `screenshot-5.png` (1280×800); `promo-small.png` (440×280); `promo-marquee.png` (1400×560)
- **Website:** https://ntarasiuk.github.io/openshield/
- **Support:** https://github.com/Ntarasiuk/openshield/issues

**Description** (don't list the filter lists or other ad blockers by name: Google rejected 1.0.0 on 22 December 2026 for "excessive keywords")

> OpenShield blocks ads, trackers, pop-ups and YouTube ads. It's free and open source, and it works as soon as you install it.
>
> WHEN AN AD GETS THROUGH
> Press "I see an ad". OpenShield finds it, writes a rule, and checks that the page still works before saving it.
>
> WHEN A SITE STOPS WORKING
> Press "This site is broken". OpenShield finds the rule at fault and relaxes only that one, only on that site.
>
> MAKE IT YOURS
> • Right-click anything and choose "Block element"
> • Type what you want gone, like "hide Shorts"
> • See and edit every filter
> • Turn lists on and off, or add your own
> • Pause any site with one switch
>
> LET YOUR AI AGENT HANDLE IT
> Agents such as Claude can manage your blocking through a program on your own computer. This is off until you turn it on, and agents can only look until you also allow changes. It needs the free source code download.
>
> PRIVATE
> No account and no analytics. We receive nothing about your browsing. There is no "acceptable ads" program.
>
> OpenShield uses community filter lists, credited in the source code. It is not affiliated with Google or YouTube.
>
> Source code (GPL-3.0-or-later): https://github.com/Ntarasiuk/openshield

## Privacy tab

**Single purpose**

> OpenShield blocks ads, trackers and pop-ups on web pages, and lets the user manage what is blocked.

**Permission reasons**

| Permission | Reason |
|---|---|
| `declarativeNetRequest` | Blocks ad, tracker and malware requests using the packaged filter lists, their updates and the user's own filters. |
| `storage` | Saves settings, the user's filters, paused sites and counters on the device. |
| `unlimitedStorage` | Compiled filter lists and list updates can be larger than the normal storage limit. |
| `scripting` | Hides ad elements with CSS and runs packaged scripts that remove ads and pop-ups in the page. |
| `webNavigation` | Applies the right rules as each page and frame opens, and recognises pop-up tabs so ad pop-ups can be closed. |
| `webRequest` | Observes requests (it never blocks or changes them with this permission) to show the user what was blocked on the current page and to find the rule that broke a site. |
| `alarms` | Checks for filter list updates on a schedule. |
| `contextMenus` | Adds "Block element", "I see an ad", "This site is broken" and "Pause" to the right-click menu. |
| Host permission `<all_urls>` | Ads and trackers can be on any website, so blocking has to work on every page the user opens. |

**Remote code:** No, I am not using remote code.

> If asked: all JavaScript is in the package. Downloaded filter lists are data: they are converted to declarativeNetRequest rules and CSS selectors. Any scriptlet entries in downloads are discarded (`extension/bg/updater.js`, and the test "downloads cannot add, change or remove scriptlets").

**Data usage:** tick **Web history**, **User activity** (the request log counts as network monitoring) and **Website content**. OpenShield handles these on the device to block ads, and can pass them to a local agent program if the user agrees. Then certify all three statements (no selling, no unrelated use, no creditworthiness).

**Privacy policy:** https://ntarasiuk.github.io/openshield/privacy/

## Notes for the reviewer

> No account or setup is needed. Open any news site and click the shield to see what was blocked. "Agent control" is an optional way to manage the ad blocker: it is off by default, asks for consent, and connects only to ws://127.0.0.1. Full source, tests and the scripts that generate rulesets/: https://github.com/Ntarasiuk/openshield

## After it's approved

1. Put the store address in `STORE` in `tools/build-site.mjs`, and update Install in `README.md`.
2. Verify the site in Search Console and submit `https://ntarasiuk.github.io/openshield/sitemap.xml`. Do the same in Bing Webmaster Tools.
