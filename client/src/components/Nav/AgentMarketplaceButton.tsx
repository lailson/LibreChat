import { Boxes } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, TooltipAnchor } from '@librechat/client';
import { useLocalize, useShowMarketplace } from '~/hooks';
import { cn } from '~/utils';

interface AgentMarketplaceButtonProps {
  /** Which way the tooltip opens: the desktop rail is a left edge, the mobile
   *  drawer header is a top edge. */
  side?: 'right' | 'bottom';
  /** Mobile dismisses the drawer on navigation; the desktop rail stays put. */
  onNavigate?: () => void;
  /** LabsChat: rótulo visível ao lado do ícone com a barra aberta, como o
   *  NewChatButton do ExpandedPanel (contrato #9). Sem rótulo, ícone + tooltip. */
  showLabel?: boolean;
}

/** Agent Marketplace entry in the sidebar. Self-gated on marketplace
 *  permissions, so a deployment without access is left with no gap. */
export default function AgentMarketplaceButton({
  side = 'right',
  onNavigate,
  showLabel = false,
}: AgentMarketplaceButtonProps) {
  const localize = useLocalize();
  const showAgentMarketplace = useShowMarketplace();

  if (!showAgentMarketplace) {
    return null;
  }

  /** Composed through the shared button so the focus ring, hover fill and
   *  theme timing come from the primitive rather than being restated: a
   *  hand-rolled version of this had no focus ring at all. `asChild`
   *  keeps it a router Link, so modifier- and middle-clicks still open
   *  the marketplace in a new tab, and those stay on the current page and
   *  so must not dismiss. */
  const button = (
    <Button
      asChild
      variant="ghost"
      size={showLabel ? 'default' : 'icon'}
      className={cn(
        'h-9 flex-shrink-0',
        showLabel ? 'w-full justify-start gap-3 rounded-lg px-2' : 'w-9',
      )}
    >
      <Link
        to="/agents"
        data-testid="nav-agents-marketplace-button"
        aria-label={localize('com_agents_marketplace')}
        onClick={(event) => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
            return;
          }
          onNavigate?.();
        }}
      >
        <Boxes className="h-5 w-5 flex-shrink-0 text-text-primary" aria-hidden="true" />
        {showLabel && (
          <span className="truncate text-sm font-medium text-text-primary">
            {localize('com_agents_marketplace')}
          </span>
        )}
      </Link>
    </Button>
  );

  if (showLabel) {
    return button;
  }

  return (
    <TooltipAnchor side={side} description={localize('com_agents_marketplace')} render={button} />
  );
}
