/** D95: true when the broker's own words say the account itself may not trade, so every other order would be refused too. */
export const accountRefused = (message: string): boolean =>
  /\bdormant\b|\bkyc\b|re-?kyc\b|re-?activat/i.test(message)
  || (/\b(account|client)\b/i.test(message) && /\b(blocked|suspended|frozen|disabled|deactivated|inactive)\b/i.test(message));
