const mongoose = require('mongoose');
const { ROOM_COLOR_KEYS, DEFAULT_ROOM_COLOR } = require('../utils/roomColors');

const vivaGateFields = {
  hasViva: { type: Boolean, default: false }
};

const evaluationItemSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true },
  totalMarks: { type: Number, required: true, min: 1 },
    ...vivaGateFields,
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
  }, { _id: true });

const singleEvaluationSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, default: 'Exam' },
  totalMarks: { type: Number, required: true, min: 1, default: 30 },
  ...vivaGateFields,
  // Exam slots are referenceable too, so they carry the same referenced-grading
  // configuration as list activities. Without these fields Mongoose would strip
  // a teacher's reference setup when the slot is saved.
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
}, { _id: false });

const noticeAttachmentSchema = new mongoose.Schema({
  url: { type: String, default: '' },
  public_id: { type: String, default: '' },
  fileType: { type: String, default: '' },
  fileName: { type: String, default: '' }
}, { _id: false });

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

const attendanceConfigSchema = new mongoose.Schema({
  autoEnabled: { type: Boolean, default: false },
  // 0=Sunday..6=Saturday
  dayOfWeek: { type: Number, min: 0, max: 6, default: 1 },
  // category key like 'labTasks', 'quizzes' (matches mark/lab schema keys)
  categoryKey: { type: String, default: '' },
  categoryLabel: { type: String, default: '' },
  // Fresh manual sheets start with this status. 'A' (default) keeps the old
  // behaviour; teachers can switch to 'P' to mark only the absentees.
  defaultStatus: { type: String, enum: ['A', 'P'], default: 'A' },
}, { _id: false });

const classroomSchema = new mongoose.Schema(
  {
    className: { 
      type: String, 
      required: [true, 'Classroom name is required'], 
      trim: true 
    },
    creditHours: {
      type: Number,
      required: [true, 'Credit hours are required'],
      default: 3,
      min: [1, 'Credit hours must be at least 1']
    },
    sectionPrefix: { 
      type: String, 
      required: [true, 'Section Prefix is required'], 
      uppercase: true, 
      trim: true 
    },
    gradingScheme: {
      sessionalWeight: { type: Number, default: 25, min: 0 },
      midsWeight: { type: Number, default: 35, min: 0 },
      finalsWeight: { type: Number, default: 40, min: 0 }
    },
    bypassLimits: {
      type: Map,
      of: Number,
      default: () => new Map()
    },
    attendanceConfig: { type: attendanceConfigSchema, default: () => ({}) },
  linkedRoom: {
    roomType: { type: String, enum: ['LABROOM','CLASSROOM',''], default: '' },
    room: { type: mongoose.Schema.Types.ObjectId, refPath: 'linkedRoom.roomModel', default: null },
    roomModel: { type: String, enum: ['Labroom','Classroom',''], default: '' },
    categoryMap: { type: [{ classKey: String, classLabel: String, labKey: String, labLabel: String }], default: [] },
    // True once the teacher has saved the mapping by hand. While it is false the
    // server may fill in obvious counterparts for newly configured sessional
    // activities; afterwards the stored map is left exactly as they set it.
    mapEdited: { type: Boolean, default: false },
    // Per-room perspective of paired activities: selfKey/selfTitle is this
    // room's activity, peerKey/peerTitle is its counterpart in the linked room.
    itemPairs: { type: [{ selfKey: String, selfTitle: String, peerKey: String, peerTitle: String, totalMarks: Number }], default: [] },
  },
    colorKey: {
      type: String,
      enum: ROOM_COLOR_KEYS,
      default: DEFAULT_ROOM_COLOR
    },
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
    tas: [{ 
      type: mongoose.Schema.Types.ObjectId, 
      ref: 'User' 
    }],
    taRollNumbers: [{ 
      type: String, 
      uppercase: true, 
      trim: true 
    }],
    students: [{ 
      type: mongoose.Schema.Types.ObjectId, 
      ref: 'User' 
    }],
    maxCapacity: { 
      type: Number, 
      default: 60,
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
    complaints: [{
      message: { type: String, required: true, trim: true },
      createdAt: { type: Date, default: Date.now },
      readBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
      deletedAt: { type: Date, default: null },
      deletedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null }
    }],
    recheckPenaltyMarks: { type: Number, default: 3, min: 0 },
    recheckRequests: [recheckRequestSchema],
    quizzes: [evaluationItemSchema],
    assignments: [evaluationItemSchema],
    presentations: [evaluationItemSchema],
    projects: [evaluationItemSchema],
    homework: [evaluationItemSchema],
    classActivities: [evaluationItemSchema],
    classParticipation: [evaluationItemSchema],
    vivas: [evaluationItemSchema],
    specialMarks: [evaluationItemSchema],
    mids: { 
      type: singleEvaluationSchema, 
      default: null 
    },
    finals: { 
      type: singleEvaluationSchema, 
      default: null 
    },
    finalProject: { 
      type: singleEvaluationSchema, 
      default: null 
    },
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
    strict: true
  }
);

classroomSchema.index({ isActive: 1, sectionPrefix: 1 });
classroomSchema.index({ isActive: 1, approvedRollNumbers: 1 });
classroomSchema.index({ isActive: 1, taRollNumbers: 1 });

module.exports = mongoose.model('Classroom', classroomSchema);
