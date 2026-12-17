import { Button, createListCollection, Flex, Grid, Icon, Tag, Text } from '@chakra-ui/react';
import type { IFirstVisitFilter } from '@vemetric/common/filters';
import { getReferrerTypeLabel, REFERRER_TYPE_DESCRIPTIONS } from '@vemetric/common/sources';
import { produce } from 'immer';
import { useState } from 'react';
import { TbChevronDown, TbChevronRight, TbFlag } from 'react-icons/tb';
import { ReferrerTypeIcon } from '@/components/referrer-icon';
import { REFERRER_TYPES } from '@/consts/referrer-types';
import { useFilterContext } from '../filter-context';
import { ListFilterRow } from '../filter-rows/list-filter-row';
import { StringFilterRow } from '../filter-rows/string/string-filter-row';

export const FirstVisitFilterTitle = () => (
  <>
    <TbFlag />
    First Visit Filter
  </>
);

interface Props {
  filter?: IFirstVisitFilter;
  onSubmit: (filter: IFirstVisitFilter) => void;
  buttonText: string;
}

const hasActiveUtmFilter = (filter?: IFirstVisitFilter) =>
  Boolean(
    (filter?.utmSourceFilter && filter.utmSourceFilter.operator !== 'any') ||
    (filter?.utmMediumFilter && filter.utmMediumFilter.operator !== 'any') ||
    (filter?.utmCampaignFilter && filter.utmCampaignFilter.operator !== 'any') ||
    (filter?.utmContentFilter && filter.utmContentFilter.operator !== 'any') ||
    (filter?.utmTermFilter && filter.utmTermFilter.operator !== 'any'),
  );

export const FirstVisitFilterForm = ({ filter: _filter, onSubmit, buttonText }: Props) => {
  const { pagePaths, origins, referrers, referrerUrls, utmCampaigns, utmContents, utmMediums, utmSources, utmTerms } =
    useFilterContext();

  const [filter, setFilter] = useState<IFirstVisitFilter>(
    _filter ?? {
      type: 'firstVisit',
      pathFilter: { value: '', operator: 'is' },
    },
  );
  const [showUtmFields, setShowUtmFields] = useState(() => hasActiveUtmFilter(_filter));

  const {
    pathFilter = { value: '', operator: 'any' },
    originFilter = { value: '', operator: 'any' },
    referrerFilter = { value: '', operator: 'any' },
    referrerUrlFilter = { value: '', operator: 'any' },
    referrerTypeFilter = { value: [], operator: 'any' },
    utmSourceFilter = { value: '', operator: 'any' },
    utmMediumFilter = { value: '', operator: 'any' },
    utmCampaignFilter = { value: '', operator: 'any' },
    utmContentFilter = { value: '', operator: 'any' },
    utmTermFilter = { value: '', operator: 'any' },
  } = filter;

  return (
    <Flex
      as="form"
      p={2}
      flexDir="column"
      gap={2}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(filter);
      }}
    >
      <Text fontSize="xs" color="fg.muted" px={2}>
        Matches identified users by their first visit ever, and anonymous users by their first visit in this timeframe.
      </Text>
      <Grid gridTemplateColumns="72px auto 1fr" gap={2} px={2} py={1} alignItems="center">
        <StringFilterRow
          label="Path"
          values={pagePaths}
          filter={pathFilter}
          onChange={(newFilter) => {
            setFilter(
              produce(filter, (draft) => {
                draft.pathFilter = newFilter;
              }),
            );
          }}
        />
        <StringFilterRow
          label="Origin"
          values={origins}
          filter={originFilter}
          onChange={(newFilter) => {
            setFilter(
              produce(filter, (draft) => {
                draft.originFilter = newFilter;
              }),
            );
          }}
        />
        <StringFilterRow
          label="Referrer"
          values={referrers}
          filter={referrerFilter}
          onChange={(newFilter) => {
            setFilter(
              produce(filter, (draft) => {
                draft.referrerFilter = newFilter;
              }),
            );
          }}
        />
        <StringFilterRow
          label="Ref. URL"
          values={referrerUrls}
          filter={referrerUrlFilter}
          onChange={(newFilter) => {
            setFilter(
              produce(filter, (draft) => {
                draft.referrerUrlFilter = newFilter;
              }),
            );
          }}
        />
        <ListFilterRow
          label="Ref. Type"
          filter={referrerTypeFilter}
          values={createListCollection({
            items: REFERRER_TYPES.map((type) => ({
              label: (
                <Tag.Root title={REFERRER_TYPE_DESCRIPTIONS[type]}>
                  <Tag.Label display="flex" gap={1} alignItems="center">
                    <ReferrerTypeIcon referrerType={type} />
                    <Text>{getReferrerTypeLabel(type)}</Text>
                  </Tag.Label>
                </Tag.Root>
              ),
              value: type,
            })),
            itemToString: (item) => item.value,
            itemToValue: (item) => item.value,
          })}
          onChange={(newFilter) => {
            setFilter(
              produce(filter, (draft) => {
                draft.referrerTypeFilter = newFilter;
              }),
            );
          }}
        />
      </Grid>

      <Flex px={1}>
        <Button
          type="button"
          variant="ghost"
          size="2xs"
          color="fg.muted"
          onClick={() => setShowUtmFields((prev) => !prev)}
        >
          <Icon as={showUtmFields ? TbChevronDown : TbChevronRight} />
          UTM Tags
        </Button>
      </Flex>

      {showUtmFields && (
        <Grid gridTemplateColumns="72px auto 1fr" gap={2} px={2} pb={1} alignItems="center">
          <StringFilterRow
            label="Source"
            values={utmSources}
            filter={utmSourceFilter}
            onChange={(newFilter) => {
              setFilter(
                produce(filter, (draft) => {
                  draft.utmSourceFilter = newFilter;
                }),
              );
            }}
          />
          <StringFilterRow
            label="Medium"
            values={utmMediums}
            filter={utmMediumFilter}
            onChange={(newFilter) => {
              setFilter(
                produce(filter, (draft) => {
                  draft.utmMediumFilter = newFilter;
                }),
              );
            }}
          />
          <StringFilterRow
            label="Campaign"
            values={utmCampaigns}
            filter={utmCampaignFilter}
            onChange={(newFilter) => {
              setFilter(
                produce(filter, (draft) => {
                  draft.utmCampaignFilter = newFilter;
                }),
              );
            }}
          />
          <StringFilterRow
            label="Content"
            values={utmContents}
            filter={utmContentFilter}
            onChange={(newFilter) => {
              setFilter(
                produce(filter, (draft) => {
                  draft.utmContentFilter = newFilter;
                }),
              );
            }}
          />
          <StringFilterRow
            label="Term"
            values={utmTerms}
            filter={utmTermFilter}
            onChange={(newFilter) => {
              setFilter(
                produce(filter, (draft) => {
                  draft.utmTermFilter = newFilter;
                }),
              );
            }}
          />
        </Grid>
      )}

      <Flex justify="flex-end">
        <Button type="submit" size="2xs" rounded="sm">
          {buttonText}
        </Button>
      </Flex>
    </Flex>
  );
};
