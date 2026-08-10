import { Check } from 'lucide-react';

export default function FinishedIcon() {
  return (
    <div className="flex size-4 items-center justify-center rounded-full bg-brand-primary text-white">
      <Check aria-hidden="true" className="size-2.5" strokeWidth={3} />
    </div>
  );
}
