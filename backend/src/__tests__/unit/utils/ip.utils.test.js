'use strict';

const { normalizarIp } = require('../../../utils/ip.utils');

describe('normalizarIp', () => {
  it.each([
    ['1.2.3.4', '1.2.3.4'],
    ['::ffff:1.2.3.4', '1.2.3.4'],
    ['2a02:9130:88c1:2b00:1c2b:9aff:fe12:3456', '2a02:9130:88c1:2b00::/64'],
    ['2A02:9130:88C1:2B00::1', '2a02:9130:88c1:2b00::/64'],
    // Abreviadas: el «::» se expande antes de cortar
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['2001:db8::2', '2001:db8:0:0::/64'],
    ['2001:db8:0:0:5::', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    [undefined, 'desconocida'],
  ])('%s → %s', (ip, clave) => {
    expect(normalizarIp(ip)).toBe(clave);
  });
});
