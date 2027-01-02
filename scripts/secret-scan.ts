// S1: fails if a secret-looking value, or a file that should hold one, is in the repo.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PATTERNS: [string, RegExp][] = [
  ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{16,}/],
  ['private key', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}/],
  ['AWS key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Telegram bot token', /(?<!\d)\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/],
  ['scrypt hash', /scrypt\$\d+\$\d+\$\d+\$[A-Za-z0-9+/=_-]{16,}\$[A-Za-z0-9+/=_-]{40,}/],
  [
    'secret assignment',
    /(?:KITE_API_SECRET|KITE_API_KEY|SESSION_SECRET|DATA_KEY|OWNER_PASSWORD_HASH|ANTHROPIC_API_KEY|TELEGRAM_BOT_TOKEN|access_token|api_secret)["']?[ \t]*[:=][ \t]*["']?(?!made-up|test-|process\.|env\b)[A-Za-z0-9+/_$=-]{16,}/,
  ],
];
const FORBIDDEN_FILES = /(^|\/)\.env(\.(?!example$)[^/]*)?$|\.(db|sqlite|pem|key|p12)$/;

export function scanText(text: string): string[] {
  return PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
}
export function isForbiddenFile(path: string): boolean {
  return FORBIDDEN_FILES.test(path);
}

function main(): void {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' })
    .split('\0')
    .filter((f) => f && existsSync(f));
  const problems: string[] = [];
  for (const file of files) {
    if (isForbiddenFile(file)) problems.push(`${file}: this kind of file must not be in the repo`);
    const buf = readFileSync(file);
    if (buf.includes(0)) continue;
    const text = buf.toString('utf8');
    for (const hit of scanText(text)) problems.push(`${file}: looks like a ${hit}`);
    if (file.endsWith('.env.example') && /^[A-Z_]+=.+$/m.test(text)) problems.push(`${file}: every value must be empty`);
  }
  if (problems.length > 0) {
    console.error(`Secret scan FAILED:\n${problems.join('\n')}`);
    process.exit(1);
  }
  console.log(`Secret scan passed: ${files.length} files checked.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
