// D62: makes TradePilot start when the owner signs in to Windows. `npm run autostart` turns it on, `npm run autostart -- off` turns it off.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const startupFile = (appData: string): string => join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'TradePilot.cmd');

/** One small window that stays open, so a message about a fault can be read. */
export function startupScript(folder: string): string {
  const path = folder.replaceAll('%', '%%'); // a batch file reads % as the start of a variable
  return ['@echo off', 'chcp 65001 >nul', `cd /d "${path}"`, 'start "TradePilot" /min cmd /k npm.cmd start', ''].join('\r\n');
}

export function autostart(on: boolean, appData: string, folder: string): string {
  const file = startupFile(appData);
  if (on) {
    writeFileSync(file, startupScript(folder));
    return `TradePilot now starts when you sign in to Windows.\n${file}`;
  }
  const was = existsSync(file);
  rmSync(file, { force: true });
  return was ? 'TradePilot no longer starts with Windows.' : 'It was already off.';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const appData = process.env['APPDATA'];
  if (process.platform !== 'win32' || !appData) {
    console.error('This works only on Windows. On a server, use deploy/tradepilot.service.');
    process.exitCode = 1;
  } else console.log(autostart(process.argv[2] !== 'off', appData, resolve(import.meta.dirname, '..')));
}
