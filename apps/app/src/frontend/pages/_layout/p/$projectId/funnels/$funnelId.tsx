import {
  Box,
  Button,
  Card,
  Flex,
  Icon,
  IconButton,
  LinkOverlay,
  Skeleton,
  useBreakpointValue,
  Text,
} from '@chakra-ui/react';
import { createFileRoute, Link } from '@tanstack/react-router';
import { getTimespanRefetchInterval } from '@vemetric/common/charts/timespans';
import { filterConfigSchema } from '@vemetric/common/filters';
import {
  FUNNEL_CONVERSION_WINDOW_DATA,
  funnelConversionWindowSchema,
  normalizeFunnelConversionWindow,
  type FunnelConversionWindow,
} from '@vemetric/common/funnel';
import { AnimatePresence, motion } from 'motion/react';
import React, { useState } from 'react';
import { TbChartBarPopular, TbEdit, TbInfoCircle, TbTrash } from 'react-icons/tb';
import { z } from 'zod';
import { ConfirmPopover } from '@/components/confirm-popover';
import { CustomIconStyle } from '@/components/custom-icon-style';
import { FilterContainer } from '@/components/filter/filter-container';
import { FilterContextProvider } from '@/components/filter/filter-context';
import { FilterControls } from '@/components/filter/filter-controls';
import { FilterSkeletons } from '@/components/filter/filter-skeletons';
import { PageDotBackground } from '@/components/page-dot-background';
import { ActiveUsersButton } from '@/components/pages/funnels/active-users-button';
import { ConversionWindowOverrideMenu } from '@/components/pages/funnels/conversion-window-select';
import { FunnelDialog } from '@/components/pages/funnels/funnel-dialog';
import { FunnelSkeleton } from '@/components/pages/funnels/funnel-skeleton';
import { formatFunnelCohortDateRange } from '@/components/pages/funnels/funnel-utils';
import { HorizontalFunnel } from '@/components/pages/funnels/horizontal-funnel';
import { VerticalFunnel } from '@/components/pages/funnels/vertical-funnel';
import { TimespanSelect } from '@/components/timespan-select';
import { ErrorState } from '@/components/ui/empty-state';
import { useActiveUsersParam } from '@/hooks/use-activeusers-param';
import { useTimespanParam } from '@/hooks/use-timespan-param';
import { useSetBreadcrumbs, useSetDocsLink } from '@/stores/header-store';
import { timeSpanSearchMiddleware, timespanSearchSchema } from '@/utils/timespans';
import { trpc } from '@/utils/trpc';

const searchSchema = z.object({
  ...timespanSearchSchema.shape,
  u: z.boolean().optional(),
  f: filterConfigSchema,
  w: funnelConversionWindowSchema.optional().catch(undefined),
});

export const Route = createFileRoute('/_layout/p/$projectId/funnels/$funnelId')({
  validateSearch: searchSchema,
  search: {
    middlewares: [timeSpanSearchMiddleware],
  },
  component: RouteComponent,
});

function RouteComponent() {
  const navigate = Route.useNavigate();
  const { projectId, funnelId } = Route.useParams();
  const { f: filterConfig, w: conversionWindowOverride } = Route.useSearch();
  const { timespan, startDate, endDate } = useTimespanParam({ from: '/_layout/p/$projectId/funnels/$funnelId' });
  const { activeUsersVisible, setActiveUsersVisible } = useActiveUsersParam({
    from: '/_layout/p/$projectId/funnels/$funnelId',
  });
  const [horizontalFunnel, setHorizontalFunnel] = useState(true);
  const isMobile = useBreakpointValue({ base: true, md: false });

  const utils = trpc.useUtils();

  const { data: filterableData, isLoading: isFilterableDataLoading } = trpc.filters.getFilterableData.useQuery(
    {
      projectId,
      timespan,
      startDate,
      endDate,
    },
    {
      refetchInterval: getTimespanRefetchInterval(timespan),
    },
  );

  const {
    data: funnelData,
    isError: isFunnelError,
    isLoading: _isFunnelLoading,
    isPreviousData: isFunnelPreviousData,
  } = trpc.funnels.get.useQuery(
    {
      projectId,
      id: funnelId,
    },
    {
      keepPreviousData: true,
      refetchInterval: getTimespanRefetchInterval(timespan),
    },
  );
  const isFunnelLoading = _isFunnelLoading || !funnelData;

  const {
    data: funnelResults,
    isError: isResultsError,
    isLoading: _isResultsLoading,
    isPreviousData: isResultsPreviousData,
  } = trpc.funnels.getFunnelResults.useQuery(
    {
      projectId,
      timespan,
      startDate,
      endDate,
      id: funnelId,
      filterConfig,
      conversionWindow: conversionWindowOverride,
    },
    {
      keepPreviousData: true,
    },
  );
  const isResultsLoading = _isResultsLoading || !funnelResults;

  const savedConversionWindow = normalizeFunnelConversionWindow(funnelData?.funnel?.conversionWindow);
  const effectiveConversionWindow = conversionWindowOverride ?? savedConversionWindow;
  const handleConversionWindowChange = (nextWindow: FunnelConversionWindow) => {
    navigate({
      resetScroll: false,
      params: (prev) => prev,
      search: (prev) => ({
        ...prev,
        w: nextWindow === savedConversionWindow ? undefined : nextWindow,
      }),
    });
  };

  // merge steps and results data
  const funnelSteps = React.useMemo(() => {
    if (isFunnelLoading || isResultsLoading) {
      return null;
    }

    const results = funnelResults.funnelResults;
    const funnelStepsData = funnelData.funnel.steps as Array<{ name: string; [key: string]: any }>;
    const activeUsers = funnelResults.activeUsers || 0;

    // Create array with users count for each stage
    const stepResults = [];

    // First entry: total active users
    stepResults.push({ name: 'Active Users', users: activeUsers });

    // Add users for each completed step with custom names
    for (let i = 0; i < funnelStepsData.length; i++) {
      const stageResult = results[i];
      const stepData = funnelStepsData[i];
      const stepName = stepData?.name || `Step ${i + 1}`;
      stepResults.push({
        name: stepName,
        users: stageResult?.userCount || 0,
      });
    }

    return stepResults;
  }, [isFunnelLoading, isResultsLoading, funnelResults, funnelData]);

  const { mutate: deleteFunnel, isLoading: isFunnelDeleting } = trpc.funnels.delete.useMutation({
    onSuccess: async () => {
      await utils.funnels.list.refetch();
      navigate({
        to: '/p/$projectId/funnels',
        params: { projectId },
        search: { u: activeUsersVisible || undefined, f: filterConfig },
      });
    },
  });

  useSetBreadcrumbs([
    () => (
      <LinkOverlay asChild>
        <Link
          to="/p/$projectId/funnels"
          params={{ projectId }}
          search={{ u: activeUsersVisible || undefined, f: filterConfig }}
        >
          Funnels
        </Link>
      </LinkOverlay>
    ),
    () =>
      isFunnelLoading ? (
        <Skeleton w="100px" h="20px" rounded="md" />
      ) : (
        <Flex gap="1.5">
          {funnelData?.funnel?.icon && <CustomIconStyle>{funnelData?.funnel?.icon}</CustomIconStyle>}
          <Text>{funnelData?.funnel?.name || funnelId}</Text>
        </Flex>
      ),
  ]);
  useSetDocsLink('https://vemetric.com/docs/product-analytics/funnels');

  if (isFunnelError || isResultsError) {
    return (
      <>
        <PageDotBackground />
        <Flex justify="center">
          <Card.Root minW="400px">
            <ErrorState title="Error loading funnel data" />
          </Card.Root>
        </Flex>
      </>
    );
  }

  if (isFunnelLoading || isResultsLoading || !funnelSteps) {
    return (
      <>
        <PageDotBackground />
        <FunnelSkeleton />
      </>
    );
  }

  const firstStepName = funnelSteps[1]?.name || 'Step 1';
  const hasMultipleSteps = funnelSteps.length > 2;
  const cohortDateRange = funnelResults.period ? formatFunnelCohortDateRange(funnelResults.period, timespan) : '';
  const windowLabel = FUNNEL_CONVERSION_WINDOW_DATA[effectiveConversionWindow].label;

  return (
    <FilterContextProvider
      value={{
        pagePaths: filterableData?.pagePaths ?? [],
        origins: filterableData?.origins ?? [],
        eventNames: filterableData?.eventNames ?? [],
        countryCodes: filterableData?.countryCodes ?? [],
        cities: filterableData?.cities ?? [],
        referrers: filterableData?.referrers ?? [],
        referrerUrls: filterableData?.referrerUrls ?? [],
        utmCampaigns: filterableData?.utmCampaigns ?? [],
        utmContents: filterableData?.utmContents ?? [],
        utmMediums: filterableData?.utmMediums ?? [],
        utmSources: filterableData?.utmSources ?? [],
        utmTerms: filterableData?.utmTerms ?? [],
        browserNames: filterableData?.browserNames ?? [],
        deviceTypes: filterableData?.deviceTypes ?? [],
        osNames: filterableData?.osNames ?? [],
        funnels: filterableData?.funnels ?? [],
      }}
    >
      <PageDotBackground />
      <Box pos="relative" maxW="100%">
        {isFilterableDataLoading ? (
          <FilterSkeletons loading mb="6" />
        ) : (
          <>
            <Flex pos="relative" align="center" gap={2} zIndex="1" flexWrap="wrap">
              <ActiveUsersButton
                activeUsers={funnelResults.activeUsers || 0}
                activeUsersVisible={activeUsersVisible}
                setActiveUsersVisible={setActiveUsersVisible}
              />
              <Flex flexGrow={1} justify="center" align="center">
                {!isMobile && (
                  <Button variant="surface" size="xs" onClick={() => setHorizontalFunnel((value) => !value)}>
                    <Icon
                      as={TbChartBarPopular}
                      transform={horizontalFunnel ? 'scaleX(-1)' : 'scaleY(-1) rotate(90deg)'}
                    />{' '}
                    {horizontalFunnel ? 'Horizontal' : 'Vertical'}
                  </Button>
                )}
              </Flex>
              <Flex align="center" flexWrap="wrap" justify="flex-end" gap={[1.5, 3]} flexGrow={[1, 0]}>
                <FilterControls from="/p/$projectId/funnels/$funnelId" filterConfig={filterConfig} />
                <Box w="1px" h="26px" bg="gray.muted" />
                <Flex align="center" gap={2.5}>
                  <FunnelDialog funnelId={funnelId}>
                    <IconButton variant="surface" size="xs">
                      <Icon as={TbEdit} />
                    </IconButton>
                  </FunnelDialog>
                  <ConfirmPopover
                    text="Do you really want to delete this funnel?"
                    onConfirm={() => deleteFunnel({ projectId, id: funnelId })}
                    isLoading={isFunnelDeleting}
                  >
                    <IconButton variant="surface" size="xs" color="red.fg">
                      <Icon as={TbTrash} />
                    </IconButton>
                  </ConfirmPopover>
                </Flex>
                <Box w="1px" h="26px" bg="gray.muted" />
                <ConversionWindowOverrideMenu
                  value={effectiveConversionWindow}
                  savedValue={savedConversionWindow}
                  onChange={handleConversionWindowChange}
                />
                <TimespanSelect from="/_layout/p/$projectId/funnels/$funnelId" />
              </Flex>
            </Flex>
            <Box my={3}>
              <FilterContainer filterConfig={filterConfig} from="/p/$projectId/funnels/$funnelId" />
            </Box>
            {cohortDateRange && (
              <Flex align="center" gap={1.5} mb={4} color="fg.muted" fontSize="xs">
                <Icon as={TbInfoCircle} flexShrink={0} />
                <Text>
                  Users who completed{' '}
                  <Text as="span" fontWeight="medium" color="fg">
                    {firstStepName}
                  </Text>{' '}
                  between{' '}
                  <Text as="span" fontWeight="medium" color="fg">
                    {cohortDateRange}
                  </Text>
                  {hasMultipleSteps ? (
                    effectiveConversionWindow === 'unlimited' ? (
                      <>
                        {' '}
                        and converted at{' '}
                        <Text as="span" fontWeight="medium" color="fg">
                          any time
                        </Text>
                        .
                      </>
                    ) : (
                      <>
                        {' '}
                        and converted within{' '}
                        <Text as="span" fontWeight="medium" color="fg">
                          {windowLabel}
                        </Text>
                        .
                      </>
                    )
                  ) : (
                    '.'
                  )}
                </Text>
              </Flex>
            )}
          </>
        )}
        <AnimatePresence mode="popLayout" initial={false}>
          {horizontalFunnel && !isMobile ? (
            <motion.div
              key="horizontal-funnel"
              initial={{ opacity: 0, y: -50 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 50 }}
              transition={{ duration: 0.2 }}
            >
              <HorizontalFunnel
                funnelSteps={funnelSteps}
                activeUsersVisible={activeUsersVisible}
                projectId={projectId}
                funnelId={funnelId}
                timespan={timespan}
                startDate={startDate}
                endDate={endDate}
                filterConfig={filterConfig}
              />
            </motion.div>
          ) : (
            <motion.div
              key="vertical-funnel"
              initial={{ opacity: 0, y: -50 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 50 }}
              transition={{ duration: 0.2 }}
            >
              <VerticalFunnel
                funnelSteps={funnelSteps}
                activeUsersVisible={activeUsersVisible}
                projectId={projectId}
                funnelId={funnelId}
                timespan={timespan}
                startDate={startDate}
                endDate={endDate}
                filterConfig={filterConfig}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </Box>

      {(isFunnelPreviousData || isResultsPreviousData) && (
        <Box pos="absolute" inset="0" opacity="0.8" zIndex="docked">
          <Skeleton pos="absolute" inset="0" rounded="md" />
        </Box>
      )}
    </FilterContextProvider>
  );
}
