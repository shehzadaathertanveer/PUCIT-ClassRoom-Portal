const mongoose = require("mongoose");

// Minimal Web Push subscription store. One document per browser/device
// endpoint. No message history is persisted.
const pushSubscriptionSchema = new mongoose.Schema(
  {
    endpoint: {
      type: String,
      required: [true, "Push endpoint is required"],
      unique: true,
      trim: true,
    },
    keys: {
      p256dh: {
        type: String,
        required: [true, "Push key p256dh is required"],
        trim: true,
      },
      auth: {
        type: String,
        required: [true, "Push key auth is required"],
        trim: true,
      },
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    email: {
      type: String,
      lowercase: true,
      trim: true,
      default: null,
      index: true,
    },
    notificationEmail: {
      type: String,
      lowercase: true,
      trim: true,
      default: null,
      index: true,
    },
    userAgent: {
      type: String,
      default: "",
    },
  },
  { timestamps: true, collection: "pushSubscriptions" }
);

module.exports = mongoose.model("PushSubscription", pushSubscriptionSchema);
