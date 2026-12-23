import { Box, Button, Card, Flex, Input, PinInput, Stack, Text, Field, Badge } from '@chakra-ui/react';
import { useEffect, useState } from 'react';
import { TbAt, TbCheck, TbLock, TbMail } from 'react-icons/tb';
import { InputGroup } from '@/components/ui/input-group';
import { toaster } from '@/components/ui/toaster';
import { useCountdown } from '@/hooks/use-now';
import { authClient } from '@/utils/auth';
import { getAppUrl } from '@/utils/url';

const RESEND_COOLDOWN_SECONDS = 60;

interface EmailAuthCardProps {
  email: string;
  hasPassword: boolean;
  onUpdate: () => Promise<void>;
}

export const EmailAuthCard = ({ email: initialEmail, hasPassword, onUpdate }: EmailAuthCardProps) => {
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [isEmailLoading, setIsEmailLoading] = useState(false);
  const [isPasswordLoading, setIsPasswordLoading] = useState(false);
  const [email, setEmail] = useState(initialEmail);
  const [pendingNewEmail, setPendingNewEmail] = useState<string | null>(null);
  const [emailOtp, setEmailOtp] = useState<string[]>([]);
  const [resendAvailableAt, setResendAvailableAt] = useState<number | null>(null);
  const resendCooldownSeconds = useCountdown(resendAvailableAt);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [sentResetLink, setSentResetLink] = useState(false);

  useEffect(() => {
    setEmail(initialEmail);
  }, [initialEmail]);

  const resetEmailForm = () => {
    setShowEmailForm(false);
    setPendingNewEmail(null);
    setEmailOtp([]);
    setResendAvailableAt(null);
    setEmail(initialEmail);
  };

  const requestEmailChangeCode = async (targetEmail: string) => {
    setIsEmailLoading(true);
    const result = await authClient.emailOtp.requestEmailChange({
      newEmail: targetEmail,
    });
    setIsEmailLoading(false);

    if (result.error) {
      toaster.create({
        title: result.error.message || 'Failed to send verification code',
        type: 'error',
      });
      return;
    }

    setPendingNewEmail(targetEmail);
    setEmailOtp([]);
    setResendAvailableAt(Date.now() + RESEND_COOLDOWN_SECONDS * 1000);
    toaster.create({
      title: 'Verification code sent',
      description: 'Check your new inbox for the 6-digit code.',
      type: 'success',
    });
  };

  const handleEmailUpdate = async (e: React.FormEvent) => {
    e.preventDefault();

    const trimmedEmail = email.trim();
    if (trimmedEmail === initialEmail) {
      return;
    }

    if (!trimmedEmail.includes('@')) {
      toaster.create({
        title: 'Please enter a valid email address',
        type: 'error',
      });
      return;
    }

    await requestEmailChangeCode(trimmedEmail);
  };

  const handleVerifyEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!pendingNewEmail) {
      return;
    }

    const otpValue = emailOtp.join('');
    if (otpValue.length !== 6) {
      toaster.create({
        title: 'Please enter the 6-digit code',
        type: 'error',
      });
      return;
    }

    setIsEmailLoading(true);
    const result = await authClient.emailOtp.changeEmail({
      newEmail: pendingNewEmail,
      otp: otpValue,
    });
    setIsEmailLoading(false);

    if (result.error) {
      toaster.create({
        title: result.error.message || 'Failed to update email',
        type: 'error',
      });
      return;
    }

    resetEmailForm();
    await onUpdate();
    toaster.create({
      title: 'Email changed',
      description: 'Your email address has been changed successfully.',
      type: 'success',
    });
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();

    if (currentPassword.length < 8) {
      toaster.create({
        title: 'Please enter your current password',
        type: 'error',
      });
      return;
    }

    if (newPassword.length < 8) {
      toaster.create({
        title: 'New password must be at least 8 characters',
        type: 'error',
      });
      return;
    }

    setIsPasswordLoading(true);
    const result = await authClient.changePassword({
      currentPassword,
      newPassword,
    });
    setIsPasswordLoading(false);

    if (result.error) {
      toaster.create({
        title: result.error.message || 'Failed to change password',
        type: 'error',
      });
    } else {
      setCurrentPassword('');
      setNewPassword('');
      setShowPasswordForm(false);
      await onUpdate();
      toaster.create({
        title: 'Password changed successfully',
        type: 'success',
      });
    }
  };

  const handleSetPassword = async () => {
    if (sentResetLink) return;

    setIsPasswordLoading(true);
    const result = await authClient.requestPasswordReset({
      email: initialEmail,
      redirectTo: getAppUrl() + '/reset-password',
    });
    setIsPasswordLoading(false);

    if (result.error) {
      toaster.create({
        title: result.error.message || 'Failed to send password reset link',
        type: 'error',
      });
    } else {
      setSentResetLink(true);
      toaster.create({
        title: 'Password reset link sent',
        description: 'Check your email to set a password.',
        type: 'success',
      });
    }
  };

  return (
    <Card.Root>
      <Card.Body p={4}>
        <Flex justify="space-between" align="flex-start">
          <Flex align="center" gap={3}>
            <Box fontSize="xl" color="fg.muted">
              <TbAt />
            </Box>
            <Box>
              <Text fontWeight="semibold">Email</Text>
              <Text fontSize="sm" color="fg.muted">
                {hasPassword ? 'You can use your email to sign in' : 'Set a password to sign in with your email'}
              </Text>
            </Box>
          </Flex>
          {hasPassword && (
            <Badge colorPalette="green" variant="outline">
              <TbCheck />
              Connected
            </Badge>
          )}
        </Flex>

        <Flex
          mt={4}
          pt={4}
          borderTopWidth="1px"
          borderColor="border.muted"
          justify="space-between"
          align="center"
          flexWrap="wrap"
          gap={2}
        >
          <Text fontSize="sm" color="fg.muted">
            {initialEmail}
          </Text>
          <Flex gap={2}>
            <Button
              size="sm"
              variant="surface"
              onClick={() => (showEmailForm ? resetEmailForm() : setShowEmailForm(true))}
            >
              Change email
            </Button>
            {hasPassword ? (
              <Button size="sm" variant="surface" onClick={() => setShowPasswordForm(!showPasswordForm)}>
                Change password
              </Button>
            ) : (
              <Button
                size="sm"
                variant="surface"
                loading={isPasswordLoading}
                disabled={sentResetLink}
                onClick={handleSetPassword}
              >
                {sentResetLink ? 'Link sent' : 'Set password'}
              </Button>
            )}
          </Flex>
        </Flex>

        {showEmailForm && !pendingNewEmail && (
          <Box mt={4} pt={4} borderTopWidth="1px" borderColor="border.muted" as="form" onSubmit={handleEmailUpdate}>
            <Stack gap={3}>
              <Field.Root>
                <Field.Label>New Email</Field.Label>
                <InputGroup startElement={<TbMail />} width="full">
                  <Input
                    type="email"
                    placeholder="your@email.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={isEmailLoading}
                  />
                </InputGroup>
                <Field.HelperText>We&apos;ll send a 6-digit verification code to the new address.</Field.HelperText>
              </Field.Root>
              <Flex gap={2} justifyContent="flex-end">
                <Button size="sm" variant="ghost" onClick={resetEmailForm}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" loading={isEmailLoading} disabled={email.trim() === initialEmail}>
                  Send code
                </Button>
              </Flex>
            </Stack>
          </Box>
        )}

        {showEmailForm && pendingNewEmail && (
          <Box
            mt={4}
            pt={4}
            borderTopWidth="1px"
            borderColor="border.muted"
            as="form"
            onSubmit={handleVerifyEmailChange}
          >
            <Stack gap={3}>
              <Text fontSize="sm" color="fg.muted">
                Enter the 6-digit code sent to <strong>{pendingNewEmail}</strong>
              </Text>
              <PinInput.Root
                variant="subtle"
                type="numeric"
                otp
                count={6}
                value={emailOtp}
                onValueChange={(details) => setEmailOtp(details.value)}
              >
                <PinInput.HiddenInput />
                <PinInput.Control>
                  <PinInput.Input index={0} />
                  <PinInput.Input index={1} />
                  <PinInput.Input index={2} />
                  <PinInput.Input index={3} />
                  <PinInput.Input index={4} />
                  <PinInput.Input index={5} />
                </PinInput.Control>
              </PinInput.Root>
              <Flex gap={2} justifyContent="space-between" align="center" flexWrap="wrap">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isEmailLoading || resendCooldownSeconds > 0}
                  onClick={() => void requestEmailChangeCode(pendingNewEmail)}
                >
                  {resendCooldownSeconds > 0 ? `Resend code (${resendCooldownSeconds}s)` : 'Resend code'}
                </Button>
                <Flex gap={2}>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={isEmailLoading}
                    onClick={() => {
                      setPendingNewEmail(null);
                      setEmailOtp([]);
                    }}
                  >
                    Back
                  </Button>
                  <Button type="submit" size="sm" loading={isEmailLoading}>
                    Verify &amp; update
                  </Button>
                </Flex>
              </Flex>
            </Stack>
          </Box>
        )}

        {showPasswordForm && hasPassword && (
          <Box mt={4} pt={4} borderTopWidth="1px" borderColor="border.muted" as="form" onSubmit={handlePasswordChange}>
            <Stack gap={3}>
              <Field.Root>
                <Field.Label>Current Password</Field.Label>
                <InputGroup startElement={<TbLock />} width="full">
                  <Input
                    type="password"
                    placeholder="Enter current password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    disabled={isPasswordLoading}
                  />
                </InputGroup>
              </Field.Root>
              <Field.Root>
                <Field.Label>New Password</Field.Label>
                <InputGroup startElement={<TbLock />} width="full">
                  <Input
                    type="password"
                    placeholder="Enter new password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={isPasswordLoading}
                  />
                </InputGroup>
                <Field.HelperText>Minimum 8 characters</Field.HelperText>
              </Field.Root>
              <Flex gap={2} justifyContent="flex-end">
                <Button size="sm" variant="ghost" onClick={() => setShowPasswordForm(false)}>
                  Cancel
                </Button>
                <Button type="submit" size="sm" loading={isPasswordLoading}>
                  Change Password
                </Button>
              </Flex>
            </Stack>
          </Box>
        )}
      </Card.Body>
    </Card.Root>
  );
};
