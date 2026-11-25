import { useState, memo, useRef } from 'react';
import { useSetRecoilState } from 'recoil';
import * as Menu from '@ariakit/react/menu';
import {
  Avatar,
  GearIcon,
  SUBMENU_FLIP,
  ThemeSelector,
  DropdownMenuSeparator,
  getSubmenuAnchorRect,
} from '@librechat/client';
import {
  Inbox,
  Archive,
  ChevronRight,
  CircleHelp,
  Keyboard,
  LifeBuoy,
  LogOut,
  Scale,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useGetUserBalance, useGetStartupConfig, useShareOfferInboxQuery } from '~/data-provider';
import { ArchivedChatsModal } from '~/components/Nav/SettingsTabs/General/ArchivedChatsModal';
import WeeklyUsage from '~/components/Nav/SettingsTabs/Balance/WeeklyUsage';
import { ShareOfferInbox } from '~/components/Sharing/Offers';
import { useAuthContext } from '~/hooks/AuthContext';
import ChangelogDialog from './ChangelogDialog';
import { openInNewTab } from '~/utils';
import { useLocalize } from '~/hooks';
import Settings from './Settings';
import store from '~/store';

function HelpSubmenu({
  helpAndFaqURL,
  termsOfServiceURL,
  privacyPolicyURL,
  onShowShortcuts,
  onShowChangelog,
}: {
  helpAndFaqURL?: string;
  termsOfServiceURL?: string;
  privacyPolicyURL?: string;
  onShowShortcuts: () => void;
  onShowChangelog: () => void;
}) {
  const localize = useLocalize();
  /** The account menu this submenu opens from: the anchor for its gutter and fallbacks */
  const accountMenu = Menu.useMenuContext();
  const hasHelpFaq = !!helpAndFaqURL && helpAndFaqURL !== '/';
  const hasTos = !!termsOfServiceURL;
  const hasPrivacy = !!privacyPolicyURL;
  const showLegalDivider = (hasHelpFaq || true) && (hasTos || hasPrivacy);

  return (
    <Menu.MenuProvider placement="right-start">
      <Menu.MenuItem
        hideOnClick={false}
        render={
          <Menu.MenuButton className="select-item flex w-full cursor-pointer items-center gap-2 text-sm" />
        }
      >
        <CircleHelp className="icon-md" aria-hidden="true" />
        <span className="flex-1 text-left">{localize('com_nav_help')}</span>
        <ChevronRight className="h-4 w-4 text-text-secondary" aria-hidden="true" />
      </Menu.MenuItem>
      {/* At phone width neither side of the account menu has room, so the flip
          falls back to below/above the Help item, over the menu (labschat#407) */}
      <Menu.Menu
        portal
        gutter={4}
        flip={SUBMENU_FLIP}
        getAnchorRect={(anchor) =>
          getSubmenuAnchorRect(anchor, accountMenu?.getState().contentElement)
        }
        data-testid="help-submenu"
        className="account-settings-popover popover-ui popover-from-left z-[126] w-[244px] rounded-lg"
      >
        {hasHelpFaq && (
          <Menu.MenuItem
            onClick={() => openInNewTab(helpAndFaqURL)}
            className="select-item text-sm"
          >
            <LifeBuoy className="icon-md" aria-hidden="true" />
            {localize('com_nav_help_faq')}
          </Menu.MenuItem>
        )}
        <Menu.MenuItem onClick={onShowChangelog} className="select-item text-sm">
          <Sparkles className="icon-md" aria-hidden="true" />
          {localize('com_nav_changelog')}
        </Menu.MenuItem>
        <Menu.MenuItem onClick={onShowShortcuts} className="select-item text-sm">
          <Keyboard className="icon-md" aria-hidden="true" />
          {localize('com_shortcut_keyboard_shortcuts')}
        </Menu.MenuItem>
        {showLegalDivider && (hasTos || hasPrivacy) && <DropdownMenuSeparator />}
        {hasTos && (
          <Menu.MenuItem
            onClick={() => openInNewTab(termsOfServiceURL)}
            className="select-item text-sm"
          >
            <Scale className="icon-md" aria-hidden="true" />
            {localize('com_ui_terms_of_service')}
          </Menu.MenuItem>
        )}
        {hasPrivacy && (
          <Menu.MenuItem
            onClick={() => openInNewTab(privacyPolicyURL)}
            className="select-item text-sm"
          >
            <ShieldCheck className="icon-md" aria-hidden="true" />
            {localize('com_ui_privacy_policy')}
          </Menu.MenuItem>
        )}
      </Menu.Menu>
    </Menu.MenuProvider>
  );
}

/**
 * Offers waiting for a decision on the first inbox page: pending ones and deferred ones whose date
 * has come. Shown as `50+` when older offers remain; undefined when there are none.
 */
export function countWaitingOffers(
  page: { offers: Array<{ status: string; remindAt?: string }>; nextCursor?: string } | undefined,
): string | undefined {
  if (!page) return undefined;
  const now = Date.now();
  const count = page.offers.filter(
    (offer) =>
      offer.status === 'pending' ||
      (offer.status === 'deferred' &&
        offer.remindAt != null &&
        new Date(offer.remindAt).getTime() <= now),
  ).length;
  if (count === 0) return undefined;
  return page.nextCursor ? `${count}+` : String(count);
}

function AccountSettings({ collapsed = false }: { collapsed?: boolean }) {
  const localize = useLocalize();
  const { user, isAuthenticated, logout } = useAuthContext();
  const { data: startupConfig } = useGetStartupConfig();
  const balanceQuery = useGetUserBalance({
    enabled: !!isAuthenticated && startupConfig?.balance?.enabled,
  });
  const [showSettings, setShowSettings] = useState(false);
  const setShowShortcutsDialog = useSetRecoilState(store.showShortcutsDialog);
  const [showArchived, setShowArchived] = useState(false);
  const [showShareOffers, setShowShareOffers] = useState(false);
  const shareOffersEnabled = startupConfig?.shareOffersEnabled === true;
  /** `shareOffersEnabled` only comes in the signed-in startup config. */
  const inbox = useShareOfferInboxQuery(shareOffersEnabled);
  const waitingOffers = countWaitingOffers(inbox.data?.pages[0]);
  const [showChangelog, setShowChangelog] = useState(false);
  const accountSettingsButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <Menu.MenuProvider placement={collapsed ? 'right-end' : undefined}>
      <Menu.MenuButton
        ref={accountSettingsButtonRef}
        aria-label={localize('com_nav_account_settings')}
        data-testid="nav-user"
        className={
          collapsed
            ? 'flex h-9 w-9 items-center justify-center rounded-lg transition-colors hover:bg-surface-active-alt aria-[expanded=true]:bg-surface-active-alt'
            : 'mt-text-sm flex h-auto w-full items-center gap-2 rounded-xl p-2 text-sm transition-all duration-200 ease-in-out hover:bg-surface-active-alt aria-[expanded=true]:bg-surface-active-alt'
        }
      >
        <div
          className={collapsed ? 'size-7 flex-shrink-0' : '-ml-0.9 -mt-0.8 h-8 w-8 flex-shrink-0'}
        >
          <div className="relative flex">
            <Avatar user={user} size={collapsed ? 28 : 32} />
          </div>
        </div>
        {!collapsed && (
          <div
            className="mt-2 grow overflow-hidden text-ellipsis whitespace-nowrap text-left text-text-primary"
            style={{ marginTop: '0', marginLeft: '0' }}
          >
            {user?.name ?? user?.username ?? localize('com_nav_user')}
          </div>
        )}
      </Menu.MenuButton>
      <Menu.Menu
        portal
        className="account-settings-popover popover-ui z-[125] w-[305px] rounded-lg md:w-[244px]"
        style={{
          transformOrigin: collapsed ? 'left bottom' : 'bottom',
          translate: collapsed ? '4px 0' : '0 -4px',
        }}
      >
        <div className="text-token-text-secondary ml-3 mr-2 py-2 text-sm" role="note">
          {user?.email ?? localize('com_nav_user')}
        </div>
        <DropdownMenuSeparator />
        {startupConfig?.balance?.enabled === true && balanceQuery.data != null && (
          <>
            {balanceQuery.data.weekly ? (
              <div className="ml-3 mr-2 py-2">
                <WeeklyUsage weekly={balanceQuery.data.weekly} />
              </div>
            ) : (
              <div className="text-token-text-secondary ml-3 mr-2 py-2 text-sm" role="note">
                {localize('com_nav_balance')}:{' '}
                {new Intl.NumberFormat().format(Math.round(balanceQuery.data.tokenCredits))}
              </div>
            )}
            <DropdownMenuSeparator />
          </>
        )}
        <HelpSubmenu
          helpAndFaqURL={startupConfig?.helpAndFaqURL}
          termsOfServiceURL={startupConfig?.interface?.termsOfService?.externalUrl}
          privacyPolicyURL={startupConfig?.interface?.privacyPolicy?.externalUrl}
          onShowShortcuts={() => setShowShortcutsDialog(true)}
          onShowChangelog={() => setShowChangelog(true)}
        />
        <Menu.MenuItem onClick={() => setShowArchived(true)} className="select-item text-sm">
          <Archive className="icon-md" aria-hidden="true" />
          {localize('com_nav_archived_chats')}
        </Menu.MenuItem>
        {shareOffersEnabled && (
          <Menu.MenuItem
            onClick={() => setShowShareOffers(true)}
            className="select-item text-sm"
            aria-label={
              waitingOffers
                ? localize('com_ui_share_offers_inbox_waiting_var', { 0: waitingOffers })
                : undefined
            }
          >
            <Inbox className="icon-md" aria-hidden="true" />
            <span className="flex-1">{localize('com_ui_share_offers_inbox')}</span>
            {waitingOffers && (
              <span
                className="rounded-full bg-surface-tertiary px-2 py-0.5 text-xs text-text-secondary"
                aria-hidden="true"
                data-testid="share-offers-waiting"
              >
                {waitingOffers}
              </span>
            )}
          </Menu.MenuItem>
        )}
        <Menu.MenuItem
          onClick={() => setShowSettings(true)}
          className="select-item text-sm"
          data-testid="nav-settings"
        >
          <GearIcon className="icon-md" aria-hidden="true" />
          {localize('com_nav_settings')}
        </Menu.MenuItem>
        <DropdownMenuSeparator />
        {/* Rebrand: alternador de tema na mesma linha do logout (spec do
            fork: "toggle theme beside Log out") */}
        <div className="flex items-center justify-between">
          <Menu.MenuItem onClick={() => logout()} className="select-item grow text-sm">
            <LogOut className="icon-md" aria-hidden="true" />
            {localize('com_nav_log_out')}
          </Menu.MenuItem>
          <ThemeSelector returnThemeOnly={true} />
        </div>
      </Menu.Menu>
      {showArchived && (
        <ArchivedChatsModal
          open={showArchived}
          onOpenChange={setShowArchived}
          triggerRef={accountSettingsButtonRef}
        />
      )}
      {showShareOffers && (
        <ShareOfferInbox
          open={showShareOffers}
          onOpenChange={setShowShareOffers}
          triggerRef={accountSettingsButtonRef}
        />
      )}
      {showChangelog && (
        <ChangelogDialog onOpenChange={setShowChangelog} triggerRef={accountSettingsButtonRef} />
      )}
      {showSettings && <Settings open={showSettings} onOpenChange={setShowSettings} />}
    </Menu.MenuProvider>
  );
}

export default memo(AccountSettings);
