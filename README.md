# OpenShield

A Chrome ad blocker for regular websites and YouTube. You can edit every filter, and AI agents can control it.

- **Blocks ads, trackers, malware and YouTube ads** using the major community lists: EasyList, EasyPrivacy, uBlock Origin's lists, AdGuard, Peter Lowe and URLhaus. The lists are compiled into Chrome's native blocking engine.
- **Simple to use.** Once installed there's nothing to set up. Click the shield to pause blocking on a site. Right-click anything and choose **Block element…**.
- **Fixes what it misses.** Press **I see an ad** and it writes the rule, checks the page still works and saves it with an undo. Press **This site is broken** and it finds the one rule at fault.
- **Spots ads no list knows**, by how they look and behave.
- **Every filter is editable.** You write rules in plain Adblock Plus / uBlock Origin syntax and see problems line by line as you type. The built-in YouTube rules are an ordinary text file. You can add any list by URL.
- **An agent can control it.** Claude, or any MCP client or script, can see what a page loads, find ads, test selectors, add or remove rules, take screenshots and pause sites. Every change an agent makes is logged and goes into *My filters*, where you can review it.

## Install (2 minutes)

Run this once in the folder you cloned:

```bash
npm install
npm run build          # downloads + compiles all filter lists into extension/rulesets/
```

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and pick the `extension` folder inside this project.
3. Pin the shield icon (puzzle-piece menu → pin).

To refresh the bundled lists later, run `npm run build` again, then click ↻ on the extension card.

## Daily use

| Want to… | Do this |
|---|---|
| Stop blocking on a site | Click the shield and flip the switch (or press `Alt+Shift+P`) |
| Pop-up opened anyway / site needs pop-ups | Use the notice's **Open anyway** / **Allow on this site**, or Settings → Pop-ups |
| Remove an ad that got through | Shield → **I see an ad** (or press `Alt+Shift+A`) |
| Fix a page that blocking broke | Shield → **This site is broken** |
| Say it in words | Type *hide Shorts* or *no newsletter pop-ups anywhere* in the shield's box |
| Undo any of these | Shield → **Fixes** |
| Remove an annoying element | Right-click it → **Block element…** (or press `Alt+Shift+B`) |
| Write your own rules | Shield → **My filters** |
| Turn lists on or off | Shield → **Settings** → Filter lists |
| See what a page loads | Shield → **Page activity** |

## Fixes

**I see an ad.** Finds the ad (or asks you to click it), writes a rule for it and tests the rule on the page. It is saved only if the ad is gone, the text, buttons and video are unaffected, and the page still scrolls. If the site puts the ad back under a new name, it tries a broader rule.

**This site is broken.** Reloads the page with rules switched off in that tab only, and narrows down to the rules that cause the problem. Then it relaxes just those, on that site. If the damage can't be measured, it asks you "does it work now?" between reloads.

**Ad detection.** Looks for independent signs: ad-auction code, a visible "Sponsored" or "Ad" label, a standard ad size filled from another site, a paid link. It hides something only when at least two different signs agree. If it gets a site wrong, press **Not ads? Show them** in the popup, and detection stays off there. The whole feature has a switch under **Fixes**.

**Plain words.** A fixed set of phrasings is understood on your computer; there is no AI service involved. You see the exact rules before they're saved. A request it doesn't understand can go to **Ask my agent**, which a connected agent picks up with `get_requests`.

**Shared fixes** (off by default, and there is no public server). You can run one for yourself or a group:

```bash
npm run fixes-server                          # listens on port 47830 and prints the public key
node server/fixes-server.mjs review           # fixes waiting for a person; then approve <id> or reject <id>
```

Enter its address and public key under **Fixes → Shared fixes**. Sharing sends the site's name and the rule, only when you press **Share**. As with any server, it sees your IP address while you are connected; it stores only a keyed hash that changes every month. A shared fix can only hide something or allow a request on one named site. A hiding fix is published after three different networks send the same one (`FIXES_NEEDED`). Anything that lets requests through always waits for a person. The feed is signed, and the extension rejects one that isn't.

## Let an agent control it

1. Add the MCP server to your agent.

   **Claude Code**
   ```bash
   claude mcp add --scope user openshield -- "$(command -v node)" "$PWD/agent/mcp-server.mjs"   # run inside this folder
   ```
   **Claude Desktop** (add to `~/Library/Application Support/Claude/claude_desktop_config.json`, then restart Claude Desktop) **or any other MCP client**
   ```json
   { "mcpServers": { "openshield": { "command": "/full/path/to/node", "args": ["/full/path/to/openshield/agent/mcp-server.mjs"] } } }
   ```
   The full path to `node` matters: Mac apps like Claude Desktop don't see your terminal's `PATH`. If you move this folder or reinstall Node, run `npm run build:offline` and copy the updated commands from **Settings → Agent control**, which always shows the right paths for this copy.
2. In the extension, go to **Settings → Agent control** and turn on **Allow agent connections**. The dot turns green once the agent is running.
3. Ask something like: *"Look at my current tab and block the ads you find,"* or *"The cookie banner on this site came back, get rid of it."*

**Tools:** `find_ads`, `remove_ad`, `fix_broken_site`, `site_fix_status`, `answer_site_fix`, `plain_rule`, `list_fixes`, `undo_fix`, `get_requests`, `finish_request`, `inspect_page`, `screenshot`, `get_network_log`, `query_selector`, `highlight`, `get_page_text`, `site_report`, `test_filters`, `add_filters`, `remove_filters`, `get_user_filters`, `set_site_protection`, `list_filter_lists`, `set_filter_list`, `add_subscription`, `remove_subscription`, `reload_tab`, `open_url`, `activate_tab`, `start_picker`, `get_youtube_config`, `set_youtube_config`, `youtube_status`, `status`, and `call_api` for anything else.

### Without MCP (any script or agent)

```bash
npm run hub                                   # keep the local hub running
node agent/cli.mjs inspect                    # ad-like elements on the active tab
node agent/cli.mjs block "news.com##.promo"   # add a filter
node agent/cli.mjs say "hide Shorts"          # plain-English rule
node agent/cli.mjs ads                        # find ads by look and behaviour
node agent/cli.mjs fix-site                   # find the rule breaking the active tab
node agent/cli.mjs call help                  # list every API method

curl -s localhost:47823/rpc -H 'content-type: application/json' \
  -d '{"method":"addFilters","params":{"filters":["||ads.example.com^"],"comment":"my script"}}'
```

The popup, the options page and agents all use the same API (`extension/bg/api.js`). Anything you can do by clicking, an agent can do too.

### Safety

- The extension connects *out* to a hub that listens only on `127.0.0.1`. The hub refuses any request that carries a web-page `Origin`, and it checks the `Host` header, so websites open in your browser cannot drive it.
- Agent connections are **off by default**. A second switch gives agents read-only access (they can inspect but not change anything).
- Each change an agent makes is recorded in **Agent control → Agent activity**, with a comment above the filter in *My filters*.
- Agents can't turn on shared fixes or share anything. Only you can.
- Optional: set `OPENSHIELD_EXTENSION_ID=<id>` so the hub accepts only your copy of the extension.

## Filter syntax (quick reference)

```
||ads.example.com^                         block a domain (and subdomains)
||cdn.com/ads/*$script,third-party         block third-party scripts under a path
||tracker.com^$domain=news.com             block only on news.com
@@||cdn.com/needed.js                      exception (allow)
##.ad-banner                               hide everywhere
news.com##.sponsored                       hide on one site
news.com##article:has-text(Sponsored)      hide by text (procedural)
news.com##.ad-label:upward(2)              hide an ancestor
news.com##.overlay:remove()                remove from the DOM
news.com##body:style(overflow:auto !important)
news.com##+js(set-constant, adblockDetected, false)   defuse anti-adblock
||popads.net^$popup                        close pop-up tabs
$removeparam=utm_source                    strip tracking parameters
```

Supported: most Adblock Plus, uBlock Origin and AdGuard network options (`$script`, `$third-party`, `$domain`, `$to`, `$denyallow`, `$important`, `$badfilter`, `$redirect`, `$removeparam`, `$csp`, `$method`, `$popup`, `$generichide`, `$elemhide`, …). Also supported: cosmetic and procedural filters (`:has-text`, `:upward`, `:remove`, `:matches-path`, `:matches-css`, `:matches-attr`, `:min-text-length`, `:remove-attr`, `:remove-class`, `:style`, AdGuard `#$#`), and 70 uBO/AdGuard scriptlets (including JSON, fetch/XHR, m3u8 and MPD response editing). `trusted-*` scriptlets can run any code in a page, so they only work from uBlock and AdGuard lists and from filters you type yourself; custom subscriptions and agents can't add them. The *My filters* editor tells you, line by line, when a filter can't be used and why.

## Pop-ups and "click anywhere" ads

Some sites open an ad in a new tab whenever you click anywhere on the page. OpenShield stops this in three ways. All three are on by default, under **Settings → Pop-ups**:

1. **Click-hijack guard** (`content/popup-guard-main.js`). A page may open a window to *another site* only when you clicked a real link pointing there, or a button. Clicks on blank areas, timers, hidden scripted links and links rewritten to point somewhere else are refused. This rule doesn't depend on any list, so it also stops ad networks no list knows yet.
2. **Invisible overlay removal**. Transparent full-screen layers that catch your clicks are removed, and your click goes to whatever you were aiming at.
3. **Known ad networks**. The `$popup` filters from your lists close any pop-up tab that opens to those networks anyway.

When OpenShield stops something, a small notice appears with **Open anyway** and **Allow on this site** buttons, for the rare site that opens windows legitimately. Agents can use `get_blocked_popups`, `set_popup_protection` and `allow_popups_on`.

## YouTube

Three layers, all in `extension/content/`:

1. `youtube-main.js` runs in the page before YouTube's own code. It removes `adPlacements`, `adSlots`, `playerAds` and the ad renderers from every InnerTube response (inline data, `JSON.parse`, `fetch().json()`), so the player never receives the ads.
2. `youtube-isolated.js` handles anything that still gets through, such as server-stitched ads. It clicks *Skip* immediately, or mutes the ad and plays it at 16×. It also closes the "ad blockers are not allowed" dialog and resumes playback.
3. `filters/youtube.txt` holds the network and cosmetic rules for banners, feed ads, the masthead and Shorts ads. It's an ordinary filter list you can edit.

When YouTube renames its ad fields, add the new names under **Settings → YouTube → Advanced**, or ask an agent to call `set_youtube_config`. No extension update is needed.

## Project layout

```
extension/                 load this folder in Chrome
  manifest.json
  background.js            service worker entry
  bg/                      engine (DNR + cosmetics + scriptlets), API, bridge, request log
  shared/                  filter compiler, cosmetic engine, scriptlets, plain-English rules (also used by Node)
  content/                 cosmetic/procedural/picker, ad detection (detect.js) + YouTube scripts
  popup/  options/         UI
  filters/youtube.txt      built-in YouTube list
  resources/               neutered stand-ins for $redirect (noop.js, gpt.js, ima.js, …)
  rulesets/                generated by `npm run build`
  vendor/                  UI SDK bundle for the popup and settings page, made by `npm run build:ui`
agent/
  hub.mjs                  local relay (WebSocket + HTTP), 127.0.0.1 only
  mcp-server.mjs           MCP server
  cli.mjs                  command line
server/
  fixes-server.mjs         optional server for shared fixes
tools/
  lists.config.mjs         which lists to bundle; add one, then `npm run build`
  build-lists.mjs
test/
  compiler.test.mjs        `npm test`
  fixes.test.mjs           fixes, plain-English rules, sharing policy, also part of `npm test`
  e2e.mjs                  `npm run test:e2e` (real Chrome for Testing + agent hub); `node test/e2e.mjs ads` runs one part (core, ads, broken, broken2, plain, ui, updates, live, youtube)
  updates.test.mjs         list updates and compiler, also part of `npm test`
  scriptlets.browser.mjs   `npm run test:scriptlets` every new scriptlet in real Chrome
  bench.mjs                `node test/bench.mjs` page cost with lists off / default / +annoyances
```

## Look and feel

The popup and settings page are built with [UI SDK](https://github.com/vercel-labs/ui) (Apache-2.0) and the Figtree typeface (OFL). Both ship inside the extension; nothing loads from the web. Colours and type live in `extension/shared/ui.css`. To add a component, import it in `tools/ui/` and run `npm run build:ui`. Needs Chrome 123 or newer.

## Limits of Chrome's Manifest V3 (and how OpenShield handles them)

- **Rule budget.** Chrome guarantees 30,000 static rules per extension (up to about 330k from a shared pool). OpenShield merges `||domain^` rules into single `requestDomains` rules, so the 11 default lists (over 250k filters) compile to about 28k rules. When Chrome refuses a list, the Filter lists page says which one.
- **HTML filtering** (`##^`, `$$`) and `$replace` can't be done in MV3. Those filters are skipped and reported.
- **Lists update themselves.** Chrome doesn't let an extension rewrite its built-in rules, so OpenShield downloads each enabled list every 6–24 hours, compiles it, and applies only the differences: outdated built-in rules are switched off and new ones are added alongside. A broken or truncated download is ignored. Turn this off or check now under *Filter lists*. Scriptlets that arrive in an update start slightly later in the page load than built-in ones; `npm run build` plus a reload folds them in.
- **Custom subscriptions** (added by URL) refresh every 24 hours.
- **Speed.** Site-specific scriptlets are split into small files that Chrome injects only on the sites they're for, and turning a list on or off re-registers only what changed (about 0.1–0.3 s). Rules for wildcard sites (`example.*`) are injected when the page opens. With the annoyance lists on, measured page cost is the same as with them off.
- **Ad detection** scans when the page adds content, and limits itself to about 2% of the time. On the real pages measured it used under 20 ms in total.
- **Request logs** live in memory and are cleared when Chrome restarts the service worker.

Filter lists remain under their own licenses (EasyList: GPLv3/CC BY-SA, uAssets: GPLv3, AdGuard: GPLv3, etc.).
