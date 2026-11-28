"use strict";

// Used by both game servers for a browser navigation link. The operator controls
// this setting. Request parameters, forwarded headers and room data are never
// used to discover a wallet server.
function publicHost(host) {
  if (host.startsWith("[")) {
    // Standard global unicast, excluding special-use, transition and example
    // prefixes. IPv4-mapped, link-local and unique-local addresses fall outside it.
    return /^\[[23][0-9a-f]{3}:/.test(host) &&
      !/^\[(?:2001:(?:[01]?[0-9a-f]{0,2}|db8):|2001::|2002:|3fff:)/.test(host);
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b, c] = host.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && ((b === 0 && (c === 0 || c === 2)) ||
        (b === 88 && c === 99) || b === 168)) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
  }
  const labels = host.split(".");
  if (labels.length < 2 || host.length > 253 || !labels.every(value => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value))) return false;
  return !["localhost","local","localdomain","lan","internal","intranet","home","corp","test","example","invalid","onion","arpa"].includes(labels.at(-1));
}

function depositGameOrigin(value) {
  if (typeof value !== "string" || value.length > 512) return null;
  const setting = value.trim();
  // Reject sensitive path/query/fragment/userinfo and ambiguous URL syntax,
  // including empty delimiters and values a URL parser would otherwise discard.
  if (!/^https:\/\/[a-z0-9.:[\]-]+\/?$/i.test(setting)) return null;
  try {
    const url = new URL(setting);
    return url.protocol === "https:" && url.port !== "0" && publicHost(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

module.exports = depositGameOrigin;
