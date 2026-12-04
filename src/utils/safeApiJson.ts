export interface SafeApiFetchResult<T = any> {
  serverAvailable: boolean;
  ok: boolean;
  status: number;
  data: T | null;
  errorMessage?: string;
}

/**
 * Safely parses a fetch() Response from `/api/*`.
 * On static hosting (GitHub Pages, Netlify, Vite preview, or proxy/auth HTML pages),
 * `/api/*` often responds with 404, 405, or 200 text/html (`<html> <head>...`) instead of JSON.
 * Treating HTML/404/405 responses as `serverAvailable: false` lets callers fall back
 * cleanly to Google Apps Script / client-side flows without throwing `Unexpected token '<'`.
 */
export async function readApiJsonSafe<T = any>(res: Response): Promise<SafeApiFetchResult<T>> {
  if (res.status === 404 || res.status === 405) {
    return { serverAvailable: false, ok: false, status: res.status, data: null };
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const rawText = await res.text();
  const trimmed = rawText.trim();

  if (contentType.includes('text/html') || trimmed.startsWith('<')) {
    return { serverAvailable: false, ok: false, status: res.status, data: null };
  }

  if (!trimmed) {
    return {
      serverAvailable: res.status < 500,
      ok: res.ok,
      status: res.status,
      data: null,
    };
  }

  try {
    const parsed = JSON.parse(trimmed) as T;
    return {
      serverAvailable: true,
      ok: res.ok,
      status: res.status,
      data: parsed,
    };
  } catch {
    return {
      serverAvailable: false,
      ok: false,
      status: res.status,
      data: null,
      errorMessage: 'รูปแบบข้อมูลตอบกลับจากเซิร์ฟเวอร์ไม่ถูกต้อง',
    };
  }
}
