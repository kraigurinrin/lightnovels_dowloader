import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';

// IPv4 rules also match IPv4-mapped IPv6 addresses (::ffff:a.b.c.d)
const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3]
]) {
  blocked.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['::', 127],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8]
]) {
  blocked.addSubnet(address, prefix, 'ipv6');
}

/**
 * True for loopback, LAN, link-local (cloud metadata) and other non-public addresses.
 * @param {string} address
 * @returns {boolean}
 */
export function isPrivateAddress(address) {
  const family = net.isIP(address);
  if (!family) return false;
  return blocked.check(address, family === 6 ? 'ipv6' : 'ipv4');
}

function privateAddressError(host) {
  const err = new Error(`Refusing to connect to a private address (${host}).`);
  err.code = 'PRIVATE_ADDRESS';
  return err;
}

/** Throws if a URL hostname is itself a private IP (literal IPs never reach DNS lookup). */
export function assertPublicHostname(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '');
  if (isPrivateAddress(host)) throw privateAddressError(host);
}

// Checking the address being connected to also covers DNS names that point at private IPs
function publicOnlyLookup(hostname, options, callback) {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) {
      callback(err);
      return;
    }
    const addresses = Array.isArray(address) ? address.map((a) => a.address) : [address];
    if (addresses.some(isPrivateAddress)) {
      callback(privateAddressError(hostname));
      return;
    }
    callback(null, address, family);
  });
}

/** Axios options that only allow connections to public addresses, redirects included. */
export const publicOnlyRequestOptions = {
  httpAgent: new http.Agent({ lookup: publicOnlyLookup }),
  httpsAgent: new https.Agent({ lookup: publicOnlyLookup }),
  beforeRedirect: (options) => assertPublicHostname(options.hostname)
};
