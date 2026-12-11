import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Test configuration. MONGODB_URI is set by global-setup.ts.
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret-test-access-secret-0000';
process.env.TOKEN_HASH_SECRET = 'test-hash-secret-test-hash-secret-000000000';
process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.OTP_DEV_ECHO = 'true';
process.env.OTP_RESEND_COOLDOWN_SECONDS = '0';
process.env.SWAGGER_ENABLED = 'false';
process.env.CORS_ORIGINS = 'http://localhost:3000';
process.env.STORAGE_DRIVER = 'local';
process.env.LOCAL_STORAGE_DIR = join(tmpdir(), 'ropharma-test-storage');
process.env.EMAIL_PROVIDER = 'console';
process.env.SMS_PROVIDER = 'console';
process.env.MONGODB_URI ??='mongodb://127.0.0.1:27017/?replicaSet=rs0';
