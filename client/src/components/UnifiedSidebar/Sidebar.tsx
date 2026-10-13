import { memo, lazy, Suspense } from 'react';
import { Skeleton } from '@librechat/client';
import type { NavLink } from '~/common';
import SidePanelNav from '~/components/SidePanel/Nav';
import ExpandedPanel from './ExpandedPanel';
import TenantBanner from './TenantBanner';
import { cn } from '~/utils';

const AccountSettings = lazy(() => import('~/components/Nav/AccountSettings'));

/**
 * LabsChat: UMA coluna por barra. O upstream (e a primeira versão do nosso
 * painel duplo) renderiza a tira de navegação e o conteúdo da seção ativa
 * LADO A LADO — cada clique abria uma coluna nova, e com duas barras expandidas
 * o chat ficava espremido entre quatro colunas. O requisito da reunião de
 * 11/09 com o Raniery: a seção ativa expande PARA BAIXO, na própria coluna,
 * como no menu que a base de usuários conhece.
 */
function Sidebar({
  links,
  expanded,
  onCollapse,
  onExpand,
  onResizeStart,
  onResizeKeyboard,
  variant = 'full',
}: {
  links: NavLink[];
  /** LabsChat: 'tools' é a barra da direita — ver ExpandedPanel. */
  variant?: 'full' | 'tools';
  expanded: boolean;
  onCollapse: () => void;
  onExpand: () => void;
  onResizeStart: (e: React.MouseEvent) => void;
  onResizeKeyboard: (direction: 'shrink' | 'grow') => void;
}) {
  return (
    <>
      <div className="flex h-full w-full flex-col overflow-hidden">
        <ExpandedPanel
          links={links}
          expanded={expanded}
          onCollapse={onCollapse}
          onExpand={onExpand}
          variant={variant}
        />
        <div
          className={cn(
            /** The resize separator to the right is transparent until hovered, so
             *  the panel has no resting right edge. That is deliberate in the
             *  standard themes, where `surface-primary-alt` carries the boundary
             *  on its own; in high contrast both sides are the same pure white or
             *  pure black, so the edge has to be drawn. LabsChat: `flex-col` é do
             *  contrato de coluna única (#9) — o conteúdo da seção abre abaixo. */
            'flex min-h-0 flex-1 flex-col bg-surface-primary-alt high-contrast:border-r high-contrast:border-border-light',
            expanded ? 'opacity-100' : 'pointer-events-none opacity-0',
          )}
          style={{ transition: expanded ? 'opacity 200ms ease 80ms' : 'opacity 150ms ease' }}
          aria-hidden={!expanded}
        >
          <div className="min-h-0 flex-1 overflow-hidden">
            <SidePanelNav links={links} />
          </div>
          {variant === 'full' && <TenantBanner />}
        </div>
        {/* Usuário (foto+nome) no RODAPÉ da sidebar — fora do ExpandedPanel
            (que encolhe para o conteúdo; mt-auto nunca alcançava o fundo).
            Aqui, após a área de conteúdo flex-1, fica sempre no fundo. */}
        {variant === 'full' && expanded && (
          <Suspense fallback={<Skeleton className="h-9 w-9 rounded-lg" />}>
            <AccountSettings collapsed={false} />
          </Suspense>
        )}
      </div>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        tabIndex={expanded ? 0 : -1}
        className={cn(
          'absolute top-0 z-10 h-full w-1 cursor-col-resize transition-colors hover:bg-border-medium active:bg-border-heavy',
          variant === 'tools' ? 'left-0' : 'right-0',
          expanded ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
        style={{ transition: expanded ? 'opacity 200ms ease 80ms' : 'opacity 150ms ease' }}
        onMouseDown={onResizeStart}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            onResizeKeyboard('shrink');
          } else if (e.key === 'ArrowRight') {
            onResizeKeyboard('grow');
          }
        }}
      />
    </>
  );
}

export default memo(Sidebar);
