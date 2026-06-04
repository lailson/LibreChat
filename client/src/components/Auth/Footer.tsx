import * as Ariakit from '@ariakit/react';
import { useNavigate } from 'react-router-dom';
import { useState, useContext } from 'react';
import { Menu, Sun, Moon, Monitor, Cookie } from 'lucide-react';
import { DropdownPopup, LinkIcon, ThemeContext } from '@librechat/client';
import { TStartupConfig } from 'librechat-data-provider';
import type { MenuItemProps } from '~/common';
import { useLocalize } from '~/hooks';
import { cn } from '~/utils';

const themeOptions = [
  { value: 'system', label: 'com_nav_theme_system', icon: Monitor },
  { value: 'light', label: 'com_nav_theme_light', icon: Sun },
  { value: 'dark', label: 'com_nav_theme_dark', icon: Moon },
] as const;

const openExternal = (url: string, newTab: boolean) => {
  if (newTab) {
    window.open(url, '_blank', 'noopener,noreferrer');
    return;
  }
  window.location.assign(url);
};

function Footer({ startupConfig }: { startupConfig: TStartupConfig | null | undefined }) {
  const localize = useLocalize();
  const navigate = useNavigate();
  const { theme, setTheme } = useContext(ThemeContext);
  const [isOpen, setIsOpen] = useState(false);

  const items: MenuItemProps[] = [
    { heading: localize('com_nav_theme') },
    ...themeOptions.map(({ value, label, icon: Icon }) => ({
      label: localize(label),
      icon: <Icon className="size-4" aria-hidden="true" />,
      ariaChecked: theme === value,
      hideOnClick: false,
      onClick: () => setTheme(value),
      className: cn(theme === value && 'bg-surface-hover font-medium'),
    })),
  ];

  const privacyUrl = startupConfig?.interface?.privacyPolicy?.externalUrl;
  const privacyNewTab = startupConfig?.interface?.privacyPolicy?.openNewTab === true;
  const termsUrl = startupConfig?.interface?.termsOfService?.externalUrl;
  const termsNewTab = startupConfig?.interface?.termsOfService?.openNewTab === true;

  const policyItems: MenuItemProps[] = [
    ...(privacyUrl != null
      ? [
          {
            label: localize('com_ui_privacy_policy'),
            icon: <LinkIcon aria-hidden="true" />,
            onClick: () => openExternal(privacyUrl, privacyNewTab),
          },
        ]
      : []),
    ...(termsUrl != null
      ? [
          {
            label: localize('com_ui_terms_of_service'),
            icon: <LinkIcon aria-hidden="true" />,
            onClick: () => openExternal(termsUrl, termsNewTab),
          },
        ]
      : []),
    {
      label: localize('com_ui_cookies_policy'),
      icon: <Cookie className="size-4" aria-hidden="true" />,
      onClick: () => navigate('/policies/cookies'),
    },
  ];

  items.push({ separate: true }, { heading: localize('com_ui_policies') }, ...policyItems);

  return (
    <DropdownPopup
      menuId="auth-footer-menu"
      isOpen={isOpen}
      setIsOpen={setIsOpen}
      placement="top-start"
      trigger={
        <Ariakit.MenuButton
          aria-label={localize('com_ui_menu')}
          className={cn(
            'flex size-9 items-center justify-center rounded-lg text-text-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
            isOpen && 'bg-surface-hover',
          )}
        >
          <Menu className="size-5" aria-hidden="true" />
        </Ariakit.MenuButton>
      }
      items={items}
    />
  );
}

export default Footer;
