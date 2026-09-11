import { createContext, useContext } from 'react';
type TDashboardContext = {
  prevLocationPath: string;
};

export const DashboardContext = createContext<TDashboardContext>({ prevLocationPath: '' });
export const useDashboardContext = () => useContext(DashboardContext);
