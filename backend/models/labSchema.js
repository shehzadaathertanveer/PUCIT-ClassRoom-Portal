const mongoose = require('mongoose');
const { ROOM_COLOR_KEYS, DEFAULT_ROOM_COLOR } = require('../utils/roomColors');

// Every lab activity definition is the same shape. `hasViva` marks the activity
// as viva gated: the marksheet then shows a second input per student (the viva,
// scored out of 10) and the marks that count towards the grade are the activity
// marks multiplied by that viva. Defaults to false so every activity created
// before this feature is unaffected.
const labEvaluationItemSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true },
  totalMarks: { type: Number, required: true, min: 1 },
    hasViva: { type: Boolean, default: false },
    assignmentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Assignment', default: null },
    refGradingEnabled: { type: Boolean, default: false },
    ownWeightage: { type: Number, default: 100, min: 0, max: 100 },
    gradingRefs: [{
      categoryKey: { type: String, default: '' },
      categoryLabel: { type: String, default: '' },
      itemTitle: { type: String, default: '' },
      weightage: { type: Number, default: 0, min: 0, max: 100 },
      isFuture: { type: Boolean, default: false },
    }],
    createdAt: { type: Date, default: Date.now }
  });

// Shared shape for a lab notice file. Kept as a sub-schema so the single legacy
// `attachment` and the new `attachments` array cannot drift apart.
const noticeAttachmentSchema = new mongoose.Schema({
  url: { type: String, default: '' },
  public_id: { type: String, default: '' },
  fileType: { type: String, default: '' },
  fileName: { type: String, default: '' }
}, { _id: false });

// Student request to re-check one specific lab result. Same shape as the
// classroom version so the UI and staff workflow can be shared.
const recheckRequestSchema = new mongoose.Schema({
  student: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  studentName: { type: String, trim: true, default: '' },
  studentRollNo: { type: String, uppercase: true, trim: true, default: '' },
  category: { type: String, required: true, trim: true },
  categoryLabel: { type: String, trim: true, default: '' },
  itemTitle: { type: String, required: true, trim: true },
  itemTotalMarks: { type: Number, default: 0 },
  title: { type: String, required: true, trim: true },
  description: { type: String, required: true, trim: true },
  status: {
    type: String,
    enum: ['PENDING', 'FALSE_ALARM', 'RESOLVED'],
    default: 'PENDING'
  },
  assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  assignedToName: { type: String, trim: true, default: '' },
  handledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  handledByName: { type: String, trim: true, default: '' },
  handledAt: { type: Date, default: null },
  marksIncreased: { type: Number, default: 0, min: 0 },
  marksDecreased: { type: Number, default: 0, min: 0 },
  penaltyApplied: { type: Number, default: 0, min: 0 },
  readBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
}, { timestamps: true });

// Auto-attendance configuration, matching the classroom shape so the shared
// AttendancePanel works identically in labs. Labs previously had no field here,
// so saved lab attendance settings were silently dropped by Mongoose.
const labAttendanceConfigSchema = new mongoose.Schema({
  autoEnabled: { type: Boolean, default: false },
  dayOfWeek: { type: Number, min: 0, max: 6, default: 1 },
  categoryKey: { type: String, default: '' },
  categoryLabel: { type: String, default: '' },
  // Fresh manual sheets start with this status; see the classroom schema.
  defaultStatus: { type: String, enum: ['A', 'P'], default: 'A' },
}, { _id: false });

const labRoomSchema = new mongoose.Schema(
  {
    labName: { 
      type: String, 
      required: [true, 'Lab name is required'], 
      trim: true 
    },
    creditHours: {
      type: Number,
      required: [true, 'Credit hours are required'],
      default: 1,
      min: [1, 'Credit hours must be at least 1']
    },
    sectionPrefix: { 
      type: String, 
      required: [true, 'Section Prefix is required'], 
      uppercase: true, 
      trim: true 
    },
    
    // Lab Grading Scheme (100% Continuous Sessional Weight by default, fully flexible)
    gradingScheme: {
      sessionalWeight: { type: Number, default: 100, min: 0, max: 100 }
    },

    // Total solid marks this lab is worth. The activity percentages configured in
    // sessionalActivities are percentages OF this total, so it only scales the
    // marks a student is awarded - the percentage itself is unaffected. Defaults
    // to 100 but stays editable, because a lab can be worth 100, 50 or 40 marks.
    totalMarks: {
      type: Number,
      default: 100,
      min: [1, 'Total lab marks must be at least 1']
    },
    
    // Max bypasses ("B") allowed per student, per category. Same semantics as
    // the classroom field: 0/absent means the category cannot be bypassed.
    bypassLimits: {
      type: Map,
      of: Number,
      default: () => new Map()
    },

    // Same palette as Classroom so a course's theory and practical halves can be
    // paired; the room type is distinguished by the hinge treatment, not colour.
    colorKey: {
      type: String,
      enum: ROOM_COLOR_KEYS,
      default: DEFAULT_ROOM_COLOR
    },
    
    // Dynamic Activity Categories Configured by Teacher
    sessionalActivities: [{
      category: { type: String, required: true, trim: true },
      allocatedMarks: { type: Number, required: true, min: 0 }
    }],

    teacher: { 
      type: mongoose.Schema.Types.ObjectId, 
      ref: 'User',
      default: null
    },
    placeholderTeacherName: { 
      type: String, 
      default: 'Faculty / TBD',
      trim: true
    },

    // TA ASSIGNMENTS
    tas: [{ 
      type: mongoose.Schema.Types.ObjectId, 
      ref: 'User' 
    }],
    taRollNumbers: [{ 
      type: String, 
      uppercase: true, 
      trim: true 
    }],

    // STUDENT ROSTER & SECURITY
    students: [{ 
      type: mongoose.Schema.Types.ObjectId, 
      ref: 'User' 
    }],
    attendanceConfig: { type: labAttendanceConfigSchema, default: () => ({}) },
    linkedRoom: {
      roomType: { type: String, enum: ['CLASSROOM','LABROOM',''], default: '' },
      room: { type: mongoose.Schema.Types.ObjectId, refPath: 'linkedRoom.roomModel', default: null },
      roomModel: { type: String, enum: ['Classroom','Labroom',''], default: '' },
      categoryMap: { type: [{ classKey: String, classLabel: String, labKey: String, labLabel: String }], default: [] },
      // True once the teacher has saved the mapping by hand; see the classroom
      // schema for why the server stops filling gaps after that.
      mapEdited: { type: Boolean, default: false },
      itemPairs: { type: [{ selfKey: String, selfTitle: String, peerKey: String, peerTitle: String, totalMarks: Number }], default: [] },
    },
    maxCapacity: { 
      type: Number, 
      default: 40,
      min: [1, 'Capacity must be at least 1'] 
    },
    approvedRollNumbers: { 
      type: [String], 
      default: [] 
    },
    regularRollNumbers: { 
      type: [String], 
      default: [] 
    },
    addDropRollNumbers: { 
      type: [String], 
      default: [] 
    },
    smartSearchRejectedRolls: {
      type: [String],
      default: []
    },

    // NOTICE BOARD FOR LAB ANNOUNCEMENTS
    notices: [{
      title: { type: String, required: true, trim: true },
      content: { type: String, required: true, trim: true },
      author: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
      authorName: { type: String, trim: true },
      authorRole: { type: String, trim: true },
      updatedAt: { type: Date },
      attachment: { type: noticeAttachmentSchema, default: () => ({}) },
      attachments: { type: [noticeAttachmentSchema], default: [] },
      createdAt: { type: Date, default: Date.now }
    }],

    // ANONYMOUS COMPLAINT / FEEDBACK BOX
    // Feedback stays anonymous: no author is stored. `readBy` tracks which staff
    // have seen each item so every TA gets their own unread count instead of one
    // shared flag, and `deletedBy`/`deletedAt` keep a soft-delete audit trail
    // without needing a second collection.
    complaints: [{
      message: { type: String, required: true, trim: true },
      createdAt: { type: Date, default: Date.now },
      readBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
      deletedAt: { type: Date, default: null },
      deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
    }],

    // Marks deducted from the specific result for a false-alarm recheck.
    recheckPenaltyMarks: { type: Number, default: 3, min: 0 },
    recheckRequests: [recheckRequestSchema],

    // 🚀 FULLY EXPANDED LAB EVALUATION STORAGE ARRAYS
    labTasks: [labEvaluationItemSchema],
    labTests: [labEvaluationItemSchema],
    quizzes: [labEvaluationItemSchema],
    assignments: [labEvaluationItemSchema],
    presentations: [labEvaluationItemSchema],
    labParticipation: [labEvaluationItemSchema],
    problemSolving: [labEvaluationItemSchema],
    vivas: [labEvaluationItemSchema],
    projects: [labEvaluationItemSchema],
    homework: [labEvaluationItemSchema],
    classParticipation: [labEvaluationItemSchema],
    specialMarks: [labEvaluationItemSchema],
    finalProject: [labEvaluationItemSchema],
    labMids: [labEvaluationItemSchema],
    labFinals: [labEvaluationItemSchema],
    labActivities: [labEvaluationItemSchema],
    labBehavior: [labEvaluationItemSchema],
    labWorksheets: [labEvaluationItemSchema],
    troubleshooting: [labEvaluationItemSchema],

    isActive: { 
      type: Boolean, 
      default: true, 
      index: true 
    },
    createdBy: { 
      type: mongoose.Schema.Types.ObjectId, 
      ref: 'User' 
    },
  },
  { 
    timestamps: true,
    strict: false 
  }
);

// Performance Indexes for Roster Lookups
labRoomSchema.index({ isActive: 1, sectionPrefix: 1 });
labRoomSchema.index({ isActive: 1, approvedRollNumbers: 1 });
labRoomSchema.index({ isActive: 1, taRollNumbers: 1 });

module.exports = mongoose.model('Labroom', labRoomSchema);
