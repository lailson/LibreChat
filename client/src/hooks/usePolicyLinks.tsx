import { useNavigate } from 'react-router-dom';
import { Cookie } from 'lucide-react';
import { LinkIcon } from '@librechat/client';

import type { TStartupConfig } from 'librechat-data-provider';
import { useLocalize } from '~/hooks';

export interface PolicyLink {
  id: string;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}

const openExternal = (url: string, newTab: boolean) => {
  if (newTab) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  window.location.assign(url);
};

export default function usePolicyLinks(
  startupConfig: TStartupConfig | null | undefined,
): PolicyLink[] {
  const localize = useLocalize();
  const navigate = useNavigate();

  const privacy = startupConfig?.interface?.privacyPolicy;
  const terms = startupConfig?.interface?.termsOfService;

  const links: PolicyLink[] = [];

  if (privacy?.externalUrl != null) {
    links.push({
      id: 'privacy',
      label: localize('com_ui_privacy_policy'),
      icon: <LinkIcon aria-hidden="true" />,
      onClick: () => openExternal(privacy.externalUrl as string, privacy.openNewTab === true),
    });
  }

  if (terms?.externalUrl != null) {
    links.push({
      id: 'terms',
      label: localize('com_ui_terms_of_service'),
      icon: <LinkIcon aria-hidden="true" />,
      onClick: () => openExternal(terms.externalUrl as string, terms.openNewTab === true),
    });
  }

  links.push({
    id: 'cookies',
    label: localize('com_ui_cookies_policy'),
    icon: <Cookie className="size-4" aria-hidden="true" />,
    onClick: () => navigate('/policies/cookies'),
  });

  return links;
}
