import {
  Card,
  Box,
  Button,
  Field,
  Input,
  Flex,
  Stack,
  Text,
  VStack,
  Switch,
  Link,
  AbsoluteCenter,
  Spinner,
  Icon,
} from '@chakra-ui/react';
import { Navigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import {
  TbDashboard,
  TbSettings,
  TbBrowserShare,
  TbLockX,
  TbKey,
  TbWorldQuestion,
  TbAlertTriangle,
} from 'react-icons/tb';
import { CardIcon } from '@/components/card-icon';
import { CodeBox } from '@/components/code-box';
import { InfoTip } from '@/components/info-tip';
import { LoadingImage } from '@/components/loading-image';
import { DeleteProjectDialog } from '@/components/pages/settings/project/delete-project-dialog';
import { ExcludedCountriesCard } from '@/components/pages/settings/project/excluded-countries-card';
import { ExcludedIpsCard } from '@/components/pages/settings/project/excluded-ips-card';
import { EmptyState, ErrorState } from '@/components/ui/empty-state';
import { InputGroup } from '@/components/ui/input-group';
import { toaster } from '@/components/ui/toaster';
import { useCurrentOrganization } from '@/hooks/use-current-organization';
import { authClient } from '@/utils/auth';
import { getFaviconUrl } from '@/utils/favicon';
import { trpc } from '@/utils/trpc';
import { getPublicDashboardUrl } from '@/utils/url';
import { InstallationCard } from './installation-card';
import { ResetProjectDataDialog } from './reset-project-data-dialog';

interface Props {
  projectId: string;
}

export const ProjectGeneralTab = (props: Props) => {
  const { projectId } = props;
  const [isLoading, setIsLoading] = useState(false);
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false);
  const [isResetDialogOpen, setIsResetDialogOpen] = useState(false);
  const { organizationId, isAdmin } = useCurrentOrganization();
  const { refetch: refetchAuth } = authClient.useSession();

  const {
    data: projectSettings,
    error,
    refetch,
    isLoading: isProjectSettingsLoading,
  } = trpc.projects.settings.useQuery({ projectId });

  const { mutate: editProject } = trpc.projects.edit.useMutation({
    onMutate: () => {
      setIsLoading(true);
    },
    onSuccess: async () => {
      await Promise.all([refetch(), refetchAuth()]);
      toaster.create({
        title: 'Project updated successfully',
        type: 'success',
      });
    },
    onError: (error) => {
      toaster.create({
        title: 'Error',
        description: error.message,
        type: 'error',
      });
    },
    onSettled: () => {
      setIsLoading(false);
    },
  });

  const { mutate: togglePublishDashboard, isLoading: isMutating } = trpc.projects.togglePublic.useMutation({
    onSuccess: async () => {
      await refetch();
    },
    onError: (error) => {
      toaster.create({
        title: 'Error',
        description: error.message,
        type: 'error',
      });
    },
  });

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    if (projectName.length < 2) {
      toaster.create({
        title: 'Error',
        description: 'Project name must be at least 2 characters long',
        type: 'error',
      });
      return;
    }

    editProject({
      projectId,
      name: projectName,
      domain,
    });
  };

  const [projectName, setProjectName] = useState(projectSettings?.name ?? '');
  const [domain, setDomain] = useState(projectSettings?.domain ?? '');

  useEffect(() => {
    setProjectName(projectSettings?.name ?? '');
  }, [projectSettings?.name]);

  useEffect(() => {
    setDomain(projectSettings?.domain ?? '');
  }, [projectSettings?.domain]);

  if (error) {
    if (error?.data?.httpStatus === 403) {
      return (
        <EmptyState
          icon={<TbLockX />}
          title="You don't have admin access to this project."
          description="The settings can only be accessed by admins."
        />
      );
    }

    return <ErrorState title="Error loading settings" />;
  }

  if (isProjectSettingsLoading) {
    return (
      <Box h="200px" pos="relative">
        <AbsoluteCenter>
          <Spinner />
        </AbsoluteCenter>
      </Box>
    );
  }

  if (!projectSettings) {
    return <Navigate to="/" />;
  }

  const publicDashboardUrl = getPublicDashboardUrl(projectSettings.domain);

  return (
    <Flex flexDir="column" gap={6}>
      <Card.Root>
        <Card.Header>
          <Flex align="center" gap={2}>
            <CardIcon>
              <TbSettings />
            </CardIcon>
            <Text fontWeight="semibold">General Settings</Text>
          </Flex>
        </Card.Header>
        <Card.Body p={4} pb={3}>
          <Stack gap="4" as="form" onSubmit={onSubmit}>
            <Field.Root>
              <Field.Label>Project Name</Field.Label>
              <InputGroup startElement={<TbDashboard />} width="full">
                <Input
                  placeholder="Wonka's Chocolate Factory"
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  disabled={isLoading}
                />
              </InputGroup>
            </Field.Root>
            <Field.Root>
              <Field.Label>
                Domain
                <InfoTip
                  content={
                    <>
                      <Text mb="2">
                        Be careful, changing the domain will result in a different url for your public dashboard (if
                        enabled).
                      </Text>
                      <Text>
                        If this domain is wrong, reports like top pages, referrers, and outbound links may look
                        inaccurate.
                      </Text>
                    </>
                  }
                  colorPalette="purple"
                />
              </Field.Label>
              <InputGroup
                startElement={
                  domain.length > 3 ? (
                    <LoadingImage boxSize="16px" src={getFaviconUrl(domain)} />
                  ) : (
                    <Icon as={TbWorldQuestion} boxSize="16px" color="#838383" />
                  )
                }
                width="full"
              >
                <Input
                  placeholder="example.com"
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  disabled={isLoading}
                />
              </InputGroup>
              <Field.HelperText>
                We suggest to use the root domain for your project, as Vemetric supports tracking across subdomains.
                (e.g. landing page on <code>example.com</code>, and your app on <code>dashboard.example.com</code>)
              </Field.HelperText>
            </Field.Root>
            <Field.Root>
              <Field.Label>Public Token</Field.Label>
              <CodeBox size="sm" startElement={<TbKey />}>
                {projectSettings.token}
              </CodeBox>
            </Field.Root>
            <Flex justifyContent="flex-end">
              <Button type="submit" size="sm" loading={isLoading}>
                Save
              </Button>
            </Flex>
          </Stack>
        </Card.Body>
      </Card.Root>
      {!projectSettings.isActive && <InstallationCard />}
      <Card.Root>
        <Card.Header>
          <Flex align="center" gap={2}>
            <CardIcon>
              <TbBrowserShare />
            </CardIcon>
            <Text fontWeight="semibold">Public Dashboard</Text>
          </Flex>
        </Card.Header>
        <Card.Body>
          <VStack align="stretch" mt={2}>
            <Switch.Root
              checked={projectSettings.publicDashboard}
              onCheckedChange={() => {
                togglePublishDashboard({
                  projectId,
                });
              }}
              disabled={isMutating}
            >
              <Switch.HiddenInput />
              <Switch.Control bg={projectSettings.publicDashboard ? 'green.500' : 'gray.emphasized'}>
                <Switch.Thumb bg="white" />
              </Switch.Control>
              <Switch.Label>Enable Public Access</Switch.Label>
            </Switch.Root>
            <Text fontSize="sm" color="fg.muted">
              When enabled, anyone with the link can view your dashboard.
            </Text>
            {projectSettings.publicDashboard && (
              <Box borderWidth={1} p={3} rounded="md" bg="bg.subtle" mt={2}>
                <Text fontSize="sm">Your public dashboard is available at:</Text>

                <Link
                  href={publicDashboardUrl}
                  fontWeight="medium"
                  color="blue.500"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {publicDashboardUrl}
                </Link>
              </Box>
            )}
          </VStack>
        </Card.Body>
      </Card.Root>
      <ExcludedIpsCard
        projectId={projectId}
        currentIp={projectSettings.currentIp}
        initialExcludedIps={projectSettings.excludedIps}
      />
      <ExcludedCountriesCard projectId={projectId} initialExcludedCountries={projectSettings.excludedCountries} />
      {projectSettings.isActive && <InstallationCard />}
      {isAdmin && (
        <>
          <Card.Root borderColor="red.muted" borderWidth={1}>
            <Card.Header>
              <Flex align="center" gap={2}>
                <CardIcon bg="red.subtle" color="red.600" borderColor="red.muted">
                  <TbAlertTriangle />
                </CardIcon>
                <Text fontWeight="semibold" color="red.600">
                  Danger Zone
                </Text>
              </Flex>
            </Card.Header>
            <Card.Body pt={4} flexDir="column" gap={3}>
              <Flex justify="space-between" align="center" gap={5} flexDir={{ base: 'column', md: 'row' }}>
                <Flex flexDirection="column" gap={1}>
                  <Text fontWeight="medium">Reset Data</Text>
                  <Text fontSize="sm" color="fg.muted">
                    This will permanently delete all the data associated with this project. Useful to clear data
                    collected during initial setup and testing. This action cannot be undone.
                  </Text>
                </Flex>
                <Button
                  colorPalette="red"
                  variant="outline"
                  minW="140px"
                  width={{ smDown: 'full' }}
                  onClick={() => setIsResetDialogOpen(true)}
                >
                  Reset Data
                </Button>
              </Flex>
              <Flex justify="space-between" align="center" gap={5} flexDir={{ base: 'column', md: 'row' }}>
                <Flex flexDirection="column" gap={1}>
                  <Text fontWeight="medium">Delete this project</Text>
                  <Text fontSize="sm" color="fg.muted">
                    This will permanently delete the project and all of its data. This action cannot be undone.
                  </Text>
                </Flex>
                <Button
                  colorPalette="red"
                  variant="outline"
                  minW="140px"
                  width={{ smDown: 'full' }}
                  onClick={() => setIsDeleteDialogOpen(true)}
                >
                  Delete Project
                </Button>
              </Flex>
            </Card.Body>
          </Card.Root>
          <DeleteProjectDialog
            organizationId={organizationId}
            projectId={projectId}
            projectName={projectSettings.name}
            projectDomain={projectSettings.domain}
            isOpen={isDeleteDialogOpen}
            onClose={() => setIsDeleteDialogOpen(false)}
          />
          <ResetProjectDataDialog
            organizationId={organizationId}
            projectId={projectId}
            projectName={projectSettings.name}
            isOpen={isResetDialogOpen}
            onClose={() => setIsResetDialogOpen(false)}
          />
        </>
      )}
    </Flex>
  );
};
