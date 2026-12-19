// Only AES-GCM is included in the Apps Script bundle; no WebCrypto dependency.
import { gcm } from '@noble/ciphers/aes.js';
export { gcm };
