import { useEffect, useMemo, useRef } from 'react';
import {
  getModelParameterCapabilities,
  modelAllowsSampling,
  normalizeModelReasoningEffort,
} from 'librechat-data-provider';
import type { SettingDefinition, TConversation } from 'librechat-data-provider';
import { useLiveAnnouncer } from '~/Providers';
import { useLocalize } from '~/hooks';

/** Explain capability-hidden controls without changing their saved values. */
export default function Sampling({
  model,
  conversation,
  parameters,
}: {
  model?: string | null;
  conversation?: Partial<TConversation> | null;
  parameters: SettingDefinition[];
}) {
  const localize = useLocalize();
  const { announcePolite } = useLiveAnnouncer();
  const previous = useRef(new Set<string>());
  const capabilities = getModelParameterCapabilities(model);
  const savedEffort = parameters.some(({ key }) => key === 'reasoning_effort')
    ? conversation?.reasoning_effort
    : undefined;
  const effort =
    capabilities && savedEffort != null
      ? normalizeModelReasoningEffort(capabilities, savedEffort)
      : savedEffort;
  const hidden = useMemo(
    () =>
      parameters.filter(({ key }) => {
        if (!capabilities) return false;
        if (key === 'temperature') return !modelAllowsSampling(capabilities.temperature, effort);
        if (key === 'top_p' || key === 'topP')
          return !modelAllowsSampling(capabilities.topP, effort);
        return false;
      }),
    [parameters, capabilities, effort],
  );
  const notices = useMemo(
    () =>
      hidden.map(({ key, label }) => ({
        key,
        message: localize(
          (key === 'temperature' ? capabilities?.temperature : capabilities?.topP) ===
            'without-reasoning'
            ? 'com_ui_sampling_reasoning_unavailable'
            : 'com_ui_sampling_unavailable',
          { 0: localize(label as Parameters<typeof localize>[0]) },
        ),
      })),
    [hidden, capabilities, localize],
  );
  useEffect(() => {
    for (const { key, message } of notices) {
      if (previous.current.has(key) && conversation?.[key] != null) {
        announcePolite({ message, isStatus: true });
      }
    }
    previous.current = new Set(
      parameters
        .filter(({ key }) => !hidden.some((item) => item.key === key))
        .map(({ key }) => key),
    );
  }, [notices, hidden, parameters, conversation, announcePolite]);
  return (
    <>
      {notices.map(({ key, message }) => (
        <p key={key} className="col-span-full text-xs text-text-secondary">
          {message}
        </p>
      ))}
    </>
  );
}
