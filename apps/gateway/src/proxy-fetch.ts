import { EnvHttpProxyAgent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';

export function createProxyAwareFetch(
  env: Record<string, string | undefined> = process.env,
): typeof fetch {
  const hasProxy = Boolean(
    env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy,
  );
  if (!hasProxy) {
    return fetch;
  }

  const dispatcher = new EnvHttpProxyAgent({
    httpProxy: env.HTTP_PROXY ?? env.http_proxy,
    httpsProxy: env.HTTPS_PROXY ?? env.https_proxy,
    noProxy: env.NO_PROXY ?? env.no_proxy,
  });

  return ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' || input instanceof URL ? input : input.url;
    return undiciFetch(url, {
      ...(init as UndiciRequestInit),
      dispatcher,
    }) as unknown as Promise<Response>;
  }) as typeof fetch;
}
