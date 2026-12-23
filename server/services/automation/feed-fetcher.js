import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import ipaddr from 'ipaddr.js';

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_REDIRECTS = 3;

function createDeadline(timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error('Feed request timed out'));
  }, timeoutMs);

  return {
    signal: controller.signal,
    clear: () => clearTimeout(timer),
  };
}

function awaitWithSignal(promise, signal) {
  if (signal.aborted) {
    return Promise.reject(signal.reason || new Error('Feed request timed out'));
  }

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(signal.reason || new Error('Feed request timed out'));
    };

    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };

    signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      }
    );

    if (signal.aborted) {
      onAbort();
    }
  });
}

function validateUrl(value) {
  let url;

  try {
    url = new URL(value);
  } catch {
    throw new Error('Feed URL is invalid');
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Feed URL must use HTTP or HTTPS');
  }

  if (url.username || url.password) {
    throw new Error('Feed URL credentials are not permitted');
  }

  const expectedPort = url.protocol === 'https:' ? '443' : '80';

  if (url.port && url.port !== expectedPort) {
    throw new Error('Feed URL uses an unsupported port');
  }

  if (!url.hostname) {
    throw new Error('Feed URL hostname is missing');
  }

  return url;
}

function isPublicAddress(address) {
  try {
    const parsed = ipaddr.parse(address);

    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) {
      return isPublicAddress(parsed.toIPv4Address().toString());
    }

    return parsed.range() === 'unicast';
  } catch {
    return false;
  }
}

async function resolvePublicAddresses(hostname, signal) {
  hostname = normalizeHostname(hostname);
  if (signal.aborted) {
    throw signal.reason || new Error('Feed request timed out');
  }

  if (ipaddr.isValid(hostname)) {
    if (!isPublicAddress(hostname)) {
      throw new Error('Feed URL resolves to a non-public address');
    }

    return [hostname];
  }

  const records = await awaitWithSignal(
    dns.lookup(hostname, {
      all: true,
      verbatim: true,
    }),
    signal
  );

  if (!records.length || records.some((record) => !isPublicAddress(record.address))) {
    throw new Error('Feed hostname resolves to a non-public address');
  }

  return records.map((record) => record.address);
}

function requestOnce(url, address, signal) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const isHttps = url.protocol === 'https:';
    if (signal.aborted) {
      reject(signal.reason || new Error('Feed request timed out'));
      return;
    }

    const options = {
      protocol: url.protocol,
      hostname: address,
      port: url.port || (isHttps ? 443 : 80),
      method: 'GET',
      path: `${url.pathname}${url.search}`,
      headers: {
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, application/json;q=0.9, */*;q=0.1',
        'User-Agent': 'TechBlogAI-JobDiscovery/1.0',
        Host: url.host,
        'Accept-Encoding': 'identity',
      },
      timeout: REQUEST_TIMEOUT_MS,
    };

    if (isHttps) {
      const tlsHostname = normalizeHostname(url.hostname);
      options.servername = netIsIP(tlsHostname) ? undefined : tlsHostname;
      options.rejectUnauthorized = true;
      options.checkServerIdentity = (_hostname, cert) =>
        tls.checkServerIdentity(tlsHostname, cert);
    }

    const request = transport.request(options, (response) => {
      const status = response.statusCode || 0;
      response.once('end', cleanupAbort);

      response.once('error', (error) => {
        cleanupAbort();
        reject(error);
      });

      response.once('close', () => {
        cleanupAbort();

        if (!response.complete) {
          reject(new Error('Feed response closed before completion'));
        }
      });

      if ([301, 302, 303, 307, 308].includes(status)) {
        const location = response.headers.location;

        response.resume();

        if (!location || !location.trim()) {
          reject(new Error('Feed redirect is missing a Location header'));
          return;
        }

        resolve({
          status,
          location,
          body: null,
        });
        return;
      }

      if (status < 200 || status >= 300) {
        response.resume();
        reject(new Error(`Feed returned HTTP ${status}`));
        return;
      }

      const contentLength = Number(response.headers['content-length']);

      if (
        Number.isFinite(contentLength) &&
        contentLength > MAX_RESPONSE_BYTES
      ) {
        response.destroy();
        reject(new Error('Feed response exceeds the size limit'));
        return;
      }

      const chunks = [];
      let totalBytes = 0;

      response.on('data', (chunk) => {
        totalBytes += chunk.length;

        if (totalBytes > MAX_RESPONSE_BYTES) {
          response.destroy(
            new Error('Feed response exceeds the size limit')
          );
          return;
        }

        chunks.push(chunk);
      });

      response.on('end', () => {
        resolve({
          status,
          location: null,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });

      response.on('error', reject);
    });

    request.on('timeout', () => {
      request.destroy(new Error('Feed request timed out'));
    });

    request.on('error', (error) => {
      cleanupAbort();
      reject(error);
    });

    const onAbort = () => {
      request.destroy(signal.reason || new Error('Feed request timed out'));
    };

    const cleanupAbort = () => {
      signal.removeEventListener('abort', onAbort);
    };

    signal.addEventListener('abort', onAbort, { once: true });

    request.end();
  });
}

function netIsIP(value) {
  return ipaddr.isValid(value);
}

function normalizeHostname(hostname) {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

export async function fetchSecureFeed(inputUrl) {
  const deadline = createDeadline(REQUEST_TIMEOUT_MS);

  try {
    let currentUrl = validateUrl(inputUrl);

    for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount++) {
      const addresses = await resolvePublicAddresses(
        currentUrl.hostname,
        deadline.signal
      );

      let response;
      let lastError;

      for (const address of addresses) {
        try {
          response = await requestOnce(
            currentUrl,
            address,
            deadline.signal
          );

          lastError = null;
          break;
        } catch (error) {
          if (deadline.signal.aborted) {
            throw deadline.signal.reason || new Error('Feed request timed out');
          }

          lastError = error;
        }
      }

      if (!response) {
        throw lastError || new Error('Unable to retrieve feed');
      }

      if (!response.location) {
        return response.body;
      }

      if (redirectCount === MAX_REDIRECTS) {
        throw new Error('Feed exceeded the redirect limit');
      }

      currentUrl = validateUrl(
        new URL(response.location, currentUrl).toString()
      );
    }

    throw new Error('Unable to retrieve feed');
  } finally {
    deadline.clear();
  }
}
