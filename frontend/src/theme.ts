import {
  Alert,
  Badge,
  Button,
  Drawer,
  HoverCard,
  Modal,
  NativeSelect,
  Paper,
  PasswordInput,
  SegmentedControl,
  Textarea,
  TextInput,
  createTheme,
  type MantineColorsTuple,
} from '@mantine/core';

const terracotta: MantineColorsTuple = [
  '#FDF1EE', '#FBE4DF', '#F5C4B9', '#EE9E8D', '#E67A63',
  '#DC644B', '#C8553D', '#A9422D', '#8F3523', '#732A1C',
];

const sage: MantineColorsTuple = [
  '#EFF5F2', '#E1EDE7', '#C2DBD0', '#9EC4B4', '#79AB97',
  '#598B76', '#3D6B56', '#2E5443', '#25493A', '#1B372B',
];

const ink: MantineColorsTuple = [
  '#FAF7F2', '#F2ECE3', '#E5DDD2', '#D8CEC0', '#C8BEB0',
  '#9E9388', '#6B6056', '#4E453E', '#332D28', '#1F1B18',
];

const inputDefaults = {
  radius: 'md' as const,
  classNames: {
    label: 'mb-1 text-xs font-semibold uppercase tracking-wider text-ink-muted',
    input: 'border-border-warm bg-cream text-ink focus:border-terracotta focus:bg-white',
    description: 'text-xs text-ink-muted',
  },
};

export const theme = createTheme({
  primaryColor: 'terracotta',
  primaryShade: 6,
  fontFamily: '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontFamilyMonospace: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
  headings: {
    fontFamily: '"Fraunces", Georgia, Cambria, "Times New Roman", serif',
  },
  defaultRadius: 'md',
  colors: { terracotta, sage, ink },
  components: {
    Paper: Paper.extend({ defaultProps: { radius: 'lg' }, classNames: { root: 'border-border-warm' } }),
    Button: Button.extend({ defaultProps: { radius: 'md', fw: 600 } }),
    Badge: Badge.extend({ defaultProps: { radius: 'xl', tt: 'none', fw: 600 } }),
    Alert: Alert.extend({ defaultProps: { radius: 'md', variant: 'light' } }),
    TextInput: TextInput.extend({ defaultProps: inputDefaults }),
    PasswordInput: PasswordInput.extend({ defaultProps: inputDefaults }),
    Textarea: Textarea.extend({ defaultProps: inputDefaults }),
    NativeSelect: NativeSelect.extend({ defaultProps: inputDefaults }),
    SegmentedControl: SegmentedControl.extend({
      defaultProps: { radius: 'md' },
      classNames: { root: 'border border-border-warm bg-cream' },
    }),
    HoverCard: HoverCard.extend({ defaultProps: { shadow: 'md', radius: 'md', withArrow: true } }),
    Modal: Modal.extend({ defaultProps: { radius: 'lg', centered: true } }),
    Drawer: Drawer.extend({ defaultProps: { position: 'right' } }),
  },
});
