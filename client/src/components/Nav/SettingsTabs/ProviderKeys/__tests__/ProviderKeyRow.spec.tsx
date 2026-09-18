import { EModelEndpoint } from 'librechat-data-provider';
import type { TEndpointsConfig } from 'librechat-data-provider';
import { changeLanguageSafely, initializeI18n } from '~/locales/i18n';
import { render, screen } from 'test/layout-test-utils';
import ProviderKeyRow from '../ProviderKeyRow';

const mockExpiry = '2026-08-11T12:00:00.000Z';

jest.mock('~/hooks', () => ({
  useClockFormat: () => true,
  useLocalize: jest.requireActual('~/hooks/useLocalize').default,
  useUserKey: () => ({
    getExpiry: () => mockExpiry,
    checkExpiry: () => true,
  }),
}));

jest.mock('~/components/Input/SetKeyDialog', () => ({ SetKeyDialog: () => null }));

describe('ProviderKeyRow', () => {
  beforeAll(async () => {
    await initializeI18n();
  });

  afterEach(async () => {
    await changeLanguageSafely('en');
  });

  it('interpolates a finite key expiry without leaving a placeholder', () => {
    render(<ProviderKeyRow endpoint="openAI" endpointsConfig={{} as TEndpointsConfig} />);

    /** O produto formata com `toLocaleString(undefined, { hour12 })`, onde o
     *  `hour12` vem de `useClockFormat()`; o teste formatava com
     *  `toLocaleString()` cru, que segue o locale da MÁQUINA. Em
     *  LANG=pt_BR.UTF-8 os dois divergiam ("09:00:00" contra "9:00:00 AM") e
     *  a suíte reprovava sem que nada estivesse errado no produto.
     *
     *  O que este caso mede está no seu próprio nome: a frase é interpolada e
     *  não sobra placeholder. A data entra como "algo não vazio" — o formato
     *  dela é responsabilidade de quem testa `formatKeyExpiryLabel`. */
    const node = screen.getByText(/^Current key is encrypted and will be deleted at .+\S/);
    /** A data VOLTA para a asserção, derivada de `mockExpiry` com o mesmo
     *  `hour12` que o mock de `useClockFormat` deste arquivo entrega — é o
     *  formato do produto, não um formato cravado, então não reintroduz o
     *  acoplamento ao locale da máquina.
     *
     *  Sem isto o caso ficava frouxo demais: medido, trocar o `expiry` por
     *  `new Date(0)` fazia a linha exibir 01/01/1970 e a suíte seguia verde. */
    const normaliza = (s: string) => s.replace(/\s+/g, ' ').trim();
    const esperado = new Date(mockExpiry).toLocaleString(undefined, { hour12: true });
    expect(normaliza(node.textContent ?? '')).toContain(normaliza(esperado));
    expect(screen.queryByText(/\{\{0\}\}/)).not.toBeInTheDocument();
  });

  it('preserves the expiry for translations that predate interpolation', async () => {
    await changeLanguageSafely('fr');
    render(<ProviderKeyRow endpoint="openAI" endpointsConfig={{} as TEndpointsConfig} />);

    /** Mesma razão do caso acima: a tradução francesa não interpola, então o
     *  que se prova é que a data sobrevive ANEXADA ao rótulo — não em que
     *  formato ela sai.
     *
     *  O rótulo entra na asserção junto com o dígito. Só `/\d/` passaria
     *  igual se o rótulo sumisse e sobrasse a data crua — que é precisamente
     *  a regressão que este caso existe para pegar —, e ainda casaria
     *  qualquer outro nó da linha que viesse a conter um número. */
    expect(screen.getByText(/supprimée à.*\d/i)).toBeInTheDocument();
  });

  it('renders a configured endpoint image instead of the generic mark', () => {
    const { container } = render(
      <ProviderKeyRow
        endpoint="Branded"
        endpointsConfig={
          {
            Branded: {
              type: EModelEndpoint.custom,
              iconURL: 'https://cdn.example.com/x.png',
              order: 0,
            },
          } as TEndpointsConfig
        }
      />,
    );

    expect(container.querySelector('img')).toHaveAttribute('src', 'https://cdn.example.com/x.png');
  });
});
