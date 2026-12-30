// =============================================================================
// UCSS Web — API Client
// =============================================================================

export interface ApiSuccess<T> {
  ok: true;
  data: T;
  meta?: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
  };
}

export interface ApiError {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');

export function resolveUrl(endpoint: string): string {
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) return endpoint;
  return `${API_BASE}${endpoint.startsWith('/') ? '' : '/'}${endpoint}`;
}

/** An answer the server gave on purpose, with its machine-readable code. */
export class RequestError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) { super(message); }
}
const OFFLINE = 'UCSS cannot be reached. Check your internet connection, then try again.';
export const isOffline = (error: unknown) => error instanceof RequestError && error.status === 0;

/** Fired when the server no longer accepts this login, so the app can go back to the sign-in page. */
export const SIGNED_OUT = 'ucss:signed-out';

class ApiClient {
  private accessToken: string | null = null;
  private refreshTokenValue: string | null = null;
  private refreshPromise: Promise<boolean> | null = null;

  constructor() {
    if (typeof window !== 'undefined') {
      this.accessToken = localStorage.getItem('ucss_access_token');
      this.refreshTokenValue = localStorage.getItem('ucss_refresh_token');
    }
  }

  setToken(token: string | null) {
    this.accessToken = token;
    if (typeof window !== 'undefined') {
      if (token) {
        localStorage.setItem('ucss_access_token', token);
      } else {
        localStorage.removeItem('ucss_access_token');
      }
    }
  }

  setRefreshToken(token: string | null) {
    this.refreshTokenValue = token;
    if (typeof window !== 'undefined') {
      if (token) {
        localStorage.setItem('ucss_refresh_token', token);
      } else {
        localStorage.removeItem('ucss_refresh_token');
      }
    }
  }

  getToken(): string | null {
    if (!this.accessToken && typeof window !== 'undefined') {
      this.accessToken = localStorage.getItem('ucss_access_token');
    }
    return this.accessToken;
  }

  getRefreshToken(): string | null {
    if (!this.refreshTokenValue && typeof window !== 'undefined') {
      this.refreshTokenValue = localStorage.getItem('ucss_refresh_token');
    }
    return this.refreshTokenValue;
  }

  async request<T>(
    endpoint: string,
    options: RequestInit = {},
    retryOnAuth = true,
  ): Promise<ApiSuccess<T>> {
    const headers: Record<string, string> = {
      ...(options.headers as Record<string, string>),
    };

    const token = this.getToken();
    if (token && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    if (!(options.body instanceof FormData) && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(resolveUrl(endpoint), {
      ...options,
      headers,
      credentials: 'include', // for HttpOnly refresh cookie
    }).catch(() => { throw new RequestError(OFFLINE, 'OFFLINE', 0); });

    if (res.status === 401 && retryOnAuth && !endpoint.includes('/auth/refresh') && !endpoint.includes('/auth/login') && !endpoint.includes('/auth/register')) {
      // Attempt token refresh
      const refreshed = await this.refreshToken();
      if (refreshed) {
        return this.request<T>(endpoint, options, false);
      }
    }

    const data = (await res.json().catch(() => null)) as ApiResponse<T> | null; // a proxy's error page is not JSON
    if (!res.ok || !data?.ok) {
      const err = data && !data.ok ? data.error : undefined;
      throw new RequestError(err?.message || `The server had a problem (${res.status}). Try again in a moment.`, err?.code ?? 'REQUEST_FAILED', res.status);
    }

    return data as ApiSuccess<T>;
  }

  /** URL that streams one file. Its token reads only that file, so the login token never ends up in a link. */
  async fileUrl(fileId: string, kind: 'stream' | 'download'): Promise<string> {
    const { data } = await this.request<{ token: string }>(`/api/files/${fileId}/link`, { method: 'POST' });
    return resolveUrl(`/api/files/${fileId}/${kind}?token=${encodeURIComponent(data.token)}`);
  }

  /** A download link to give to someone else. */
  async shareUrl(fileId: string): Promise<{ url: string; expiresAt: string }> {
    const { data } = await this.request<{ token: string; expiresAt: string }>(`/api/files/${fileId}/share`, { method: 'POST' });
    return { url: new URL(resolveUrl(`/api/files/shared/${data.token}`), window.location.href).href, expiresAt: data.expiresAt };
  }

  /** Hands the file to the browser's own downloader, so large files go to disk instead of memory. */
  async download(fileId: string): Promise<void> {
    const url = await this.fileUrl(fileId, 'download');
    // Ask for one byte first: a plain link would save the server's error message as a file.
    const probe = await fetch(url, { headers: { Range: 'bytes=0-0' } }).catch(() => { throw new RequestError(OFFLINE, 'OFFLINE', 0); });
    if (!probe.ok && probe.status !== 416) {
      const body = (await probe.json().catch(() => null)) as ApiError | null;
      throw new RequestError(body?.error.message ?? `The drive did not answer (${probe.status}).`, body?.error.code ?? 'REQUEST_FAILED', probe.status);
    }
    void probe.body?.cancel();
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async refreshToken(): Promise<boolean> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      try {
        const storedRefreshToken = this.getRefreshToken();
        const res = await fetch(resolveUrl('/api/auth/refresh'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: storedRefreshToken ? JSON.stringify({ refreshToken: storedRefreshToken }) : undefined,
          credentials: 'include',
        });

        if (res.ok) {
          const body: ApiSuccess<{ accessToken: string; refreshToken?: string }> = await res.json();
          if (body.ok && body.data.accessToken) {
            this.setToken(body.data.accessToken);
            if (body.data.refreshToken) {
              this.setRefreshToken(body.data.refreshToken);
            }
            return true;
          }
        }

        // Only clear tokens if the refresh endpoint explicitly rejected them (401/403)
        if (res.status === 401 || res.status === 403) {
          const wasSignedIn = Boolean(this.accessToken);
          this.setToken(null);
          this.setRefreshToken(null);
          if (wasSignedIn) window.dispatchEvent(new Event(SIGNED_OUT));
        }
        return false;
      } catch {
        return false;
      } finally {
        this.refreshPromise = null;
      }
    })();

    return this.refreshPromise;
  }
}

export const api = new ApiClient();

export function formatBytes(bytesStr: string | number | bigint): string {
  try {
    const bytes = typeof bytesStr === 'bigint' ? Number(bytesStr) : Number(bytesStr);
    if (isNaN(bytes) || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(sizes.length - 1, Math.max(0, Math.floor(Math.log(bytes) / Math.log(k))));
    const value = bytes / Math.pow(k, i);
    // Short numbers read at a glance: "43 MB", "4.3 GB".
    return parseFloat(value.toFixed(i === 0 ? 0 : i >= 3 || value < 10 ? 1 : 0)) + ' ' + sizes[i];
  } catch {
    return '0 B';
  }
}

export interface PublicConfig {
  registrationOpen: boolean;
  firstRun: boolean;
  googleConfigured: boolean;
  sampleMode: boolean;
  googleRedirectUri: string;
  maxUploadBytes: number;
  webdavUrl: string;
}

/** POSTs multipart form data with upload progress (fetch can't report it). Aborting the signal stops it. */
export function uploadWithProgress<T>(
  endpoint: string,
  form: FormData,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', resolveUrl(endpoint));
    const token = api.getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new RequestError('The connection broke before UCSS could confirm this file. Look in your files before sending it again.', 'OFFLINE', 0));
    xhr.onabort = () => reject(new RequestError('You stopped this upload. Nothing was saved.', 'STOPPED', 0));
    xhr.onload = () => {
      let body: ApiResponse<T> | null = null;
      try { body = JSON.parse(xhr.responseText); } catch { /* non-JSON error page */ }
      if (xhr.status >= 200 && xhr.status < 300 && body?.ok) return resolve(body.data);
      const err = body && !body.ok ? body.error : undefined;
      reject(new RequestError(err?.message || `Upload failed (${xhr.status})`, err?.code ?? 'REQUEST_FAILED', xhr.status));
    };
    if (signal.aborted) return xhr.onabort!(new ProgressEvent('abort'));
    signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}

/** Copies text; plain-http pages have no clipboard API, so fall back to the old way. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = Object.assign(document.createElement('textarea'), { value: text });
    (document.querySelector('dialog[open]') ?? document.body).append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}
