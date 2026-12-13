const mongoose = require('mongoose');

const attendanceRecordSchema = new mongoose.Schema({
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  status: { type: String, enum: ['P', 'A'], default: 'A' },
  // AUTO records are driven by marks; MANUAL by staff sheet.
  source: { type: String, enum: ['MANUAL', 'AUTO'], default: 'MANUAL' },
  autoRef: {
    categoryKey: { type: String, default: '' },
    itemTitle: { type: String, default: '' },
  },
  markedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  markedByName: { type: String, default: '' },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  updatedByName: { type: String, default: '' },
}, { _id: false });

const attendanceSchema = new mongoose.Schema({
  roomType: { type: String, enum: ['CLASSROOM', 'LABROOM'], required: true, index: true },
  room: { type: mongoose.Schema.Types.ObjectId, required: true, index: true, refPath: 'roomModel' },
  roomModel: { type: String, enum: ['Classroom', 'Labroom'], required: true },
  // Normalized date key YYYY-MM-DD (local/portal date as entered).
  date: { type: String, required: true, trim: true },
  records: [attendanceRecordSchema],
  // AUTO, MANUAL, or MIXED (manual + auto merged on same date).
  source: { type: String, enum: ['MANUAL', 'AUTO', 'MIXED'], default: 'MANUAL' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  createdByName: { type: String, default: '' },
  lastUpdatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  lastUpdatedByName: { type: String, default: '' },
}, { timestamps: true });

attendanceSchema.index({ roomType: 1, room: 1, date: 1 }, { unique: true });

module.exports = mongoose.model('Attendance', attendanceSchema);
