import axios, { type AxiosRequestConfig } from 'axios';
import { draftOwner } from '../utils/patientDraft';

export const base: string = (import.meta.env.VITE_API_URL || 'http://localhost:3000/api').replace(/\/+$/, '');

// In-memory access token storage (XSS defense: never persist raw JWT in localStorage)
let memoryAccessToken: string | null = null;

export function setAccessToken(token: string | null): void {
  memoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return memoryAccessToken;
}

export const http = axios.create({
  baseURL: base,
  withCredentials: true, // Send httpOnly cookies (refreshToken, CSRF state)
  headers: { 'Content-Type': 'application/json' },
});

interface AxiosErrorWithResponse extends Error {
  response?: {
    data?: { message?: string; error?: string; code?: string };
    status?: number;
  };
  status?: number;
}

// Request interceptor: attach bearer token from in-memory store & let browser set multipart boundary for FormData
http.interceptors.request.use((config) => {
  if (memoryAccessToken) {
    config.headers.Authorization = `Bearer ${memoryAccessToken}`;
  }
  if (typeof FormData !== 'undefined' && config.data instanceof FormData && config.headers) {
    if (typeof config.headers.delete === 'function') {
      config.headers.delete('Content-Type');
    } else {
      delete (config.headers as Record<string, unknown>)['Content-Type'];
    }
  }
  return config;
});

export interface RefreshAuthUser {
  id?: number | string;
  fullName?: string;
  role?: string;
}

export interface RefreshAuthResult {
  token: string;
  user?: RefreshAuthUser;
}

export type RefreshTokenResult = RefreshAuthResult;

// Shared single-flight refresh promise across AuthProvider mount and 401 response interceptor
let refreshPromise: Promise<RefreshAuthResult> | null = null;
let authGeneration = 0;

export function invalidateAuthSession(): void {
  authGeneration += 1;
  memoryAccessToken = null;
  refreshPromise = null;
}

export function refreshAccessToken(): Promise<RefreshAuthResult> {
  if (!refreshPromise) {
    const startGeneration = authGeneration;
    const currentPromise = axios
      .post(`${base}/auth/refresh`, {}, { withCredentials: true })
      .then((response) => {
        if (startGeneration !== authGeneration) {
          throw new Error('Phiên đăng nhập đã kết thúc');
        }
        const data = response.data?.data as Partial<RefreshAuthResult> | undefined;
        const newToken = data?.token;
        if (!newToken || typeof newToken !== 'string') {
          throw new Error('Không thể làm mới phiên đăng nhập');
        }
        setAccessToken(newToken);
        return { token: newToken, user: data?.user };
      })
      .catch((refreshErr) => {
        if (startGeneration === authGeneration) {
          setAccessToken(null);
          sessionStorage.removeItem('user_meta');
        }
        throw refreshErr;
      })
      .finally(() => {
        if (refreshPromise === currentPromise) {
          refreshPromise = null;
        }
      });
    refreshPromise = currentPromise;
  }
  return refreshPromise;
}

export const refreshAccessTokenOnce = refreshAccessToken;

// Response interceptor: handle 401 with single-flight automatic refresh token rotation
http.interceptors.response.use(
  (res) => res,
  async (err: unknown) => {
    const originalRequest = (err as { config?: AxiosRequestConfig & { _retry?: boolean } })?.config;
    const axiosError = err as {
      response?: { data?: { message?: string; error?: string; code?: string }; status?: number };
      message?: string;
    };

    // If 401 Unauthorized and not already retried and not the refresh/login/register/logout endpoint itself
    if (
      axiosError?.response?.status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !originalRequest.url?.includes('/auth/refresh') &&
      !originalRequest.url?.includes('/auth/login') &&
      !originalRequest.url?.includes('/auth/register') &&
      !originalRequest.url?.includes('/auth/logout')
    ) {
      originalRequest._retry = true;
      const previousOwner = draftOwner();

      try {
        const refreshed = await refreshAccessToken();
        // A different account may have replaced the shared refresh cookie in another tab.
        // Never replay the previous account's mutation under that new identity.
        if (refreshed?.token && previousOwner === String(refreshed.user?.id)) {
          if (originalRequest.headers) {
            originalRequest.headers.Authorization = `Bearer ${refreshed.token}`;
          }
          return http(originalRequest);
        }
        window.dispatchEvent(new Event('auth-expired'));
      } catch (refreshErr) {
        if (!getAccessToken()) {
          window.dispatchEvent(new Event('auth-expired'));
        }
        return Promise.reject(refreshErr);
      }
    }

    const message =
      axiosError?.response?.data?.message ||
      axiosError?.response?.data?.error ||
      axiosError?.message ||
      'Đã có lỗi xảy ra';

    const error: AxiosErrorWithResponse = new Error(message);
    error.response = axiosError?.response;
    error.status = axiosError?.response?.status;
    return Promise.reject(error);
  }
);
