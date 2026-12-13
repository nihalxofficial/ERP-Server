export function isWeakSecret(value: string): boolean {
  const secret = value.trim();
  if (!secret) return true;
  if (secret.length < 16) return true;
  if (/^0+$/.test(secret)) return true;
  if (/^(.)\1+$/.test(secret)) return true;
  return false;
}
