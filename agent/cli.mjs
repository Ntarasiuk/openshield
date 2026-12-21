#!/usr/bin/env node
// OpenShield CLI — control the extension from a terminal or any script/agent.
//
//   node agent/cli.mjs status
//   node agent/cli.mjs inspect
//   node agent/cli.mjs block "||ads.example.com^" "news.com##.sponsored"
//   node agent/cli.mjs unblock "||ads.example.com^"
//   node agent/cli.mjs pause example.com      | resume example.com
//   node agent/cli.mjs log [--blocked] [--3p]
//   node agent/cli.mjs call <method> '<json params>'

import { Hub } from './hub.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
const args = rest.filter((a) => !a.startsWith('--'));

const USAGE = `usage: openshield <command>
  status                         overall status
  tabs                           list tabs
  inspect [tabId]                find ad-like elements on the active (or given) tab
  log [tabId] [--blocked] [--3p] network requests of a tab
  query <selector> [tabId]       test a selector on the page
  test <filter...>               explain filters without saving
  block <filter...> [--reason=]  add filters to My filters
  unblock <filter...>            remove filters
  filters                        print My filters
  pause <host> | resume <host>   pause/resume blocking on a site
  lists                          show filter lists
  ads [tabId]                    find ads by look and behaviour, with reasons
  say "<request>"                plain-English rule, e.g. say "hide Shorts"
  fix-site [tabId]               find the rule breaking a site (reloads the tab)
  fixes | undo <id>              history of fixes, undo one
  reload [tabId]                 reload a tab
  call <method> [json]           raw API call ("call help" lists methods)`;

async function main() {
  if (!cmd || cmd === '-h' || cmd === '--help') { console.log(USAGE); return; }
  const hub = new Hub();
  await hub.start();
  if (hub.extensionConnected() === false) await hub.waitForExtension(6000);
  const tab = (s) => (s !== undefined && /^\d+$/.test(s) ? Number(s) : undefined);
  const reason = [...flags].find((f) => f.startsWith('--reason='))?.slice(9) || 'CLI';
  let r;
  switch (cmd) {
    case 'status': r = await hub.call('getStatus'); break;
    case 'tabs': r = await hub.call('listTabs'); break;
    case 'inspect': r = await hub.call('inspectPage', { tabId: tab(args[0]) }); break;
    case 'log': r = await hub.call('getNetworkLog', { tabId: tab(args[0]), onlyBlocked: flags.has('--blocked'), onlyThirdParty: flags.has('--3p'), limit: 200 }); break;
    case 'query': r = await hub.call('querySelector', { selector: args[0], tabId: tab(args[1]) }); break;
    case 'test': r = await hub.call('explainFilters', { filters: args }); break;
    case 'block': r = await hub.call('addFilters', { filters: args, comment: reason }); break;
    case 'unblock': r = await hub.call('removeFilters', { filters: args }); break;
    case 'filters': r = (await hub.call('getUserFilters')).text; break;
    case 'pause': r = await hub.call('setSiteEnabled', { host: args[0], enabled: false }); break;
    case 'resume': r = await hub.call('setSiteEnabled', { host: args[0], enabled: true }); break;
    case 'lists': r = (await hub.call('getLists')).lists.map((l) => `${l.enabled ? '●' : '○'} ${l.id.padEnd(20)} ${l.title}`).join('\n'); break;
    case 'ads': r = (await hub.call('findAds', { tabId: tab(args[0]) })).ads.map((a) => `${a.sure ? '●' : '○'} ${a.score}  ${a.selector}\n    ${a.why.join('; ')}`).join('\n') || 'No ads found.'; break;
    case 'say': r = await hub.call('applyRule', { text: args.join(' ') }, 60000); break;
    case 'fix-site': {
      const t = (await hub.call('getActiveTab', { tabId: tab(args[0]) })).id;
      await hub.call('startSiteFix', { tabId: t });
      do { await new Promise((x) => setTimeout(x, 2000)); r = await hub.call('getSiteFix', { tabId: t }); if (r.state === 'asking') console.error('Answer the question shown on the page.'); } while (r.state !== 'done');
      break;
    }
    case 'fixes': r = (await hub.call('getFixes', {})).map((f) => `${f.undone ? '○' : '●'} ${f.id}  ${f.host || '(all sites)'}  ${f.title}`).join('\n') || 'No fixes yet.'; break;
    case 'undo': r = await hub.call('undoFix', { id: args[0] }); break;
    case 'reload': r = await hub.call('reloadTab', { tabId: tab(args[0]) }); break;
    case 'call': r = await hub.call(args[0], args[1] ? JSON.parse(args[1]) : {}); break;
    default: console.error(USAGE); process.exitCode = 2; hub.close(); return;
  }
  console.log(typeof r === 'string' ? r : JSON.stringify(r, null, 2));
  hub.close();
}

main().catch((e) => { console.error('Error:', e.message); process.exit(1); });
