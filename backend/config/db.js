const mongoose = require('mongoose');
const dns = require('dns');

dns.setDefaultResultOrder('ipv4first');

let cachedConnection = null;
let connectionPromise = null;
let listenersAttached = false;

const MONGO_OPTIONS = {
  serverSelectionTimeoutMS: 10000,
  connectTimeoutMS: 10000,
  socketTimeoutMS: 45000,
  maxPoolSize: 10,
  family: 4,
};

// Drop legacy UNIQUE indexes on users collection that no longer apply.
// Freshers share a section prefix (e.g. BITF26A) as rollNo and may reuse
// temporary emails, so unique constraints must be removed at the DB level.
const dropUniqueIndexes = async (conn) => {
  try {
    const usersColl = conn.connection.db.collection('users');
    const indexes = await usersColl.indexes();
    const candidateNames = ['rollNo_1', 'registrationNo_1', 'email_1', 'personalNotificationEmail_1'];
    for (const idx of indexes) {
      if (candidateNames.includes(idx.name) && idx.unique) {
        await usersColl.dropIndex(idx.name);
        console.log(`Dropped legacy unique index: ${idx.name}`);
      }
    }
  } catch (error) {
    console.warn(`Index cleanup skipped (non-fatal): ${error.message}`);
  }
};

const attachConnectionListeners = () => {
  if (listenersAttached) return;
  listenersAttached = true;

  mongoose.connection.on('disconnected', () => {
    cachedConnection = null;
    console.warn('MongoDB disconnected; next request will reconnect.');
  });

  mongoose.connection.on('error', (err) => {
    cachedConnection = null;
    console.error(`MongoDB runtime error: ${err.message}`);
  });
};

const isDnsSrvError = (error) => {
  const msg = String(error?.message || '');
  return (
    /querySrv|ENOTFOUND|EAI_AGAIN|EREFUSED|ESERVFAIL/i.test(msg) ||
    error?.code === 'ENOTFOUND' ||
    error?.code === 'ECONNREFUSED'
  );
};

const connectDB = async () => {
  // Reuse active connection (crucial for serverless & re-entrant requests).
  if (cachedConnection && mongoose.connection.readyState === 1) {
    return cachedConnection;
  }

  // Deduplicate concurrent cold-start connection attempts.
  if (connectionPromise) {
    return connectionPromise;
  }

  const DB_URI = process.env.MONGO_URI;
  if (!DB_URI) {
    throw new Error('MONGO_URI is missing from environment variables!');
  }

  attachConnectionListeners();

  if (process.env.FORCE_PUBLIC_DNS === 'true') {
    dns.setServers(['8.8.8.8', '8.8.4.4']);
  }

  connectionPromise = (async () => {
    try {
      let conn;
      try {
        conn = await mongoose.connect(DB_URI, MONGO_OPTIONS);
      } catch (firstErr) {
        // Fallback for local ISPs blocking SRV DNS lookups without breaking cloud DNS by default.
        if (isDnsSrvError(firstErr) && process.env.FORCE_PUBLIC_DNS !== 'true') {
          console.warn('Primary DNS SRV lookup failed; retrying MongoDB connection with public DNS fallback...');
          dns.setServers(['8.8.8.8', '8.8.4.4']);
          conn = await mongoose.connect(DB_URI, MONGO_OPTIONS);
        } else {
          throw firstErr;
        }
      }

      cachedConnection = conn;
      console.log(`MongoDB Connected: ${conn.connection.host}`);
      await dropUniqueIndexes(conn);
      return cachedConnection;
    } catch (error) {
      cachedConnection = null;
      console.error(`Database Connection Error: ${error.message}`);
      // CRITICAL: Never use process.exit(1) in serverless, as it kills the container!
      throw error;
    } finally {
      connectionPromise = null;
    }
  })();

  return connectionPromise;
};

module.exports = connectDB;