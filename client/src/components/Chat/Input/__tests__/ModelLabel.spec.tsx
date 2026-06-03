import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import ModelLabel from '../ModelLabel';

const mockUseModelName = jest.fn();

jest.mock('~/hooks', () => ({
  useModelName: () => mockUseModelName(),
}));

describe('ModelLabel', () => {
  afterEach(() => jest.clearAllMocks());

  it('renders the resolved model name', () => {
    mockUseModelName.mockReturnValue('GPT-4o');
    render(<ModelLabel />);
    expect(screen.getByTestId('model-label')).toHaveTextContent('GPT-4o');
  });

  it('renders nothing when there is no model name', () => {
    mockUseModelName.mockReturnValue('');
    render(<ModelLabel />);
    expect(screen.queryByTestId('model-label')).toBeNull();
  });
});
