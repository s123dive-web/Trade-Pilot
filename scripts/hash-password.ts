// Prints the OWNER_PASSWORD_HASH line for .env. The password is read from the terminal and never stored.
import { createInterface } from 'node:readline/promises';
import { hashPassword } from '../server/password.ts';

const rl = createInterface({ input: process.stdin, output: process.stderr });
const password = await rl.question('New owner password (at least 12 characters, shown as you type): ');
rl.close();
if (password.length < 12) {
  console.error('Too short. Use at least 12 characters.');
  process.exit(1);
}
// Single quotes stop the env file parser from treating $ specially.
console.log(`OWNER_PASSWORD_HASH='${hashPassword(password)}'`);
