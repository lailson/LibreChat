import { FAVICON_96 } from '~/utils/logoPath';

/** Brand mark (96px favicon). Decorative — label the caller. */
export default function BrandLogo({ className }: { className?: string }) {
  return (
    <span className={className}>
      <img
        src={FAVICON_96}
        alt=""
        aria-hidden="true"
        className="h-full w-full rounded-md object-contain"
      />
    </span>
  );
}
