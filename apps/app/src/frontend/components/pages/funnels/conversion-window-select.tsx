import { Box, Button, Flex, Icon, Text } from '@chakra-ui/react';
import {
  DEFAULT_FUNNEL_CONVERSION_WINDOW,
  FUNNEL_CONVERSION_WINDOW_DATA,
  FUNNEL_CONVERSION_WINDOWS,
  type FunnelConversionWindow,
} from '@vemetric/common/funnel';
import { TbChevronDown } from 'react-icons/tb';
import { MenuContent, MenuRadioItem, MenuRadioItemGroup, MenuRoot, MenuTrigger } from '@/components/ui/menu';
import { Tooltip } from '@/components/ui/tooltip';

interface ConversionWindowInlineMenuProps {
  value: FunnelConversionWindow;
  onChange: (value: FunnelConversionWindow) => void;
}

export const ConversionWindowInlineMenu = ({ value, onChange }: ConversionWindowInlineMenuProps) => {
  const isRestricted = value !== DEFAULT_FUNNEL_CONVERSION_WINDOW;
  const inlineLabel = FUNNEL_CONVERSION_WINDOW_DATA[value].inlineLabel;

  return (
    <MenuRoot positioning={{ placement: 'bottom-start' }}>
      <Tooltip content="Maximum time allowed from Step 1 to the final step within the selected period">
        <Box display="inline-flex">
          <MenuTrigger asChild>
            <Button
              variant="surface"
              size="2xs"
              h="22px"
              px={2}
              gap={1}
              fontSize="xs"
              fontWeight="medium"
              colorPalette={isRestricted ? 'purple' : undefined}
            >
              <Text>{inlineLabel}</Text>
              <Icon as={TbChevronDown} boxSize="12px" opacity={0.7} />
            </Button>
          </MenuTrigger>
        </Box>
      </Tooltip>
      <MenuContent minW="175px">
        <MenuRadioItemGroup value={value} onValueChange={({ value: next }) => onChange(next as FunnelConversionWindow)}>
          {FUNNEL_CONVERSION_WINDOWS.map((windowKey) => (
            <MenuRadioItem key={windowKey} value={windowKey}>
              <Flex align="center" justify="space-between" w="100%" gap={3}>
                <Text>{FUNNEL_CONVERSION_WINDOW_DATA[windowKey].inlineLabel}</Text>
                {windowKey === DEFAULT_FUNNEL_CONVERSION_WINDOW && (
                  <Text fontSize="2xs" color="fg.muted">
                    Unlimited
                  </Text>
                )}
              </Flex>
            </MenuRadioItem>
          ))}
        </MenuRadioItemGroup>
      </MenuContent>
    </MenuRoot>
  );
};
