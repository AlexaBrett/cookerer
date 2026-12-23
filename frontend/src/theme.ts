import { createTheme, type CSSVariablesResolver, type MantineColorsTuple } from '@mantine/core';

const terracotta: MantineColorsTuple = [
  '#FDF1EE', '#FBE4DF', '#F5C4B9', '#EE9E8D', '#E67A63',
  '#DC644B', '#B0432B', '#993924', '#822F1E', '#662417',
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

// Accessible rose-red mapped to `red` (shade 6 #BE123C: 6.29:1 vs #FFF, 4.96:1 light/cream)
const red: MantineColorsTuple = [
  '#FFF1F2', '#FFE4E6', '#FECDD3', '#FDA4AF', '#FB7185',
  '#F43F5E', '#BE123C', '#9F1239', '#881337', '#4C0519',
];

// Accessible emerald-teal mapped to `teal` (shade 6 #046C4E: 6.44:1 vs #FFF, 5.21:1 light/cream)
const teal: MantineColorsTuple = [
  '#ECFDF5', '#D1FAE5', '#A7F3D0', '#6EE7B7', '#34D399',
  '#10B981', '#046C4E', '#03543F', '#014737', '#013529',
];

export const FIELD_LABEL_CLS = 'text-xs font-semibold uppercase tracking-wider text-ink-muted';

const inputClassNames = {
  label: `mb-1 ${FIELD_LABEL_CLS}`,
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
  colors: { terracotta, sage, ink, yellow: amber, red, teal },
  components: {
    Paper: { defaultProps: { radius: 'lg' } },
    Button: { defaultProps: { radius: 'md', fw: 600 } },
    Badge: { defaultProps: { radius: 'xl', tt: 'none', fw: 600 } },
    Alert: { defaultProps: { radius: 'md', variant: 'light' } },
    InputWrapper: { classNames: inputClassNames },
    SegmentedControl: { defaultProps: { radius: 'md' } },
    Popover: { defaultProps: { shadow: 'md', radius: 'md', withArrow: true } },
    Modal: { defaultProps: { radius: 'lg', centered: true, closeButtonProps: { 'aria-label': 'Close' } } },
    Drawer: { defaultProps: { position: 'right', closeButtonProps: { 'aria-label': 'Close' } } },
  },
});

export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    '--mantine-color-terracotta-light-color': 'var(--mantine-color-terracotta-7)',
  },
  dark: {},
});
