import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isForbiddenFile, scanText } from '../../scripts/secret-scan.ts';

describe('S1 secret scan', () => {
  it('catches secret-looking text', () => {
    expect(scanText('key = ' + 'sk-' + 'ant-abcdefghijklmnopqrstuv')).toContain('Anthropic key');
    expect(scanText('KITE_API_' + 'SECRET=abcd1234abcd1234abcd')).toContain('secret assignment');
    expect(scanText('plain words')).toEqual([]);
  });
  it('refuses env and database files but allows .env.example', () => {
    expect(isForbiddenFile('.env')).toBe(true);
    expect(isForbiddenFile('.env.production')).toBe(true);
    expect(isForbiddenFile('data/app.db')).toBe(true);
    expect(isForbiddenFile('.env.example')).toBe(false);
  });
  it('.env is ignored by git and .env.example has only empty values', () => {
    expect(execFileSync('git', ['check-ignore', '.env'], { encoding: 'utf8' }).trim()).toBe('.env');
    expect(readFileSync('.env.example', 'utf8')).not.toMatch(/^[A-Z_]+=.+$/m);
  });
});
