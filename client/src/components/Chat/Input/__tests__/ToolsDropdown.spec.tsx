import React from 'react';
import { render, screen } from '@testing-library/react';
import ToolsDropdown from '../ToolsDropdown';

type DropdownItem = { render?: (props: Record<string, unknown>) => React.ReactNode };

let mockToolsEnabled: boolean;

const toolToggle = () => ({
  toggleState: false,
  debouncedChange: jest.fn(),
  isPinned: false,
  setIsPinned: jest.fn(),
  authData: undefined,
});

jest.mock('~/Providers', () => ({
  useBadgeRowContext: () => ({
    skills: toolToggle(),
    memory: toolToggle(),
    webSearch: toolToggle(),
    artifacts: toolToggle(),
    calculator: toolToggle(),
    fileSearch: toolToggle(),
    codeInterpreter: toolToggle(),
    agentsConfig: { capabilities: [] },
    mcpServerManager: { availableMCPServers: [] },
    searchApiKeyForm: { setIsDialogOpen: jest.fn(), menuTriggerRef: { current: null } },
  }),
}));

jest.mock('~/data-provider', () => ({
  useGetStartupConfig: () => ({ data: { interface: {} } }),
}));

jest.mock('~/hooks', () => ({
  useLocalize: () => (key: string) => key,
  useHasAccess: () => false,
  useAuthContext: () => ({ user: undefined }),
  useHasMemoryAccess: () => false,
  useFileSearchAvailable: () => false,
  useAgentCapabilities: () => ({
    toolsEnabled: mockToolsEnabled,
    codeEnabled: false,
    memoryEnabled: false,
    webSearchEnabled: false,
    artifactsEnabled: false,
    fileSearchEnabled: false,
    skillsEnabled: false,
  }),
}));

jest.mock('~/components/Chat/Input/ArtifactsSubMenu', () => () => null);
jest.mock('~/components/Chat/Input/MCPSubMenu', () => () => null);

jest.mock('@librechat/client', () => ({
  PinIcon: () => null,
  VectorIcon: () => null,
  TooltipAnchor: () => null,
  DropdownPopup: ({ items }: { items: DropdownItem[] }) => (
    <div>
      {items.map((item, index) => (
        <div key={index}>{item.render?.({})}</div>
      ))}
    </div>
  ),
}));

describe('ToolsDropdown calculator item', () => {
  it("offers the calculator when the agents endpoint has the 'tools' capability", () => {
    mockToolsEnabled = true;
    render(<ToolsDropdown />);
    expect(screen.getByTestId('tools-menu-calculator')).toBeInTheDocument();
  });

  it("hides the calculator when the agents endpoint lacks the 'tools' capability", () => {
    mockToolsEnabled = false;
    render(<ToolsDropdown />);
    expect(screen.queryByTestId('tools-menu-calculator')).toBeNull();
  });
});
