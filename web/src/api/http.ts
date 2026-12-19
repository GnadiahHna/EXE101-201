import axios, { type AxiosRequestConfig } from 'axios';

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

// Request interceptor: attach bearer token from in-memory store
http.interceptors.request.use((config) => {
  if (memoryAccessToken) {
    config.headers.Authorization = `Bearer ${memoryAccessToken}`;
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

// Shared single-flight refresh promise across AuthProvider mount and 401 response interceptor
let refreshPromise: Promise<RefreshAuthResult> | null = null;

export function refreshAccessToken(): Promise<RefreshAuthResult> {
  if (!refreshPromise) {
    refreshPromise = axios
      .post(`${base}/auth/refresh`, {}, { withCredentials: true })
      .then((response) => {
        const data = response.data?.data as Partial<RefreshAuthResult> | undefined;
        const newToken = data?.token;
        if (!newToken || typeof newToken !== 'string') {
          throw new Error('Không thể làm mới phiên đăng nhập');
        }
        setAccessToken(newToken);
        return { token: newToken, user: data?.user };
      })
      .catch((refreshErr) => {
        setAccessToken(null);
        sessionStorage.removeItem('user_meta');
        throw refreshErr;
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

// Response interceptor: handle 401 with single-flight automatic refresh token rotation
http.interceptors.response.use(
  (res) => res,
  async (err: unknown) => {
    const originalRequest = (err as { config?: AxiosRequestConfig & { _retry?: boolean } })?.config;
    const axiosError = err as {
      response?: { data?: { message?: string; error?: string; code?: string }; status?: number };
      message?: string;
    };

    // If 401 Unauthorized and not already retried and not the refresh/login/register endpoint itself
    if (
      axiosError?.response?.status === 401 &&
      originalRequest &&
      !originalRequest._retry &&
      !originalRequest.url?.includes('/auth/refresh') &&
      !originalRequest.url?.includes('/auth/login') &&
      !originalRequest.url?.includes('/auth/register')
    ) {
      originalRequest._retry = true;

      try {
        const refreshed = await refreshAccessToken();
        if (originalRequest.headers) {
          originalRequest.headers.Authorization = `Bearer ${refreshed.token}`;
        }
        return http(originalRequest);
      } catch (refreshErr) {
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
