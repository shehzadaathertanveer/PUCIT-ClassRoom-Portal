const mongoose = require("mongoose");

// In-app notification inbox. One document per notification delivered to a user
// (created alongside email / Web Push so the banner and unread bubble work even
// when the browser has not granted OS notification permission).
const notificationSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    body: {
      type: String,
      default: "",
      trim: true,
    },
    url: {
      type: String,
      default: "/",
      trim: true,
    },
    kind: {
      type: String,
      default: "general",
      trim: true,
    },
    readAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true, collection: "notifications" }
);

notificationSchema.index({ user: 1, createdAt: -1 });
notificationSchema.index({ user: 1, readAt: 1 });

module.exports = mongoose.model("Notification", notificationSchema);
