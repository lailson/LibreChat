import { FAVICON_96, FAVICON_96_DARK } from '~/utils/logoPath';

/** Brand mark (96px favicon), theme-aware: the light-theme art by default,
 * the dark variant when the theme is dark AND the tenant ships one — a
 * missing dark file falls back to the light art in both themes (the
 * pre-variant behavior) instead of a broken icon. Decorative — label the
 * caller. */
export default function BrandLogo({ className }: { className?: string }) {
  return (
    <span className={className}>
      <img
        src={FAVICON_96}
        alt=""
        aria-hidden="true"
        className="h-full w-full rounded-md object-contain dark:hidden"
      />
      <img
        src={FAVICON_96_DARK}
        alt=""
        aria-hidden="true"
        className="hidden h-full w-full rounded-md object-contain dark:block"
        onError={(e) => {
          e.currentTarget.style.display = 'none';
          e.currentTarget.previousElementSibling?.classList.remove('dark:hidden');
        }}
      />
    </span>
  );
}
