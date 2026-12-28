const express = require('express');
const attendanceController = require('../controller/attendanceController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(protect);

// roomType = CLASSROOM | LABROOM
router.get('/:roomType/:roomId/config', attendanceController.getConfig);
router.put('/:roomType/:roomId/config', attendanceController.setConfig);
router.get('/:roomType/:roomId/dates', attendanceController.listDates);
router.get('/:roomType/:roomId/sheet', attendanceController.getSheet); // ?date=YYYY-MM-DD
router.post('/:roomType/:roomId/manual', attendanceController.saveManual);
router.delete('/:roomType/:roomId/sheet', attendanceController.deleteSheet); // ?date=YYYY-MM-DD
router.post('/:roomType/:roomId/move-date', attendanceController.moveDate); // { from, to }
router.get('/:roomType/:roomId/full', attendanceController.getFullSheet);
router.get('/:roomType/:roomId/me', attendanceController.getMyAttendance);

module.exports = router;
