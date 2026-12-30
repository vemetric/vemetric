import { Box, Button, Flex, Icon, Tag, Text } from '@chakra-ui/react';
import type { IFirstVisitFilter, IListFilter, IStringFilter } from '@vemetric/common/filters';
import { getReferrerTypeLabel } from '@vemetric/common/sources';
import { Fragment } from 'react';
import { TbCircleDashedNumber0, TbFlag } from 'react-icons/tb';
import { ReferrerTypeIcon } from '@/components/referrer-icon';
import { Tooltip } from '@/components/ui/tooltip';
import { FilterButton } from '../filter-button';
import { FirstVisitFilterForm, FirstVisitFilterTitle } from '../filter-forms/first-visit-filter-form';

interface Props {
  filter: IFirstVisitFilter;
  onChange: (filter: IFirstVisitFilter) => void;
  onDelete: () => void;
}

type DisplayEntry =
  | { kind: 'string'; label: string; filter: IStringFilter }
  | { kind: 'referrerType'; label: string; filter: IListFilter };

function getPrimaryDisplayEntry(filter: IFirstVisitFilter): DisplayEntry {
  const stringCandidates: Array<{ label: string; subfilter?: IStringFilter }> = [
    { label: 'First Visit Path', subfilter: filter.pathFilter },
    { label: 'First Visit Origin', subfilter: filter.originFilter },
    { label: 'First Visit Referrer', subfilter: filter.referrerFilter },
    { label: 'First Visit Ref. URL', subfilter: filter.referrerUrlFilter },
  ];

  for (const { label, subfilter } of stringCandidates) {
    if (subfilter && subfilter.operator !== 'any') {
      return { kind: 'string', label, filter: subfilter };
    }
  }

  if (filter.referrerTypeFilter && filter.referrerTypeFilter.operator !== 'any') {
    return { kind: 'referrerType', label: 'First Visit Ref. Type', filter: filter.referrerTypeFilter };
  }

  const utmCandidates: Array<{ label: string; subfilter?: IStringFilter }> = [
    { label: 'First Visit UTM Source', subfilter: filter.utmSourceFilter },
    { label: 'First Visit UTM Medium', subfilter: filter.utmMediumFilter },
    { label: 'First Visit UTM Campaign', subfilter: filter.utmCampaignFilter },
    { label: 'First Visit UTM Content', subfilter: filter.utmContentFilter },
    { label: 'First Visit UTM Term', subfilter: filter.utmTermFilter },
  ];

  for (const { label, subfilter } of utmCandidates) {
    if (subfilter && subfilter.operator !== 'any') {
      return { kind: 'string', label, filter: subfilter };
    }
  }

  return {
    kind: 'string',
    label: 'First Visit',
    filter: { value: '', operator: 'any' },
  };
}

export const FirstVisitFilterButton = ({ filter, onChange, onDelete }: Props) => {
  const popoverContent = (
    <Box>
      <Flex
        align="center"
        fontWeight="semibold"
        fontSize="md"
        gap={1}
        p={2}
        borderBottom="1px solid"
        borderColor="border.emphasized/60"
        mb={1}
      >
        <Flex justify="space-between" w="100%">
          <Flex align="center" gap={1.5}>
            <FirstVisitFilterTitle />
          </Flex>
          <Button size="2xs" variant="ghost" rounded="sm" colorPalette="red" onClick={onDelete}>
            Delete
          </Button>
        </Flex>
      </Flex>
      <FirstVisitFilterForm filter={filter} onSubmit={onChange} buttonText="Save" />
    </Box>
  );

  const display = getPrimaryDisplayEntry(filter);

  return (
    <FilterButton filter={filter} popoverContent={popoverContent} onDelete={onDelete}>
      <Flex align="center" gap={1.5}>
        <Flex align="center" fontWeight="medium" gap={1}>
          <TbFlag />
          <Text whiteSpace="nowrap">{display.label}</Text>
        </Flex>
        <Text fontSize="xs" fontWeight="medium">
          {display.filter.operator}
        </Text>
        {display.kind === 'string' && display.filter.operator !== 'any' && (
          <Text fontWeight="medium" maxW="100px" truncate>
            {display.filter.value}
          </Text>
        )}
        {display.kind === 'referrerType' && display.filter.operator !== 'any' && (
          <Flex align="center" gap={0} flexWrap="wrap">
            {display.filter.value.length > 0 ? (
              display.filter.value.slice(0, 3).map((type, index) => (
                <Fragment key={type}>
                  {index > 0 && <>,&nbsp;</>}
                  <Tooltip content={getReferrerTypeLabel(type)}>
                    <Tag.Root p="0.5">
                      <Tag.Label>
                        <ReferrerTypeIcon referrerType={type} />
                      </Tag.Label>
                    </Tag.Root>
                  </Tooltip>
                </Fragment>
              ))
            ) : (
              <Icon as={TbCircleDashedNumber0} color="fg.muted" />
            )}
            {display.filter.value.length > 3 && (
              <Text fontSize="xs" fontWeight="medium">
                , ...
              </Text>
            )}
          </Flex>
        )}
      </Flex>
    </FilterButton>
  );
};
