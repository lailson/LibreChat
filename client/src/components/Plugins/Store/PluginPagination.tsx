import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useLocalize } from '~/hooks';

type TPluginPaginationProps = {
  currentPage: number;
  maxPage: number;
  onChangePage: (page: number) => void;
};

const PluginPagination: React.FC<TPluginPaginationProps> = ({
  currentPage,
  maxPage,
  onChangePage,
}) => {
  const localize = useLocalize();
  const pages = [...Array(maxPage).keys()].map((i) => i + 1);

  const handlePageChange = (page: number) => {
    if (page < 1 || page > maxPage) {
      return;
    }
    onChangePage(page);
  };

  return (
    <div className="flex gap-2 text-sm text-text-secondary">
      <div
        role="button"
        tabIndex={0}
        aria-label={localize('com_ui_previous_page')}
        onClick={() => handlePageChange(currentPage - 1)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            onChangePage(currentPage - 1);
          }
        }}
        className={`flex cursor-default items-center text-sm ${
          currentPage === 1
            ? 'text-text-secondary opacity-50'
            : 'text-text-secondary hover:text-text-primary'
        }`}
        style={{ userSelect: 'none' }}
      >
        <ChevronLeft aria-hidden="true" className="h-4 w-4" />
        {localize('com_ui_prev')}
      </div>
      {pages.map((page) => (
        <div
          role="button"
          key={page}
          tabIndex={0}
          className={`flex h-5 w-5 items-center justify-center text-sm ${
            currentPage === page
              ? 'text-brand-primary'
              : 'text-text-secondary hover:text-text-primary'
          }`}
          style={{ userSelect: 'none' }}
          onClick={() => onChangePage(page)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              onChangePage(page);
            }
          }}
        >
          {page}
        </div>
      ))}
      <div
        role="button"
        aria-label={localize('com_ui_next_page')}
        tabIndex={0}
        onClick={() => handlePageChange(currentPage + 1)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            onChangePage(currentPage + 1);
          }
        }}
        className={`flex cursor-default items-center text-sm ${
          currentPage === maxPage
            ? 'text-text-secondary opacity-50'
            : 'text-text-secondary hover:text-text-primary'
        }`}
        style={{ userSelect: 'none' }}
      >
        {localize('com_ui_next')}
        <ChevronRight aria-hidden="true" className="h-4 w-4" />
      </div>
    </div>
  );
};

export default PluginPagination;
