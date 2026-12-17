import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { useLocation, useNavigationType, type RouteObject } from 'react-router-dom';
import { AppRouteError } from './components/AppErrorBoundary';

function PageScroll() {
  const { pathname, hash } = useLocation();
  const previous = useRef(pathname);
  const navigation = useNavigationType();
  useLayoutEffect(() => {
    // Let history navigation, same-page filters and deep links keep their position.
    if (previous.current !== pathname && navigation !== 'POP' && !hash) window.scrollTo(0, 0);
    previous.current = pathname;
  }, [pathname, hash, navigation]);
  return null;
}

export function appRoutes(app: ReactNode): RouteObject[] {
  return [{ path: '*', element: <><PageScroll />{app}</>, errorElement: <AppRouteError /> }];
}
