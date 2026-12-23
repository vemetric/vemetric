import { createProjectDeletionToken } from '@vemetric/common/email-token';
import { getVemetricUrl } from '@vemetric/common/env';
import { sendTransactionalMail, type TemplateData, type TemplateName } from '@vemetric/email/transactional';
import { logger } from './backend-logger';

async function sendTransactionalMailOrThrow<T extends TemplateName>(userEmail: string, templateData: TemplateData<T>) {
  const result = await sendTransactionalMail(userEmail, templateData);

  if (!result.success) {
    logger.error(
      {
        template: templateData.template,
        errorCode: result.response.ErrorCode,
        message: result.response.Message,
        messageId: result.response.MessageID,
      },
      'Failed to send transactional email',
    );
    throw new Error(`Failed to send ${templateData.template} email: ${result.response.Message}`);
  }

  logger.info(
    {
      template: templateData.template,
      messageId: result.response.MessageID,
    },
    'Transactional email sent',
  );
}

export async function sendEmailVerificationOtp(userEmail: string, verificationCode: string) {
  await sendTransactionalMailOrThrow(userEmail, {
    template: 'emailVerification',
    props: {
      verificationCode,
    },
  });
}

export async function sendEmailChangeVerificationLink(userEmail: string, url: string) {
  const verificationLink = url.replace('callbackURL=/', `callbackURL=${getVemetricUrl('app')}/`);

  await sendTransactionalMailOrThrow(userEmail, {
    template: 'emailChange',
    props: {
      verificationLink,
    },
  });
}

export async function sendPasswordResetLink(userEmail: string, userFirstName: string, url: string) {
  await sendTransactionalMailOrThrow(userEmail, {
    template: 'passwordReset',
    props: {
      firstName: userFirstName,
      resetLink: url,
    },
  });
}

export async function sendProjectDeletionConfirmation(
  userEmail: string,
  userName: string,
  projectId: string,
  projectName: string,
  projectDomain: string,
  userId: string,
) {
  const token = createProjectDeletionToken(projectId, userId);
  const confirmationLink = `${getVemetricUrl('app')}/_api/email/confirm-project-deletion?token=${encodeURIComponent(token)}`;

  await sendTransactionalMailOrThrow(userEmail, {
    template: 'projectDeletion',
    props: {
      userName,
      projectName,
      projectDomain,
      confirmationLink,
    },
  });
}
