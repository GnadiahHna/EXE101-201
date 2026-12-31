import { clearPatientDrafts, draftOwner } from '../utils/patientDraft';
import { createContext, useState, useContext, useCallback, useEffect } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { UserType } from '../types/auth';
import { setAccessToken, getAccessToken, http, refreshAccessToken, invalidateAuthSession } from '../api/http';
import { ACTIVE_THREAD_STORAGE_KEY } from '../api/aiAgent';

export type User = {
  id?: number | string;
  fullName?: string;
  email?: string;
  phoneNumber?: string;
  userType?: string;
  role?: string;
  gender?: string;
};

type AuthContextType = {
  user: User | null;
  userType: UserType;
  isAuthenticated: boolean;
  authReady: boolean;
  login: (userData: User, token: string) => void;
  updateUser: (partial: Partial<User>) => void;
  logout: (redirectTo?: string) => Promise<void>;
};

const AuthContext = createContext<AuthContextType>({
  user: null,
  userType: 'Guest',
  isAuthenticated: false,
  authReady: true,
  login: () => {},
  updateUser: () => {},
  logout: async () => {},
});

function loadStoredUserMeta(): User | null {
  try {
    const stored = sessionStorage.getItem('user_meta');
    if (!stored) return null;
    const parsed = JSON.parse(stored);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as User;
    }
    return null;
  } catch {
    return null;
  }
}

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(loadStoredUserMeta);
  const [authReady, setAuthReady] = useState<boolean>(() => Boolean(getAccessToken()));
  const navigate = useNavigate();

  // On initial mount, attempt silent refresh via single-flight helper when in-memory access token is absent
  useEffect(() => {
    let isMounted = true;
    const expire = () => {
      setAccessToken(null);
      if (sessionStorage.getItem('user_meta')) {
        clearPatientDrafts();
        sessionStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
      }
      sessionStorage.removeItem('user_meta');
      setUser(null);
    };
    window.addEventListener('auth-expired', expire);
    const initAuth = async () => {
      if (getAccessToken()) {
        if (isMounted) setAuthReady(true);
        return;
      }
      try {
        const refreshed = await refreshAccessToken();
        if (refreshed?.token && isMounted) {
          if (refreshed.user) {
            const existing = loadStoredUserMeta();
            const sameUser = existing && String(existing.id) === String(refreshed.user.id);
            if (!sameUser) {
              clearPatientDrafts();
              if (existing) sessionStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
            }
            const fullUser: User = {
              ...(sameUser ? existing : {}),
              id: refreshed.user.id,
              fullName: refreshed.user.fullName,
              userType: refreshed.user.role,
              role: refreshed.user.role,
            };
            setUser(fullUser);
            sessionStorage.setItem('user_meta', JSON.stringify(fullUser));
          }
        } else if (isMounted && !getAccessToken()) {
          expire();
        }
      } catch (err) {
        const status = (err as { response?: { status?: number }; status?: number })?.response?.status
          ?? (err as { status?: number })?.status;
        if (isMounted && !getAccessToken() && (status === 401 || status === 403 || !status)) {
          expire();
        }
      } finally {
        if (isMounted) {
          setAuthReady(true);
        }
      }
    };
    void initAuth();
    return () => {
      window.removeEventListener('auth-expired', expire);
      isMounted = false;
    };
  }, []);

  const login = useCallback((userData: User, token: string) => {
    const formattedUser = {
      ...userData,
      role: userData.role || userData.userType,
      userType: userData.userType || userData.role,
    };
    invalidateAuthSession();
    const previous = draftOwner();
    if (previous !== String(formattedUser.id)) {
      clearPatientDrafts();
      if (previous !== 'guest') sessionStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
    }
    setAccessToken(token);
    sessionStorage.setItem('user_meta', JSON.stringify(formattedUser));
    setUser(formattedUser);
    setAuthReady(true);
  }, []);

  const updateUser = useCallback((partial: Partial<User>) => {
    setUser((prev) => {
      const baseUser = prev ?? loadStoredUserMeta();
      if (!baseUser) return prev;
      const merged: User = {
        ...baseUser,
        ...partial,
        role: partial.role || partial.userType || baseUser.role || baseUser.userType,
        userType: partial.userType || partial.role || baseUser.userType || baseUser.role,
      };
      sessionStorage.setItem('user_meta', JSON.stringify(merged));
      return merged;
    });
  }, []);

  const logout = useCallback(async (redirectTo = '/') => {
    invalidateAuthSession();
    try {
      await http.post('/auth/logout');
    } catch (err) {
      console.error('Logout network error:', err);
    } finally {
      invalidateAuthSession();
      sessionStorage.removeItem('user_meta');
      sessionStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY);
      clearPatientDrafts();
      localStorage.removeItem('access_token');
      localStorage.removeItem('user');
      setUser(null);
      navigate(redirectTo, redirectTo === '/login' ? { replace: true } : undefined);
    }
  }, [navigate]);

  function toUserType(value?: string): UserType {
    const v = value || 'Guest';
    if (v === 'Guest' || v === 'Patient' || v === 'Doctor' || v === 'Receptionist' || v === 'Admin') {
      return v as UserType;
    }
    return 'Guest';
  }

  const role = user?.userType || user?.role;
  const userType = toUserType(role);
  const isAuthenticated = !!user;

  return (
    <AuthContext.Provider
      value={{
        user,
        userType,
        isAuthenticated,
        authReady,
        login,
        updateUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => useContext(AuthContext);
