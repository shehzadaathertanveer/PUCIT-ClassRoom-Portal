const express = require("express");
const notificationController = require("../controller/notificationController");
const { protect } = require("../middleware/authMiddleware");

const router = express.Router();

router.use(protect);

router.get("/", notificationController.getNotifications);
router.post("/read-all", notificationController.markAllNotificationsRead);
router.post("/:id/read", notificationController.markNotificationRead);

module.exports = router;
