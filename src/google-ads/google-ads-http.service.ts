import { BadGatewayException, Injectable } from '@nestjs/common';

export class GoogleAdsHttpError extends Error {
  constructor(readonly status: number, readonly body: unknown) {
    super(`Google request failed with status ${status}`);
  }
}

@Injectable()
export class GoogleAdsHttpService {
  async get<T>(url: string, headers: Record<string, string>) {
    return this.request<T>(url, { method: 'GET', headers });
  }

  async postJson<T>(
    url: string,
    body: unknown,
    headers: Record<string, string>,
  ) {
    return this.request<T>(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  }

  async postForm<T>(url: string, body: URLSearchParams) {
    return this.request<T>(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
  }

  private async request<T>(url: string, init: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);

    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
      });
      const text = await response.text();
      const body = text ? this.parseJson(text) : {};

      if (!response.ok) {
        throw new GoogleAdsHttpError(response.status, body);
      }

      return body as T;
    } catch (error) {
      if (error instanceof GoogleAdsHttpError) {
        throw error;
      }
      throw new BadGatewayException({
        code: 'GOOGLE_ADS_UPSTREAM_UNAVAILABLE',
        message: 'Google Ads is temporarily unavailable',
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  private parseJson(value: string): unknown {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return { raw: value.slice(0, 500) };
    }
  }
}
