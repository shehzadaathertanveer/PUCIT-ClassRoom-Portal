const express = require('express');
const linkingController = require('../controller/linkingController');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();
router.use(protect);

// roomType = CLASSROOM | LABROOM
router.get('/:roomType/:roomId/status', linkingController.getStatus);
router.get('/:roomType/:roomId/candidates', linkingController.listCandidates);
router.get('/:roomType/:roomId/pair/resolve', linkingController.resolvePair);

router.post('/:roomType/:roomId/connect', linkingController.connect);
router.delete('/:roomType/:roomId/connect', linkingController.disconnect);

router.put('/:roomType/:roomId/category-map', linkingController.saveCategoryMap);

router.post('/:roomType/:roomId/pair', linkingController.pairActivity);
router.delete('/:roomType/:roomId/pair', linkingController.unpair);

module.exports = router;
