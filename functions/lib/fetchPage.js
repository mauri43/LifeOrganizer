const dns = require('node:dns');
const https = require('node:https');
const net = require('node:net');
const axios = require('axios');
const { normalizeUrl } = require('./links');

const MAX_PAGE_BYTES = 10 * 1024 * 1024;

const privateRanges = new net.BlockList();
[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
].forEach(([address, prefix]) => privateRanges.addSubnet(address, prefix, 'ipv4'));

function isPublicAddress(address) {
  if (net.isIPv4(address)) return !privateRanges.check(address, 'ipv4');
  // Only global unicast IPv6, minus the 6to4 and NAT64/Teredo style ranges that embed IPv4
  return /^[23]/.test(address) && !/^(2002|2001:0{0,4}):/i.test(address);
}

// Checked at connection time, so a hostname can't be pointed at an internal address.
function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || !addresses.every(({ address }) => isPublicAddress(address))) {
      return callback(new Error('Address is not public'));
    }
    return options.all
      ? callback(null, addresses)
      : callback(null, addresses[0].address, addresses[0].family);
  });
}

const httpsAgent = new https.Agent({ lookup: publicLookup });

async function fetchPage(url, { responseType = 'text' } = {}) {
  const response = await axios.get(url, {
    timeout: 12000,
    responseType,
    httpsAgent,
    maxContentLength: MAX_PAGE_BYTES,
    maxRedirects: 5,
    beforeRedirect: (options) => {
      if (options.protocol !== 'https:' || !normalizeUrl(options.href)) {
        throw new Error('Redirected to an unsupported address');
      }
    },
    headers: { 'User-Agent': 'Mozilla/5.0', 'Accept-Language': 'en-US,en;q=0.9' },
  });
  return {
    data: response.data,
    finalUrl: response.request?.res?.responseUrl || url,
  };
}

module.exports = { fetchPage, isPublicAddress, publicLookup };
