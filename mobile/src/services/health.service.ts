import { apiFetch } from './api';

export interface HealthResponse {
  status: 'ok';
  uptime: number;
  timestamp: string;
  env: string;
}

export const getHealth = () => apiFetch<HealthResponse>('/health');
