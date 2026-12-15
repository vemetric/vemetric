import { Badge, Box, Button, createListCollection, Flex, Icon, Select, Text, useSelectContext } from '@chakra-ui/react';
import {
  FUNNEL_CONVERSION_WINDOW_DATA,
  FUNNEL_CONVERSION_WINDOWS,
  type FunnelConversionWindow,
} from '@vemetric/common/funnel';
import { TbChevronDown, TbClock } from 'react-icons/tb';
import { MenuContent, MenuRadioItem, MenuRadioItemGroup, MenuRoot, MenuTrigger } from '@/components/ui/menu';
import { Tooltip } from '@/components/ui/tooltip';

const conversionWindowCollection = createListCollection({
  items: FUNNEL_CONVERSION_WINDOWS.map((value) => ({
    value,
    label: FUNNEL_CONVERSION_WINDOW_DATA[value].label,
  })),
});

const SelectValueText = () => {
  const select = useSelectContext();
  const items = select.selectedItems as Array<{ label: string }>;
  const label = items[0]?.label ?? '';

  return (
    <Select.ValueText placeholder="Select conversion window">
      <Flex align="center" gap={2}>
        <Icon as={TbClock} color="fg.muted" />
        {label}
      </Flex>
    </Select.ValueText>
  );
};

interface ConversionWindowSelectProps {
  value: FunnelConversionWindow;
  onChange: (value: FunnelConversionWindow) => void;
  disabled?: boolean;
}

export const ConversionWindowSelect = ({ value, onChange, disabled }: ConversionWindowSelectProps) => {
  return (
    <Select.Root
      size="sm"
      value={[value]}
      onValueChange={({ value: next }) => {
        if (next[0]) {
          onChange(next[0] as FunnelConversionWindow);
        }
      }}
      disabled={disabled}
      collection={conversionWindowCollection}
    >
      <Select.HiddenSelect />
      <Select.Control>
        <Select.Trigger>
          <SelectValueText />
        </Select.Trigger>
        <Select.IndicatorGroup>
          <Select.Indicator />
        </Select.IndicatorGroup>
      </Select.Control>
      <Select.Positioner>
        <Select.Content>
          {conversionWindowCollection.items.map((item) => (
            <Select.Item key={item.value} item={item}>
              {item.label}
              <Select.ItemIndicator />
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Positioner>
    </Select.Root>
  );
};

interface ConversionWindowOverrideMenuProps {
  value: FunnelConversionWindow;
  savedValue: FunnelConversionWindow;
  onChange: (value: FunnelConversionWindow) => void;
}

export const ConversionWindowOverrideMenu = ({ value, savedValue, onChange }: ConversionWindowOverrideMenuProps) => {
  const isOverridden = value !== savedValue;
  const label = FUNNEL_CONVERSION_WINDOW_DATA[value].label;

  return (
    <MenuRoot positioning={{ placement: 'bottom-end' }}>
      <Tooltip
        content={
          isOverridden
            ? `Temporary override (saved default: ${FUNNEL_CONVERSION_WINDOW_DATA[savedValue].label})`
            : 'Conversion window (max time from Step 1 to final step)'
        }
      >
        <Box display="inline-flex">
          <MenuTrigger asChild>
            <Button
              variant="surface"
              size={{ base: 'xs', md: 'sm' }}
              colorPalette={isOverridden ? 'purple' : undefined}
              px={2.5}
            >
              <Icon as={TbClock} />
              <Text>{label}</Text>
              <Icon as={TbChevronDown} opacity={0.7} />
            </Button>
          </MenuTrigger>
        </Box>
      </Tooltip>
      <MenuContent minW="190px">
        <MenuRadioItemGroup value={value} onValueChange={({ value: next }) => onChange(next as FunnelConversionWindow)}>
          {FUNNEL_CONVERSION_WINDOWS.map((windowKey) => (
            <MenuRadioItem key={windowKey} value={windowKey}>
              <Flex align="center" justify="space-between" w="100%" gap={3}>
                <Text>{FUNNEL_CONVERSION_WINDOW_DATA[windowKey].label}</Text>
                {windowKey === savedValue && (
                  <Badge size="xs" variant="subtle" colorPalette="gray">
                    Default
                  </Badge>
                )}
              </Flex>
            </MenuRadioItem>
          ))}
        </MenuRadioItemGroup>
      </MenuContent>
    </MenuRoot>
  );
};
