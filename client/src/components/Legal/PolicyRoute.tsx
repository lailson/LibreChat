import { Navigate, useParams } from 'react-router-dom';

import { policyDescriptors } from './policies';
import LegalPage from './LegalPage';

export default function PolicyRoute() {
  const { policy } = useParams();
  const descriptor = policy != null ? policyDescriptors[policy] : undefined;

  if (descriptor == null) {
    return <Navigate to="/" replace={true} />;
  }

  return <LegalPage descriptor={descriptor} />;
}
