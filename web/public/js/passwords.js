'use strict'
// Passwords of a StarRupture dedicated server, as the game wants them in Password.json (administrator) and PlayerPassword.json (players):
// encrypted with the public key of the game, RSA-4096, PKCS#1 v1.5. Everything is worked out where this file runs: nothing is sent.
// The container does the same with supervisor/passwords.cjs and supervisor/public.pem; a test checks that both give the same result.
const GamePasswords = (() => {
  // Public key of the server build CL131596 (the modulus of supervisor/public.pem).
  const N = BigInt('0xb3d26d32ecc0026f44299d70bf6b6e09f693a52a4c13534eb3154b28952323e4f07bb52da8d3ec5d96b4357590025c0c17ef0f3eb18fe56211698d2227af747700c2b45ae282446793deb54f93db8ced3003264cc2dbd6e95e81ccff3637aebf9039f839df03b5f5564a1ccf40d79f21213029b3b3d4a952814a24225bbf1f8bc02c45351a81fafef67ecbcfd67e903c43358f7877fa841d4fd6fa947d81de6c01125f2e95fc69115ecb1c93a65ea2c1d0aacfce86bb723dcca62da43c1be6a3c99472f9a94af3053ba643b282a28ea6cd9939f07e369cabf580ee5de8786aa54b4a26429a8059250bebf7a8375413b8a4da5323c7def87bcb03f3cd904f1fd7e6d2ac526ada1b28f8555334294af9a7bde34bc8f12aacc4275cb09fe766c44e6407a924866e01de17ab2759eadd8353acc1429e8951e2849a916921df9574989c40a911580291a36269952e8bfd104ddd0c63d4e0312ee5446ca1be2242131069fc600585f5f27da777f73b1b9ff16b77d1434aeb4c4e90daaac7c59227ba49ceb17fd7f8cdf5d7edceffe17995e9ccc837a67bb20d69377e3f6adb6138bb3e3aa2e02d7ef95ec25c9fe370a50b69abf2d40d76d06ff39b17353604df10a424d2211f468f09c3f617378543e4676902e3b3bf682f84e657c799adb95c34d6085eeb58dcfa6cc8d3cb7a454f1910b28e71b6a7388bf27e50d445cb51a454a2f7')
  const E = 65537n, K = 512, MAX = 501
  const FILES = { admin: { file: 'Password.json', min: 6 }, player: { file: 'PlayerPassword.json', min: 1 } }
  const chance = n => crypto.getRandomValues(new Uint8Array(n))
  const pow = (a, e, n) => { let r = 1n; while (e) { if (e & 1n) r = r * a % n; a = a * a % n; e >>= 1n } return r }
  /** Printable ASCII only, within the length the game takes. */
  const valid = (text, kind) => typeof text === 'string' && !!FILES[kind] && text.length >= FILES[kind].min && text.length <= MAX && /^[\x20-\x7e]+$/.test(text)
  // The block the key encrypts: 00 02, random bytes that are never zero, 00, then the password.
  function block(message, random = chance) {
    if (message.length > K - 11) throw Error('Password too long')
    const out = new Uint8Array(K)
    out[1] = 2
    for (let i = 2; i < K - message.length - 1; i++) { let x; do x = random(1)[0]; while (!x); out[i] = x }
    out.set(message, K - message.length)
    return out
  }
  const hex = bytes => Array.from(bytes, x => x.toString(16).padStart(2, '0')).join('')
  /** The encrypted password, in base64, different each time for the same password. */
  function encrypt(text, random) {
    if (typeof text !== 'string' || !/^[\x20-\x7e]+$/.test(text)) throw Error('Use printable ASCII characters only')
    const sealed = pow(BigInt('0x' + hex(block(new TextEncoder().encode(text), random))), E, N).toString(16).padStart(K * 2, '0')
    return btoa(String.fromCharCode(...sealed.match(/../g).map(x => parseInt(x, 16))))
  }
  /** The file to put in the folder of the server: {name, text}. */
  function file(text, kind, random) {
    if (!valid(text, kind)) throw Error('Invalid password')
    return { name: FILES[kind].file, text: JSON.stringify({ password: encrypt(text, random) }) + '\n' }
  }
  /** A password of 20 characters that are easy to tell apart. */
  function suggest(length = 20, random = chance) {
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#%'
    let out = ''
    while (out.length < length) { const x = random(1)[0]; if (x < 256 - 256 % letters.length) out += letters[x % letters.length] }
    return out
  }
  return { FILES, MAX, valid, block, encrypt, file, suggest, N, E, K }
})()
if (typeof module !== 'undefined' && module.exports) module.exports = GamePasswords
