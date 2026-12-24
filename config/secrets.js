/**
 * Secrets the backend refuses to start without.
 *
 * JWT_SECRET used to be a literal in VerifyToken.js, router/SalesTeam.js and
 * two scripts. Anyone who could read the repository could sign a token for any
 * role - md included - and on an internet-facing backend that is every record
 * in the system, no password needed. It comes from the environment now.
 *
 * A missing value stops the process instead of falling back to a default: a
 * backend running on a guessable secret is worse than one that will not boot,
 * because nothing about it looks wrong until the day it is robbed.
 */
require('dotenv').config();

const JWT_SECRET = String(process.env.JWT_SECRET || '').trim();

if (!JWT_SECRET) {
  console.error(
    '\n  JWT_SECRET is not set, so tokens cannot be signed or verified.\n' +
    '\n  Add it to .env:\n' +
    '    JWT_SECRET = <at least 32 random characters>\n' +
    '\n  Generate one with:\n' +
    '    node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"\n' +
    '\n  Changing the value signs everybody out once. That is expected.\n'
  );
  process.exit(1);
}

if (JWT_SECRET.length < 32) {
  console.warn('  Warning: JWT_SECRET is under 32 characters. Use a longer one.');
}

module.exports = { JWT_SECRET };
