import en from '../en/translation.json';
import ptBR from '../pt-BR/translation.json';

/**
 * Guards the user-facing "Canvas" rebrand (formerly "Artifacts") and the
 * "UI Kit" reframe of the shadcn/ui mode against accidental reverts when
 * merging upstream LibreChat, which still ships the original labels.
 */
describe('Canvas rename locale guard', () => {
  const locales: Array<[string, Record<string, string>]> = [
    ['en', en as Record<string, string>],
    ['pt-BR', ptBR as Record<string, string>],
  ];

  it.each(locales)('%s labels the feature as Canvas', (_name, t) => {
    expect(t.com_ui_artifacts).toBe('Canvas');
    expect(t.com_ui_artifacts).not.toMatch(/artifact/i);
    expect(t.com_ui_artifacts).not.toMatch(/artefato/i);
  });

  it.each(locales)('%s reframes the shadcn/ui mode as UI Kit', (_name, t) => {
    expect(t.com_ui_include_shadcnui).toBe('UI Kit');
  });

  it.each(locales)('%s defines the Canvas mode setting keys', (_name, t) => {
    expect(t.com_ui_canvas_mode).toBeTruthy();
    expect(t.com_ui_canvas_mode_standard).toBeTruthy();
    expect(t.com_ui_canvas_mode_uikit).toBe('UI Kit');
    expect(t.com_nav_info_canvas_mode).toBeTruthy();
  });

  it.each(locales)('%s keeps Canvas wording out of related descriptions', (_name, t) => {
    const keys = [
      'com_nav_info_code_artifacts_agent',
      'com_nav_info_custom_prompt_mode',
      'com_ui_artifacts_panel',
    ];
    for (const key of keys) {
      expect(t[key]).toBeTruthy();
      expect(t[key]).not.toMatch(/artifact/i);
      expect(t[key]).not.toMatch(/artefato/i);
    }
  });
});
