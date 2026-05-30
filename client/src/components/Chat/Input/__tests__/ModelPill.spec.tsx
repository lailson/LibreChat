import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ModelPill from '../ModelPill';

const mockModelSelector = jest.fn();

jest.mock('~/components/Chat/Menus/Endpoints/ModelSelector', () => ({
  __esModule: true,
  default: (props: { variant?: string; startupConfig?: unknown }) => {
    mockModelSelector(props);
    return <div data-testid="model-selector" data-variant={String(props.variant)} />;
  },
}));

const mockStartupConfig = { appTitle: 'LabsChat' };
jest.mock('~/data-provider', () => ({
  __esModule: true,
  useGetStartupConfig: () => ({ data: mockStartupConfig }),
}));

describe('ModelPill', () => {
  afterEach(() => jest.clearAllMocks());

  it('renders the model selector with the pill variant and startup config', () => {
    render(<ModelPill />);
    expect(screen.getByTestId('model-selector')).toHaveAttribute('data-variant', 'pill');
    expect(mockModelSelector).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'pill', startupConfig: mockStartupConfig }),
    );
  });

  it('applies the provided className to the wrapper', () => {
    const { container } = render(<ModelPill className="self-center" />);
    expect(container.firstChild).toHaveClass('self-center');
  });
});
