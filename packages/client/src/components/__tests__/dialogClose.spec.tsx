import React from 'react';
import i18next from 'i18next';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { OGDialog, OGDialogTrigger, OGDialogContent, OGDialogTitle } from '../OriginalDialog';
import { Dialog, DialogTrigger, DialogContent, DialogTitle } from '../Dialog';

jest.unmock('react-i18next');

async function renderDialog(
  options: {
    standard?: boolean;
    language?: string;
    onEscape?: (event: KeyboardEvent) => void;
  } = {},
) {
  const i18n = i18next.createInstance();
  await i18n.use(initReactI18next).init({
    resources: {
      en: { translation: { com_ui_close: 'Close' } },
      'pt-BR': { translation: { com_ui_close: 'Fechar' } },
    },
    lng: options.language ?? 'pt-BR',
    fallbackLng: false,
    interpolation: { escapeValue: false },
  });
  const Root = options.standard ? Dialog : OGDialog;
  const Trigger = options.standard ? DialogTrigger : OGDialogTrigger;
  const Content = options.standard ? DialogContent : OGDialogContent;
  const Title = options.standard ? DialogTitle : OGDialogTitle;
  const user = userEvent.setup();
  render(
    <I18nextProvider i18n={i18n}>
      <Root>
        <Trigger asChild>
          <button>Open</button>
        </Trigger>
        <Content onEscapeKeyDown={options.onEscape}>
          <Title>Dialog</Title>
          <div role="combobox" aria-controls="closed-options" aria-expanded="false">
            <input aria-label="Closed" />
          </div>
          <div id="closed-options" />
          <div role="combobox" aria-controls="expanded-options" aria-expanded="true">
            <input aria-label="Expanded" />
          </div>
          <div id="expanded-options" />
          <div role="listbox">
            <button>Option</button>
          </div>
          <button>Ordinary</button>
        </Content>
      </Root>
    </I18nextProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Open' }));
  return { user, i18n };
}

describe('shared dialog escape and localized close', () => {
  it('closes and restores the trigger when a closed combobox has focus', async () => {
    const { user } = await renderDialog();
    screen.getByRole('textbox', { name: 'Closed' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toHaveFocus();
  });
  it('keeps the dialog open while focus is inside an expanded combobox', async () => {
    const { user } = await renderDialog();
    screen.getByRole('textbox', { name: 'Expanded' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
  it('keeps the dialog open while focus is inside a listbox', async () => {
    const { user } = await renderDialog();
    screen.getByRole('button', { name: 'Option' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
  it('still allows a caller to prevent dismissal', async () => {
    const onEscape = jest.fn((event: KeyboardEvent) => event.preventDefault());
    const { user } = await renderDialog({ onEscape });
    screen.getByRole('button', { name: 'Ordinary' }).focus();
    await user.keyboard('{Escape}');
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
  it.each([false, true])(
    'localizes close for standard=%s and updates language',
    async (standard) => {
      const { i18n } = await renderDialog({ standard });
      expect(screen.getByRole('button', { name: 'Fechar' })).toBeInTheDocument();
      await i18n.changeLanguage('en');
      expect(await screen.findByRole('button', { name: 'Close' })).toBeInTheDocument();
    },
  );
  it.each([false, true])(
    'falls back to Close for missing locale, standard=%s',
    async (standard) => {
      await renderDialog({ standard, language: 'xx' });
      expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    },
  );
});
