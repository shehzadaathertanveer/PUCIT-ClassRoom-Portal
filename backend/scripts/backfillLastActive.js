/**
 * One-off migration: initialise `lastActive` for existing user accounts.
 *
 * Requirement: every account starts with its last-active value set to the day
 * the account was made (createdAt). New accounts get this automatically from
 * the User schema pre-save hook, and the API also falls back to createdAt for
 * legacy documents. This script writes the explicit field for existing rows.
 *
 * Safe to re-run: it only touches users whose `lastActive` is missing or null.
 *
 * Usage:
 *   node scripts/backfillLastActive.js            # report only
 *   node scripts/backfillLastActive.js --apply    # write changes
 */

const path = require('path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config({ path: path.join(__dirname, '..', '.env'), override: false, quiet: true });
dotenv.config({ path: path.join(__dirname, '..', 'config', 'config.env'), override: false, quiet: true });

const run = async () => {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is not set; cannot run the migration.');

  await mongoose.connect(uri);

  const users = mongoose.connection.collection('users');
  const missingFilter = {
    $or: [{ lastActive: { $exists: false } }, { lastActive: null }],
  };

  const count = await users.countDocuments(missingFilter);
  console.log(`Found ${count} user account(s) without lastActive.`);

  if (apply && count > 0) {
    const result = await users.updateMany(missingFilter, [
      {
        $set: {
          lastActive: {
            $ifNull: ['$lastActive', { $ifNull: ['$createdAt', '$$NOW'] }],
          },
        },
      },
    ]);
    console.log(`Backfilled lastActive for ${result.modifiedCount} user account(s).`);
  } else if (!apply && count > 0) {
    console.log('This was a dry run. Re-run with --apply to write the changes.');
  }

  await mongoose.disconnect();
};

run().catch(async (err) => {
  console.error('Backfill lastActive failed:', err.message);
  try {
    await mongoose.disconnect();
  } catch {
    /* already closed */
  }
  process.exit(1);
});
