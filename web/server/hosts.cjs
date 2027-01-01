'use strict';
// Addresses the Steam sign-in accepts. The proof given by Steam names the site it was made for, and that name is compared with the
// address of the request (Host), chosen by the caller: without this list, another site offering "Sign in through Steam" could replay
// here the proof of an administrator who signed in there. A name of the local network cannot be such a site; a public one is declared.

const { isLocalAddress } = require('./tls.cjs');

const LOCAL_NAME = /(?:^|\.)(?:localhost|local|lan|home|internal|home\.arpa)$/;

/** Host header without its port, in lower case ("[::1]:8780" gives "::1"). */
function hostName(host) {
  const h = String(host || '').trim().toLowerCase();
  const v6 = /^\[([0-9a-f:.]+)\](?::\d+)?$/.exec(h);
  return v6 ? v6[1] : h.replace(/:\d+$/, '').replace(/\.$/, '');
}
const isIp = (h) => h.includes(':') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(h);

/** "atlas.example.com, https://other.example" gives the names alone. */
const parseHosts = (text) => [...new Set(String(text || '').split(/[\s,;]+/).map((x) => hostName(x.replace(/^[a-z]+:\/\//i, '').replace(/\/.*$/, ''))).filter(Boolean))];

function isLocalHost(host) {
  const h = hostName(host);
  if (!h) return false;
  if (isIp(h)) return isLocalAddress(h);
  return !h.includes('.') || LOCAL_NAME.test(h);
}

/** declared: names declared by the administrator; own: public IP address of this server, or null. */
function isAllowedHost(host, declared, own = null) {
  const h = hostName(host);
  return isLocalHost(h) || declared.includes(h) || Boolean(own && isIp(h) && h === hostName(own));
}

module.exports = { hostName, parseHosts, isLocalHost, isAllowedHost };
