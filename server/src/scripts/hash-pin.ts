import bcrypt from 'bcryptjs';

const pin = process.argv[2];

if (!pin) {
  console.error('Usage: npm run hash-pin -- <YOUR_PIN_OR_PASSWORD>');
  process.exit(1);
}

const hash = bcrypt.hashSync(pin.trim(), 10);
console.log('\nPaste this into your .env file:\n');
console.log(`AUTH_PIN_HASH=${hash}\n`);
