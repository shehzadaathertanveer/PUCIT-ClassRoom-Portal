const express = require("express");
const pushController = require("../controller/pushController");
const { protect } = require("../middleware/authMiddleware");

const router = express.Router();

router.get("/vapid-public-key", pushController.getVapidPublicKey);
router.get("/status", protect, pushController.getPushStatus);
router.post("/subscribe", protect, pushController.subscribe);
router.post("/unsubscribe", protect, pushController.unsubscribe);
router.post("/test", protect, pushController.sendTestPush);

module.exports = router;
