import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPendingVerificationEmail,
  getPendingVerificationEmail,
  setPendingVerificationEmail,
} from './pending-verification-email';

describe('pending-verification-email', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('stores, trims, reads, and clears the pending verification email in sessionStorage', () => {
    expect(getPendingVerificationEmail()).toBeNull();

    setPendingVerificationEmail('  user@example.com  ');
    expect(getPendingVerificationEmail()).toBe('user@example.com');

    clearPendingVerificationEmail();
    expect(getPendingVerificationEmail()).toBeNull();
  });

  it('clears stored value when given blank input', () => {
    setPendingVerificationEmail('user@example.com');
    setPendingVerificationEmail('   ');
    expect(getPendingVerificationEmail()).toBeNull();
  });
});
