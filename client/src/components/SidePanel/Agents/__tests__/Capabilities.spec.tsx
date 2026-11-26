import React from 'react';
import { FormProvider, useForm, useWatch } from 'react-hook-form';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EModelEndpoint, QueryKeys, ReasoningEffort } from 'librechat-data-provider';
import type { AgentForm } from '~/common';
import { render, screen, fireEvent, waitFor } from 'test/layout-test-utils';
import { startupConfigKey } from '~/data-provider/Endpoints/queries';
import AnnouncerContext from '~/Providers/AnnouncerContext';
import { ChatContext } from '~/Providers';
import ModelPanel from '../ModelPanel';

function setup(model: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData([QueryKeys.endpoints], {});
  queryClient.setQueryData(startupConfigKey(false), {});
  const saved = {
    reasoning_effort: ReasoningEffort.max,
    temperature: 0.7,
    maxContextTokens: null,
    max_context_tokens: null,
    max_output_tokens: null,
    top_p: null,
    frequency_penalty: null,
    presence_penalty: null,
  };
  function Form() {
    const methods = useForm<AgentForm>({
      defaultValues: {
        provider: EModelEndpoint.openAI,
        model,
        model_parameters: saved,
      },
    });
    const values = useWatch({ control: methods.control });
    return (
      <FormProvider {...methods}>
        <button onClick={() => methods.setValue('model', 'gpt-5.4-mini')}>{'Select mini'}</button>
        <output data-testid="values">{JSON.stringify(values)}</output>
        <output data-testid="dirty">{String(methods.formState.isDirty)}</output>
        <ModelPanel
          providers={[{ label: 'OpenAI', value: 'openAI' }]}
          models={{ openAI: ['gpt-5.6-luna', 'gpt-5.4-mini'] }}
          modelsReady
          modelsError={false}
          setActivePanel={jest.fn()}
        />
      </FormProvider>
    );
  }
  return render(
    <QueryClientProvider client={queryClient}>
      <ChatContext.Provider value={{ preset: null } as React.ContextType<typeof ChatContext>}>
        <AnnouncerContext.Provider
          value={{ announcePolite: jest.fn(), announceAssertive: jest.fn() }}
        >
          <Form />
        </AnnouncerContext.Provider>
      </ChatContext.Provider>
    </QueryClientProvider>,
  );
}
it.each(['gpt-5.4-mini', 'gpt-5.6-luna'])(
  'preserves saved %s values and pristine form when displaying effective effort',
  async (model) => {
    setup(model);
    if (model === 'gpt-5.6-luna')
      fireEvent.click(screen.getByRole('button', { name: 'Select mini' }));
    const slider = screen.getByRole('slider', { name: 'Reasoning Effort' });
    expect(slider).toHaveAttribute('aria-valuenow', '5');
    expect(slider).toHaveAttribute('aria-valuetext', 'Extra High');
    expect(slider).toHaveAccessibleDescription(
      'Max is not supported by this model; Extra High will be used',
    );
    expect(
      screen.getByText('Temperature is not supported by this model with reasoning enabled'),
    ).toBeInTheDocument();
    expect(JSON.parse(screen.getByTestId('values').textContent!)).toMatchObject({
      model_parameters: { reasoning_effort: 'max', temperature: 0.7 },
    });
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    fireEvent.keyDown(slider, { key: 'Home' });
    await waitFor(() =>
      expect(
        JSON.parse(screen.getByTestId('values').textContent!).model_parameters.reasoning_effort,
      ).toBe(''),
    );
    expect(screen.getByRole('slider', { name: 'Temperature' })).toBeInTheDocument();
  },
);
