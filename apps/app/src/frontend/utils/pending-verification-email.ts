const PENDING_VERIFICATION_EMAIL_KEY = 'pendingVerificationEmail';

export function setPendingVerificationEmail(email: string): void {
  const trimmed = email.trim();
  if (!trimmed) {
    clearPendingVerificationEmail();
    return;
  }

  try {
    sessionStorage.setItem(PENDING_VERIFICATION_EMAIL_KEY, trimmed);
  } catch {
    // Ignore storage errors (e.g. restricted browsing modes)
  }
}

export function getPendingVerificationEmail(): string | null {
  try {
    const value = sessionStorage.getItem(PENDING_VERIFICATION_EMAIL_KEY)?.trim();
    return value ? value : null;
  } catch {
    return null;
  }
}

export function clearPendingVerificationEmail(): void {
  try {
    sessionStorage.removeItem(PENDING_VERIFICATION_EMAIL_KEY);
  } catch {
    // Ignore storage errors
  }
}
