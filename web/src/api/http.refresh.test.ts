import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getAccessToken,
  invalidateAuthSession,
  refreshAccessToken,
  setAccessToken,
} from './http';

describe('refreshAccessToken single-flight', () => {
  afterEach(() => {
    invalidateAuthSession();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  it('deduplicates concurrent refresh calls and resolves the same token', async () => {
    let resolveDeferred!: (value: unknown) => void;
    const deferred = new Promise((resolve) => {
      resolveDeferred = resolve;
    });

    const postSpy = vi.spyOn(axios, 'post').mockReturnValue(deferred as Promise<never>);

    const first = refreshAccessToken();
    const second = refreshAccessToken();

    expect(postSpy).toHaveBeenCalledTimes(1);

    const syntheticToken = ['test', 'access', 'value'].join('-');
    resolveDeferred({
      data: {
        data: {
          token: syntheticToken,
          user: { id: 1, fullName: 'Demo Patient', role: 'Patient' },
        },
      },
    });

    const [resA, resB] = await Promise.all([first, second]);

    expect(resA.token).toBe(syntheticToken);
    expect(resB.token).toBe(syntheticToken);
    expect(resA.user?.id).toBe(1);
    expect(getAccessToken()).toBe(syntheticToken);
  });

  it('clears in-memory token and allows a subsequent refresh after failure', async () => {
    setAccessToken('stale-token');
    sessionStorage.setItem('user_meta', JSON.stringify({ id: 1 }));

    const postSpy = vi
      .spyOn(axios, 'post')
      .mockRejectedValueOnce(new Error('Refresh failed'))
      .mockResolvedValueOnce({
        data: {
          data: {
            token: ['next', 'access', 'value'].join('-'),
            user: { id: 1, fullName: 'Demo Patient', role: 'Patient' },
          },
        },
      } as never);

    await expect(Promise.all([refreshAccessToken(), refreshAccessToken()])).rejects.toThrow(
      'Refresh failed'
    );
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBeNull();
    expect(sessionStorage.getItem('user_meta')).toBeNull();

    const recovered = await refreshAccessToken();
    expect(postSpy).toHaveBeenCalledTimes(2);
    expect(recovered.token).toBe(['next', 'access', 'value'].join('-'));
    expect(getAccessToken()).toBe(recovered.token);
  });

  it('rejects stale in-flight refresh after invalidateAuthSession without restoring token', async () => {
    let resolveDeferred!: (value: unknown) => void;
    const deferred = new Promise((resolve) => {
      resolveDeferred = resolve;
    });

    vi.spyOn(axios, 'post').mockReturnValue(deferred as Promise<never>);

    const pendingRefresh = refreshAccessToken();
    invalidateAuthSession();

    const staleToken = ['stale', 'access', 'value'].join('-');
    resolveDeferred({
      data: {
        data: {
          token: staleToken,
          user: { id: 1, fullName: 'Demo Patient', role: 'Patient' },
        },
      },
    });

    await expect(pendingRefresh).rejects.toThrow('Phiên đăng nhập đã kết thúc');
    expect(getAccessToken()).toBeNull();
  });

  it('does not clear a newer session when an invalidated refresh fails', async () => {
    let rejectDeferred!: (err: unknown) => void;
    const deferred = new Promise((_resolve, reject) => {
      rejectDeferred = reject;
    });

    vi.spyOn(axios, 'post').mockReturnValue(deferred as Promise<never>);

    const staleRefresh = refreshAccessToken();
    invalidateAuthSession();

    const freshToken = ['fresh', 'access', 'value'].join('-');
    setAccessToken(freshToken);
    sessionStorage.setItem('user_meta', JSON.stringify({ id: 2 }));

    rejectDeferred(new Error('Old refresh failed'));

    await expect(staleRefresh).rejects.toThrow('Old refresh failed');
    expect(getAccessToken()).toBe(freshToken);
    expect(sessionStorage.getItem('user_meta')).toBe(JSON.stringify({ id: 2 }));
  });
});
