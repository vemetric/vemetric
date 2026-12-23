import { Span } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { useNow } from '@/hooks/use-now';
import { dateTimeFormatter } from '@/utils/date-time-formatter';

interface Props {
  value: string | Date;
  active?: boolean;
  format?: 'distance' | 'duration';
  suffix?: ReactNode;
}

export const LiveTimeAgo = ({
  value,
  active = true,
  format = 'distance',
  suffix = <Span hideBelow="md">ago</Span>,
}: Props) => {
  const currentNow = useNow(active);
  const formattedTime =
    format === 'duration'
      ? dateTimeFormatter.formatDurationBetween(value, new Date(currentNow))
      : dateTimeFormatter.formatDistance(value, new Date(currentNow), true);

  return (
    <>
      {formattedTime}
      {suffix && <> {suffix}</>}
    </>
  );
};
