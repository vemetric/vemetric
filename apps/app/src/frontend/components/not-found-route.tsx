import { Navigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { isPublicDashboardPath } from '@/utils/url';

const NotFoundRoute = () => {
  const isPublicPath = isPublicDashboardPath();

  useEffect(() => {
    if (isPublicPath) {
      window.location.replace('/');
    }
  }, [isPublicPath]);

  if (isPublicPath) {
    return null;
  }

  return <Navigate to="/" />;
};

export const notFoundRoute = () => {
  return <NotFoundRoute />;
};
