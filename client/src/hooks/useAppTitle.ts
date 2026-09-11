import { useGetStartupConfig } from '~/data-provider';

/** Resolved brand/app title: startup config → build-time env → 'LabsChat' fallback. */
export default function useAppTitle(): string {
  const { data: startupConfig } = useGetStartupConfig();
  return startupConfig?.appTitle ?? import.meta.env.VITE_APP_TITLE ?? 'LabsChat';
}
