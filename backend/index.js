const dotenv = require('dotenv');

// 1. MUST BE AT THE VERY TOP: Catch synchronous runtime errors
process.on('uncaughtException', (err) => {
  console.error('UNCAUGHT EXCEPTION! Shutting down process...');
  console.error(err.stack); // <-- Print the full stack trace here!
  process.exit(1);
});

const path = require('path');
const fs = require('fs');

// Load backend/.env first (preferred), then config/config.env as a legacy
// fallback. Real process env vars (e.g. from Render) always win, and a blank
// `KEY=` line in one file never shadows a real value from another file or the
// dashboard. This keeps stale/empty local values from silently disabling email.
const loadEnvFile = (file) => {
  if (!fs.existsSync(file)) return;
  const parsed = dotenv.parse(fs.readFileSync(file));
  for (const [key, value] of Object.entries(parsed)) {
    const existing = process.env[key];
    if (existing !== undefined && existing !== '') continue;
    if (value === '' && existing !== undefined) continue;
    process.env[key] = value;
  }
};

loadEnvFile(path.join(__dirname, '.env'));
loadEnvFile(path.join(__dirname, 'config/config.env'));

const app = require('./app');
const connectDB = require('./config/db');

const PORT = process.env.PORT || 5000;

// Initialize Database connection
connectDB()
  .then(() => {
    const server = app.listen(PORT, () => {
      console.log(`PUCIT Portal Server running on port ${PORT}...`);
    });

    const assignmentController = require('./controller/assignmentController');
    const runAssignmentReminders = () => assignmentController.runRemindersInternal()
      .then((result) => {
        if (result.reminderEmailsSent > 0) console.log(`Assignment reminders sent: ${result.reminderEmailsSent}`);
      })
      .catch((err) => console.warn('Assignment reminder sweep failed:', err?.message || err));
    setTimeout(runAssignmentReminders, 30 * 1000);
    const reminderTimer = setInterval(runAssignmentReminders, 10 * 60 * 1000);
    reminderTimer.unref();

    process.on('unhandledRejection', (err) => {
      console.error('UNHANDLED REJECTION! Gracefully closing server...');
      console.error(err.name, err.message);
      server.close(() => {
        process.exit(1);
      });
    });
  })
  .catch((err) => {
    console.error('Failed to initialize database connection on boot:', err);
    process.exit(1);
  });

module.exports = app;