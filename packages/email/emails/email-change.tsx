import { Section, Text } from '@react-email/components';
import { BaseTemplate, OtpCodeCard, textStyle } from './base-template';

interface Props {
  verificationCode: string;
}

export const EmailChangeMail = ({ verificationCode }: Props) => {
  return (
    <BaseTemplate previewText="Hey, please confirm your new email address.">
      <Section>
        <Text style={textStyle}>Hey, enter the code below to verify your new email address:</Text>
        <OtpCodeCard code={verificationCode} />
        <Text style={textStyle}>
          Please don&apos;t hesitate to reach out if something is unclear or you have any questions.
        </Text>
        <Text style={textStyle}>If you didn&apos;t request this change, you can safely ignore this email.</Text>
      </Section>
    </BaseTemplate>
  );
};

EmailChangeMail.PreviewProps = {
  verificationCode: '123456',
} as Props;

export default EmailChangeMail;
