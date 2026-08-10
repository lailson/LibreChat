import { useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { useAuthContext, usePreviousLocation } from '~/hooks';
import { DashboardContext } from '~/Providers';

export default function DashboardRoute() {
  const { isAuthenticated } = useAuthContext();
  const prevLocationRef = usePreviousLocation();
  const [prevLocationPath, setPrevLocationPath] = useState('');

  useEffect(() => {
    setPrevLocationPath(prevLocationRef.current?.pathname || '');
  }, [prevLocationRef]);

  if (!isAuthenticated) {
    return null;
  }

  return (
    <DashboardContext.Provider value={{ prevLocationPath }}>
      <Outlet />
    </DashboardContext.Provider>
  );
}
