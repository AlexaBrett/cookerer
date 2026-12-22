import {
  Alert,
  Badge,
  Button,
  Drawer,
  Input,
  Modal,
  Paper,
  Popover,
  SegmentedControl,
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

// Accessible warm amber mapped to `yellow` (shade 6 #9A4608 clears WCAG AA on filled buttons & light badges)
const amber: MantineColorsTuple = [
  '#FFFBEB', '#FEF3C7', '#FDE68A', '#FCD34D', '#FBBF24',
  '#D97706', '#9A4608', '#7C3706', '#612B05', '#451A03',
];

const inputClassNames = {
  label: 'mb-1 text-xs font-semibold uppercase tracking-wider text-ink-muted',
  description: 'text-xs text-ink-muted',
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
  colors: { terracotta, sage, ink, yellow: amber },
  components: {
    Paper: Paper.extend({ defaultProps: { radius: 'lg' }, classNames: { root: 'border-border-warm' } }),
    Button: Button.extend({ defaultProps: { radius: 'md', fw: 600 } }),
    Badge: Badge.extend({ defaultProps: { radius: 'xl', tt: 'none', fw: 600 } }),
    Alert: Alert.extend({ defaultProps: { radius: 'md', variant: 'light' } }),
    InputWrapper: Input.Wrapper.extend({ classNames: inputClassNames }),
    SegmentedControl: SegmentedControl.extend({
      defaultProps: { radius: 'md' },
      classNames: { root: 'border border-border-warm bg-cream' },
    }),
    Popover: Popover.extend({ defaultProps: { shadow: 'md', radius: 'md', withArrow: true } }),
    Modal: Modal.extend({ defaultProps: { radius: 'lg', centered: true } }),
    Drawer: Drawer.extend({ defaultProps: { position: 'right' } }),
  },
});
