import { Section, Text } from '@react-email/components';
import { BaseTemplate, textStyle } from './base-template';

interface Props {
  verificationCode: string;
}

const codeCardStyle = {
  margin: '24px 0',
  borderRadius: '12px',
  border: '1px solid #e4dcff',
  backgroundColor: '#f7f5ff',
  padding: '24px 20px',
  textAlign: 'center' as const,
};

const codeLabelStyle = {
  margin: '0 0 10px 0',
  fontSize: '11px',
  fontWeight: '600',
  letterSpacing: '1.5px',
  textTransform: 'uppercase' as const,
  color: '#6d4aff',
  lineHeight: '16px',
};

const codeStyle = {
  margin: '0',
  paddingLeft: '10px',
  fontFamily: "'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, Courier, monospace",
  fontSize: '36px',
  lineHeight: '44px',
  fontWeight: '700',
  letterSpacing: '10px',
  color: '#1a1625',
  textAlign: 'center' as const,
};

const codeHintStyle = {
  margin: '12px 0 0 0',
  fontSize: '13px',
  lineHeight: '18px',
  color: '#6b7280',
};

export const EmailVerificationMail = ({ verificationCode }: Props) => {
  return (
    <BaseTemplate previewText="Hey, thanks for signing up for Vemetric!">
      <Section>
        <Text style={textStyle}>Hey, thanks for signing up for Vemetric!</Text>
        <Text style={textStyle}>
          Enter the code below to verify your email address and finish setting up your account:
        </Text>
        <Section style={codeCardStyle}>
          <Text style={codeLabelStyle}>Verification code</Text>
          <Text style={codeStyle}>{verificationCode}</Text>
          <Text style={codeHintStyle}>Expires in 10 minutes</Text>
        </Section>
        <Text style={textStyle}>
          I hope that the onboarding process is clear and easy to follow, but please don&apos;t hesitate to reach out if
          you have any questions.
        </Text>
      </Section>
    </BaseTemplate>
  );
};

EmailVerificationMail.PreviewProps = {
  verificationCode: '123456',
} as Props;

export default EmailVerificationMail;
