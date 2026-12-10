/**
 * One-off migration: re-derive every cached room grade after the weighting
 * algorithm changed from pooled marks to an equal weight per evaluation.
 *
 * Marks written before that change still carry the old cached
 * `studentClassPercentage` / `studentLabPercentage`, letter grade and grade
 * point. The live breakdowns are recomputed on read, but the leaderboard,
 * transcript and exports read the cached values, so they would keep describing
 * the old maths until each mark happened to be saved again.
 *
 * Usage:
 *   node scripts/recalculateAllGrades.js            # report only
 *   node scripts/recalculateAllGrades.js --apply    # write changes
 */

const path = require('path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');

dotenv.config({ path: path.join(__dirname, '..', '.env'), override: false, quiet: true });
dotenv.config({ path: path.join(__dirname, '..', 'config', 'config.env'), override: false, quiet: true });

const Classroom = require('../models/classRoomSchema');
const Labroom = require('../models/labSchema');
const { recalculateClassroomGrades, recalculateLabGrades } = require('../utils/recalculateGrades');

const run = async () => {
  const apply = process.argv.includes('--apply');
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is not set; cannot recalculate grades.');

  await mongoose.connect(uri);

  const classrooms = await Classroom.find({}).select('_id').lean();
  const labrooms = await Labroom.find({}).select('_id').lean();

  if (!apply) {
    console.log(`Dry run: ${classrooms.length} classroom(s), ${labrooms.length} labroom(s).`);
    console.log('Re-run with --apply to re-save the cached percentages.');
    await mongoose.disconnect();
    return;
  }

  let classroomUpdated = 0;
  let classroomFailed = 0;
  let labUpdated = 0;
  let labFailed = 0;

  for (const room of classrooms) {
    const result = await recalculateClassroomGrades(room._id);
    classroomUpdated += result.updated;
    classroomFailed += result.failed;
  }

  for (const room of labrooms) {
    const result = await recalculateLabGrades(room._id);
    labUpdated += result.updated;
    labFailed += result.failed;
  }

  console.log(`Classroom marks updated: ${classroomUpdated} (failed: ${classroomFailed})`);
  console.log(`Lab marks updated: ${labUpdated} (failed: ${labFailed})`);

  await mongoose.disconnect();
};

run().catch((err) => {
  console.error('Grade recalculation failed:', err);
  mongoose.disconnect().finally(() => process.exit(1));
});
