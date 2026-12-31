/** S7: Zerodha's own words can hold the client ID, for example AB1234 or ABC123. Only the last 2 characters stay. */
export const maskClientId = (text: string): string => text.replace(/\b(?:[A-Z]{2,4}\d{4,5}|(?=[A-Z\d]{6}\b)[A-Z]{1,4}\d{2,5})\b/gi, (id) => '*'.repeat(id.length - 2) + id.slice(-2));

/** D95: true when the broker's own words say the account itself may not trade, so every other order would be refused too. */
export function accountRefused(message: string): boolean {
  // Zerodha's risk checks end with "for entity account-..." whatever the reason is, so that names no account trouble.
  const text = message.replace(/\bentity\s+account-\S*/gi, '');
  return /\bdormant\b|\bkyc\b|re-?kyc\b|re-?activat/i.test(text)
    || (/\b(account|client)\b/i.test(text) && /\b(blocked|suspended|frozen|disabled|deactivated|inactive)\b/i.test(text));
}
