import { ChevronLeft, ChevronRight } from 'lucide-react';

interface ResultSwitcherProps {
  currentIndex: number;
  totalCount: number;
  onPrevious: () => void;
  onNext: () => void;
}

const ResultSwitcher: React.FC<ResultSwitcherProps> = ({
  currentIndex,
  totalCount,
  onPrevious,
  onNext,
}) => {
  if (totalCount <= 1) {
    return null;
  }

  return (
    <div className="flex items-center justify-start gap-1 self-center pb-2 text-xs">
      <button
        className="hover-button rounded-md p-1 text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:hover:text-text-secondary"
        type="button"
        onClick={onPrevious}
        disabled={currentIndex === 0}
      >
        <ChevronLeft aria-hidden="true" className="h-4 w-4" />
      </button>
      <span className="flex-shrink-0 tabular-nums">
        {currentIndex + 1} / {totalCount}
      </span>
      <button
        className="hover-button rounded-md p-1 text-text-secondary hover:bg-surface-hover hover:text-text-primary disabled:hover:text-text-secondary"
        type="button"
        onClick={onNext}
        disabled={currentIndex === totalCount - 1}
      >
        <ChevronRight aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  );
};

export default ResultSwitcher;
