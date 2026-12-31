import { Spinner } from 'react-bootstrap';
import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../../hooks/useAuth';
import type { UserType } from '../../types/auth';

export default function RequireRole({ allow }: { allow: UserType[] }) {
  const { userType, authReady } = useAuth();

  if (!authReady) {
    return (
      <div className="d-flex justify-content-center align-items-center gap-2 py-5 text-muted">
        <Spinner animation="border" size="sm" />
        <span>Đang kiểm tra quyền truy cập...</span>
      </div>
    );
  }

  return allow.includes(userType) ? <Outlet /> : <Navigate to="/403" replace />;
}