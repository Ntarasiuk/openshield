// Filter lists bundled into the extension as static rulesets.
// Add a list here, run `npm run build`, reload the extension.
//
//   id             stable id (used as DNR ruleset id + storage key)
//   url | file     remote URL, or local path relative to repo root
//   mirrors        fallback URLs for the same file (official ones only)
//   enabled        default on/off for new installs
//   trusted        may use trusted-* scriptlets (they can rewrite page code)
//   category       ads | privacy | security | annoyances | builtin
export default [
  { id: 'openshield-youtube', title: 'OpenShield — YouTube', category: 'builtin', enabled: true, trusted: true,
    file: 'extension/filters/youtube.txt', homepage: '',
    description: 'Built-in YouTube ad filters (editable).' },

  { id: 'easylist', title: 'EasyList', category: 'ads', enabled: true,
    url: 'https://easylist.to/easylist/easylist.txt', homepage: 'https://easylist.to/',
    description: 'The primary ad-blocking list used by most ad blockers.' },
  { id: 'easyprivacy', title: 'EasyPrivacy', category: 'privacy', enabled: true,
    url: 'https://easylist.to/easylist/easyprivacy.txt', homepage: 'https://easylist.to/',
    description: 'Blocks trackers, analytics and telemetry.' },

  { id: 'ubo-filters', title: 'uBlock filters', category: 'ads', enabled: true, trusted: true,
    url: 'https://ublockorigin.github.io/uAssets/filters/filters.txt', homepage: 'https://github.com/uBlockOrigin/uAssets',
    description: 'uBlock Origin\'s own ad filters, incl. anti-adblock defusing.' },
  { id: 'ubo-badware', title: 'uBlock filters — Badware risks', category: 'security', enabled: true, trusted: true,
    url: 'https://ublockorigin.github.io/uAssets/filters/badware.txt', homepage: 'https://github.com/uBlockOrigin/uAssets',
    description: 'Scams, fake downloads, malvertising.' },
  { id: 'ubo-privacy', title: 'uBlock filters — Privacy', category: 'privacy', enabled: true, trusted: true,
    url: 'https://ublockorigin.github.io/uAssets/filters/privacy.txt', homepage: 'https://github.com/uBlockOrigin/uAssets',
    description: 'Extra tracker blocking from uBlock Origin.' },
  { id: 'ubo-quick-fixes', title: 'uBlock filters — Quick fixes', category: 'ads', enabled: true, trusted: true,
    url: 'https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt', homepage: 'https://github.com/uBlockOrigin/uAssets',
    description: 'Fast-moving fixes (YouTube, anti-adblock walls).' },
  { id: 'ubo-unbreak', title: 'uBlock filters — Unbreak', category: 'ads', enabled: true, trusted: true,
    url: 'https://ublockorigin.github.io/uAssets/filters/unbreak.txt', homepage: 'https://github.com/uBlockOrigin/uAssets',
    description: 'Exceptions that fix sites broken by other lists.' },

  { id: 'peter-lowe', title: 'Peter Lowe\'s Ad and tracking server list', category: 'ads', enabled: true,
    url: 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext',
    homepage: 'https://pgl.yoyo.org/adservers/', description: 'Compact list of ad & tracking servers.' },

  { id: 'adguard-base', title: 'AdGuard Base (without EasyList)', category: 'ads', enabled: true, trusted: true,
    url: 'https://filters.adtidy.org/extension/ublock/filters/2_without_easylist.txt',
    mirrors: ['https://raw.githubusercontent.com/AdguardTeam/FiltersRegistry/master/platforms/extension/ublock/filters/2_without_easylist.txt'], homepage: 'https://adguard.com/',
    description: 'AdGuard\'s ad filters, de-duplicated against EasyList.' },
  { id: 'adguard-tracking', title: 'AdGuard Tracking Protection', category: 'privacy', enabled: false, trusted: true,
    url: 'https://filters.adtidy.org/extension/ublock/filters/3.txt',
    mirrors: ['https://raw.githubusercontent.com/AdguardTeam/FiltersRegistry/master/platforms/extension/ublock/filters/3.txt'], homepage: 'https://adguard.com/',
    description: 'Aggressive tracker blocking (may break some sites).' },
  { id: 'adguard-mobile', title: 'AdGuard Mobile Ads', category: 'ads', enabled: false, trusted: true,
    url: 'https://filters.adtidy.org/extension/ublock/filters/11.txt',
    mirrors: ['https://raw.githubusercontent.com/AdguardTeam/FiltersRegistry/master/platforms/extension/ublock/filters/11.txt'], homepage: 'https://adguard.com/',
    description: 'Ads on mobile versions of sites.' },

  { id: 'urlhaus', title: 'Online Malicious URL Blocklist', category: 'security', enabled: true,
    url: 'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-agh-online.txt', blockDocuments: true,
    homepage: 'https://gitlab.com/malware-filter/urlhaus-filter', description: 'Active malware distribution URLs (abuse.ch URLhaus).' },

  { id: 'easylist-cookie', title: 'EasyList Cookie List', category: 'annoyances', enabled: false,
    url: 'https://secure.fanboy.co.nz/fanboy-cookiemonster.txt', homepage: 'https://easylist.to/',
    description: 'Hides cookie consent banners.' },
  { id: 'fanboy-annoyance', title: 'Fanboy\'s Annoyance List', category: 'annoyances', enabled: false,
    url: 'https://secure.fanboy.co.nz/fanboy-annoyance.txt', homepage: 'https://easylist.to/',
    description: 'Social widgets, newsletter pop-ups, in-page pop-ups, chat boxes.' },
  { id: 'ubo-annoyances', title: 'uBlock filters — Annoyances', category: 'annoyances', enabled: false, trusted: true,
    url: 'https://ublockorigin.github.io/uAssets/filters/annoyances-others.txt', homepage: 'https://github.com/uBlockOrigin/uAssets',
    description: 'Miscellaneous annoyances from uBlock Origin.' },
];
