import { Queue } from 'bullmq';
import { z } from 'zod';
import { updateUserQueueName } from './queue-names';
import { defaultQueueConnection } from './queue-utils';

const optionalField = <T extends z.ZodType>(schema: T) =>
  schema
    .nullable()
    .transform((value) => value ?? undefined)
    .optional();

export const updateUserDataModel = z.object({
  set: optionalField(z.record(z.string(), z.any())),
  setOnce: optionalField(z.record(z.string(), z.any())),
  unset: optionalField(z.array(z.string())),
});
export type UpdateUserDataModel = z.infer<typeof updateUserDataModel>;

export interface UpdateUserQueueProps {
  projectId: string;
  userId: string;
  updatedAt: string;
  displayName?: string;
  avatarUrl?: string;
  data?: UpdateUserDataModel;
}

export const updateUserQueue = new Queue<UpdateUserQueueProps>(updateUserQueueName, {
  connection: defaultQueueConnection,
});
