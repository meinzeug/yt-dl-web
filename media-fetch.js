import { Agent, ProxyAgent } from 'undici';
import { mediaProxy, mediaProxyError } from './media-proxy.js';

let proxyUrl;
let dispatcher;

export function resetMediaConnections() {
  void dispatcher?.destroy().catch(() => {});
  dispatcher = undefined;
}

// Use a dedicated dispatcher for the route, including redirects. Never consult
// the desktop's HTTP_PROXY, NO_PROXY or an application-wide fetch dispatcher.
export async function mediaFetch(input, init) {
  const url = mediaProxy();
  if (url === null) throw new Error('Bitte wähle zuerst einen Internetzugang in den Einstellungen.');
  if (!dispatcher || url !== proxyUrl) {
    resetMediaConnections();
    dispatcher = url ? new ProxyAgent(url) : new Agent();
    proxyUrl = url;
  }
  try {
    return await fetch(input, { ...init, dispatcher });
  } catch (error) {
    if (url && !init?.signal?.aborted && /ECONNREFUSED|proxy|tunnel/i.test(error.cause?.code + ' ' + error.cause?.message)) {
      throw mediaProxyError('ProxyError') || error;
    }
    throw error;
  }
}
