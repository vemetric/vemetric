import { Section, Text } from '@react-email/components';
import { BaseTemplate, textStyle } from './base-template';

interface Props {
  verificationCode: string;
}

const codeStyle = {
  margin: '18px 0',
  borderRadius: '8px',
  border: '1px solid #e2e8f0',
  backgroundColor: '#f8fafc',
  padding: '12px 16px',
  letterSpacing: '6px',
  fontSize: '30px',
  fontWeight: '700',
  textAlign: 'center' as const,
  color: '#1a202c',
};

export const EmailVerificationMail = ({ verificationCode }: Props) => {
  return (
    <BaseTemplate previewText="Hey, thanks for signing up for Vemetric!">
      <Section>
        <Text style={textStyle}>Hey, thanks for signing up for Vemetric!</Text>
        <Text style={textStyle}>Please verify your email address by entering this 6-digit code:</Text>
        <Text style={codeStyle}>{verificationCode}</Text>
        <Text style={textStyle}>This code expires in 10 minutes.</Text>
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
