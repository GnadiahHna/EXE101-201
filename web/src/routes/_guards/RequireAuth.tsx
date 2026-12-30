import { Spinner } from 'react-bootstrap';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';

export default function RequireAuth() {
  const { isAuthenticated, authReady } = useAuth();
  const location = useLocation();

  if (!authReady) {
    return (
      <div className="d-flex justify-content-center align-items-center gap-2 py-5 text-muted">
        <Spinner animation="border" size="sm" />
        <span>Đang xác thực phiên đăng nhập...</span>
      </div>
    );
  }

  if (!isAuthenticated) {
    const returnUrl = `${location.pathname}${location.search}${location.hash}`;
    const loginPath =
      returnUrl && returnUrl !== '/login'
        ? `/login?returnUrl=${encodeURIComponent(returnUrl)}`
        : '/login';
    return <Navigate to={loginPath} replace state={{ from: location }} />;
  }
  return <Outlet />;
}