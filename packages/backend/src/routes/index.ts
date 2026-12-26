import { Router } from 'express';
import { authRoutes } from './auth';
import { meetingRoutes } from './meetings';
import { userRoutes } from './users';
import { calendarRoutes } from './calendar';
import { authMiddleware } from '../middleware/auth';
import { authRateLimit } from '../middleware/http';

const router = Router();

router.use('/auth', authRateLimit(), authRoutes);

router.use('/meetings', authMiddleware, meetingRoutes);
router.use('/users', authMiddleware, userRoutes);
router.use('/calendar', authMiddleware, calendarRoutes);

export { router as restRoutes };

