const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "User name is required"],
      trim: true,
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      lowercase: true,
      trim: true,
      index: true,
    },
    rollNo: {
      type: String,
      trim: true,
      uppercase: true,
      sparse: true,
      index: true,
    },
    registrationNo: {
      type: String,
      trim: true,
      uppercase: true,
      sparse: true,
      index: true,
    },
    password: {
      type: String,
      required: [true, "Password is required"],
      minlength: 6,
      select: false,
    },
    role: {
      type: String,
      enum: ["STUDENT", "TEACHER", "ADMIN", "PENDING_TEACHER", "TA"],
      default: "STUDENT",
    },
    personalNotificationEmail: {
      type: String,
      lowercase: true,
      trim: true,
      default: null,
    },
    notificationsEnabled: {
      type: Boolean,
      default: true,
    },
    requiresEmail: {
      type: Boolean,
      default: true,
    },
    isEmailVerified: {
      type: Boolean,
      default: false,
    },
    isUniversityEmailVerified: {
      type: Boolean,
      default: false,
    },
    otpCode: {
      type: String,
      select: false,
    },
    otpExpiresAt: {
      type: Date,
      select: false,
    },
    otpAttempts: {
      type: Number,
      default: 0,
      select: false,
    },
    passwordChangedAt: {
      type: Date,
    },
    // Single timestamp used by the admin Activity Log. Initialised to the
    // account creation day on new accounts (see pre-save hook below) and
    // refreshed whenever the user logs in or uses any protected part of the
    // portal. Deliberately has no schema default: Mongoose applies defaults
    // when hydrating query results, which would make a legacy document without
    // this field look "active right now" on every request instead of being
    // updated in the database.
    lastActive: {
      type: Date,
      index: true,
    },
  },
  { timestamps: true }
);

userSchema.pre("save", function () {
  if (this.isNew) {
    this.lastActive = this.createdAt || this.lastActive || new Date();
  }
});

userSchema.pre("save", async function () {
  if (!this.isModified("password")) return;
  this.password = await bcrypt.hash(this.password, 12);
  if (!this.isNew) {
    this.passwordChangedAt = Date.now() - 1000;
  }
});

userSchema.methods.changedPasswordAfter = function (JWTTimestamp) {
  if (this.passwordChangedAt) {
    const changedTimestamp = parseInt(this.passwordChangedAt.getTime() / 1000, 10);
    return JWTTimestamp < changedTimestamp;
  }
  return false;
};

userSchema.methods.correctPassword = async function (
  candidatePassword,
  userPassword
) {
  return await bcrypt.compare(candidatePassword, userPassword);
};

module.exports = mongoose.model("User", userSchema);
