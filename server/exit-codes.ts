// How the server tells scripts/keep-running.ts why it ended (D62).
/** A value in .env is missing. Starting again would not help. */
export const BAD_SETUP = 78;
/** Another copy already runs. */
export const PORT_BUSY = 75;
/** The server says "up" this often. */
export const BEAT_MS = 5_000;
