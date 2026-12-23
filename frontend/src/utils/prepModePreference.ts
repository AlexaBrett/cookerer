import { useLocalStorage } from '@mantine/hooks';

export function useMiseEnPlacePreference(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useLocalStorage<boolean>({
    key: 'cookerer:mise-en-place-enabled',
    defaultValue: true,
    getInitialValueInEffect: false,
    serialize: (val) => (val ? 'true' : 'false'),
    deserialize: (raw) => raw !== 'false',
  });
  return [enabled, setEnabled];
}
