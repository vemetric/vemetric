import { Section, Text } from '@react-email/components';
import { BaseTemplate, OtpCodeCard, textStyle } from './base-template';

interface Props {
  verificationCode: string;
}

export const EmailVerificationMail = ({ verificationCode }: Props) => {
  return (
    <BaseTemplate previewText="Hey, thanks for signing up for Vemetric!">
      <Section>
        <Text style={textStyle}>Hey, thanks for signing up for Vemetric!</Text>
        <Text style={textStyle}>
          Enter the code below to verify your email address and finish setting up your account:
        </Text>
        <OtpCodeCard code={verificationCode} />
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
