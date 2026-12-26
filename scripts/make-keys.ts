// Prints fresh random values for .env.
import { randomBytes } from 'node:crypto';

console.log(`SESSION_SECRET=${randomBytes(32).toString('base64')}`);
console.log(`DATA_KEY=${randomBytes(32).toString('base64')}`);
