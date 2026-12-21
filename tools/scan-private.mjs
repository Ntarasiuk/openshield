// Looks for things that must never be committed or shipped: keys, tokens,
// e-mail addresses and paths inside someone's home folder.
//   npm run scan            everything git tracks or has staged
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RULES = [
  ['private key', new RegExp('-----BEGIN [A-Z ]*PRIVATE' + ' KEY')],
  ['access token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{30,}|sk-[A-Za-z0-9_-]{24,}|xox[abprs]-[\w-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|npm_[A-Za-z0-9]{36})/],
  ['hard-coded secret', /["']?(?:api[_-]?key|secret|passw(?:or)?d|privateKey)["']?\s*[:=]\s*["'][A-Za-z0-9+/=_-]{16,}["']/i],
  ['home folder path', /(?:\/Users|\/home)\/(?!runner\b)[a-z][\w.-]*\/(?!index\.html)|[A-Z]:\\Users\\\w/],
  ['e-mail address', /\b[\w.%+-]+@(?!\d)[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|edu|gov|co|me|app)\b/i],
];
// Filter lists are third-party text about other sites; only secrets of ours would matter there.
const LISTS = /(^|\/)rulesets\//;
const ALLOW = [/noreply@/, /@users\.noreply\.github\.com/];

export function scanFile(name, buf) {
  const found = [];
  if (buf.includes(0)) { // binary: look at the readable parts only
    buf = Buffer.from(buf.toString('latin1').replace(/[^\x20-\x7e]+/g, '\n'));
  }
  const text = buf.toString('utf8');
  for (const [what, re] of RULES) {
    if (LISTS.test(name) && what === 'e-mail address') continue;
    for (const m of text.matchAll(new RegExp(re, re.flags + 'g'))) {
      if (ALLOW.some((a) => a.test(m[0]))) continue;
      found.push(`${name}:${text.slice(0, m.index).split('\n').length}: ${what}: ${m[0].slice(0, 12)}…`);
    }
  }
  return found;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const git = (...a) => execFileSync('git', a, { cwd: ROOT, maxBuffer: 1e9 });
  const files = git('ls-files', '-z').toString().split('\0').filter(Boolean);
  // The staged content is what a commit would contain, whatever is on disk.
  const found = files.flatMap((f) => scanFile(f, git('show', `:${f}`)));
  for (const f of files) if (/(^|\/)(\.env|keys\.json|.*\.(pem|p12|key))$/.test(f)) found.push(`${f}: looks like a key file`);
  console.log(found.length ? found.join('\n') : `Nothing private in ${files.length} files.`);
  process.exit(found.length ? 1 : 0);
}
