import React from 'react';
import { RecoilRoot, useSetRecoilState } from 'recoil';
import { act, render } from '@testing-library/react';
import useSidebarState from '../useSidebarState';
import store from '~/store';

/**
 * O contrato deste hook não é "acaba fechado" — é "já vem fechado NO RENDER da
 * travessia".
 *
 * A diferença importa e é o que o docstring do hook defende: corrigir num
 * efeito pinta um frame com a gaveta aberta e a conversa deslocada para fora
 * da tela, e só então anima os dois de volta por 300ms. Um teste que olhe o
 * estado depois do `act` não distingue as duas implementações — mediu-se isso:
 * removendo a derivação e deixando só o efeito, o caso de UnifiedSidebar
 * continuava verde.
 *
 * Por isso aqui se registra CADA valor renderizado, e não o último.
 */
const mockMobileViewport = '(max-width: 767.98px)';
let mockIsSmallScreen = false;
const mockOuvintes = new Set<() => void>();
jest.mock('@librechat/client', () => {
  const real = jest.requireActual('@librechat/client');
  const React2 = jest.requireActual('react');
  return {
    ...real,
    useMediaQuery: (query: string) => {
      const [, redesenha] = React2.useState(0);
      React2.useEffect(() => {
        const ouvinte = () => redesenha((n: number) => n + 1);
        mockOuvintes.add(ouvinte);
        return () => {
          mockOuvintes.delete(ouvinte);
        };
      }, []);
      /** Casa a QUERY, não só devolve o valor: um mock que ignora o argumento
       *  deixa a suíte verde mesmo que o componente volte a consultar
       *  `(max-width: 768px)` — nada aqui estaria ligado à fronteira real. */
      return mockIsSmallScreen && query === mockMobileViewport;
    },
  };
});

function cruzaBreakpoint(paraCelular: boolean) {
  act(() => {
    mockIsSmallScreen = paraCelular;
    mockOuvintes.forEach((ouvinte) => ouvinte());
  });
}

describe('useSidebarState', () => {
  beforeEach(() => {
    mockIsSmallScreen = false;
    localStorage.clear();
  });

  const monta = (side: 'left' | 'right') => {
    const renders: boolean[] = [];
    let abre: (() => void) | undefined;

    function Sonda() {
      const { expanded, setExpanded } = useSidebarState(side);
      /** Os DOIS átomos, em valores opostos: assim o hook que lesse o lado
       *  errado reportaria o oposto do esperado, em vez de acertar por
       *  coincidência. Medido — com a leitura cravada em `sidebarExpanded`,
       *  que nasce aberto em viewport larga, o caso da direita passava sem o
       *  suporte a `side` existir. */
      const setEsquerda = useSetRecoilState(store.sidebarExpanded);
      const setDireita = useSetRecoilState(store.toolsSidebarExpanded);
      abre = () => {
        setEsquerda(side === 'left');
        setDireita(side === 'right');
      };
      renders.push(expanded);
      void setExpanded;
      return null;
    }

    render(
      <RecoilRoot>
        <Sonda />
      </RecoilRoot>,
    );
    return { renders, abrir: () => act(() => abre?.()) };
  };

  it.each(['left', 'right'] as const)('já entrega fechado no render da travessia (%s)', (side) => {
    const { renders, abrir } = monta(side);
    abrir();
    expect(renders.at(-1)).toBe(true);

    const antes = renders.length;
    cruzaBreakpoint(true);

    /** Nenhum render posterior à travessia pode ter saído aberto: se a
     *  correção viesse só do efeito, o primeiro deles traria `true`. */
    expect(renders.slice(antes)).not.toContain(true);
    expect(renders.at(-1)).toBe(false);
  });

  /** O caminho contrário não fecha nada: estreitar é que é perigoso, alargar
   *  não cobre a conversa com coisa nenhuma. */
  it('não mexe ao ir do celular para o desktop', () => {
    mockIsSmallScreen = true;
    const { renders, abrir } = monta('right');
    abrir();
    cruzaBreakpoint(false);
    expect(renders.at(-1)).toBe(true);
  });
});
