const express = require("express");
const pushController = require("../controller/pushController");
const { protect } = require("../middleware/authMiddleware");

const router = express.Router();

router.get("/vapid-public-key", pushController.getVapidPublicKey);
router.post("/subscribe", protect, pushController.subscribe);
router.post("/unsubscribe", protect, pushController.unsubscribe);

module.exports = router;
